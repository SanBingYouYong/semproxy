// Keeps each model request under ELM's request size limit. ELM's nginx refuses a
// body over 10 MiB with a 413; opencode cannot read that reply, takes it for a
// context overflow, compacts the session with every image stripped and exits 1.
// opencode re-sends every image the agent has read on each request, as base64
// PNG, so a session of renders reaches the limit at ~75k tokens, far below
// Qwen's 262k. Probed 2026-10-26: 9.02 MiB accepted, 10.02 MiB refused.
//
// Nothing changes until a request would exceed BUDGET. Then images are
// re-encoded as JPEG (quality 90, same size, transparency flattened onto white,
// as ELM's Qwen does itself), oldest first, until it fits; the newest stay PNG.
// Only if every image is JPEG and it still does not fit are the oldest dropped.
import { execFileSync } from "node:child_process"
import type { Plugin } from "@opencode-ai/plugin"

const BUDGET = 9 * 1024 * 1024 // bytes of serialized messages; the limit is 10 MiB

const TO_JPEG = `
import io, sys
from PIL import Image
im = Image.open(io.BytesIO(sys.stdin.buffer.read()))
if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
    im = im.convert("RGBA")
    flat = Image.new("RGB", im.size, (255, 255, 255))
    flat.paste(im, mask=im.getchannel("A"))
    im = flat
else:
    im = im.convert("RGB")
out = io.BytesIO()
im.save(out, "JPEG", quality=90)
sys.stdout.buffer.write(out.getvalue())
`

const jpegs = new Map<string, string>() // data URL -> its JPEG data URL

function toJpeg(url: string): string {
  let done = jpegs.get(url)
  if (!done) {
    const raw = Buffer.from(url.slice(url.indexOf(",") + 1), "base64")
    const out = execFileSync("python", ["-c", TO_JPEG], { input: raw, maxBuffer: 256 * 1024 * 1024 })
    done = "data:image/jpeg;base64," + out.toString("base64")
    jpegs.set(url, done)
  }
  return done
}

type Ref = { holder: any; key: string; drop: () => void }

// Every image in the history, oldest first: user attachments and tool results.
function images(messages: any[]): Ref[] {
  const refs: Ref[] = []
  const isImage = (u: unknown) => typeof u === "string" && u.startsWith("data:image/")
  for (const msg of messages) {
    for (const part of msg.parts ?? []) {
      if (part.type === "file" && isImage(part.url)) {
        refs.push({
          holder: part,
          key: "url",
          drop: () => Object.assign(part, { type: "text", text: `[image ${part.filename ?? ""} omitted: request size limit]`, url: undefined }),
        })
      }
      const atts = part.type === "tool" ? part.state?.attachments : undefined
      if (Array.isArray(atts)) {
        for (const att of atts) {
          if (!isImage(att.url)) continue
          refs.push({
            holder: att,
            key: "url",
            drop: () => {
              part.state.attachments = part.state.attachments.filter((a: any) => a !== att)
              part.state.output = `${part.state.output ?? ""}\n[image omitted: request size limit]`
            },
          })
        }
      }
    }
  }
  return refs
}

export const ElmImageCap: Plugin = async ({ client }) => {
  const log = (message: string, extra: Record<string, unknown>) =>
    client.app.log({ body: { service: "elm-image-cap", level: "info", message, extra } }).catch(() => {})
  return {
    "experimental.chat.messages.transform": async (_input, output) => {
      // An overestimate of the request: it holds part ids, times and metadata too.
      const before = Buffer.byteLength(JSON.stringify(output.messages))
      if (before <= BUDGET) return
      let size = before // data URLs are ASCII, so their lengths are their bytes
      const refs = images(output.messages)
      let converted = 0
      let dropped = 0
      for (const ref of refs) {
        if (size <= BUDGET) break
        const url: string = ref.holder[ref.key]
        if (url.startsWith("data:image/jpeg")) continue
        try {
          const jpeg = toJpeg(url)
          ref.holder[ref.key] = jpeg
          if (ref.holder.mime) ref.holder.mime = "image/jpeg"
          size -= url.length - jpeg.length
          converted++
        } catch (err) {
          log("jpeg conversion failed", { error: String(err) })
        }
      }
      for (const ref of refs) {
        if (size <= BUDGET) break
        size -= ref.holder[ref.key].length
        ref.drop()
        dropped++
      }
      log("request over budget", { before, after: size, images: refs.length, converted, dropped })
    },
  }
}
