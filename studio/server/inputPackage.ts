// An input package is what the agent reads: the brief, the boxes, the reference
// images, and a boxes-only Blender scene. It is written in three places — a new
// session's `workspace/inputs/`, a session's inputs rewritten between turns, and
// a template — and always the same way, from the composer's multipart form.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { BOX_COLORS } from "../src/data";
import {
  inputStateFromPackage,
  isInputState,
  type InputState,
} from "../src/state/sessionInputs";
import type { AgentSelection, ModelingPayload } from "../src/types";
import { ASSET_SCRIPT, STUDIO_ROOT, PYTHON_EXECUTABLE } from "./paths";

const execFileAsync = promisify(execFile);

/** Beside the agent's copy, never inside it: the composer's own view of it. */
export const UI_STATE_FILE = "ui_state.json";

export interface InputForm {
  payload: ModelingPayload;
  uiState: InputState;
  images: File[];
  /** Any other plain fields the form carried, e.g. a time limit. */
  fields: Record<string, string>;
}

export async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function requestHeaders(request: IncomingMessage) {
  const headers = new Headers();
  Object.entries(request.headers).forEach(([name, value]) => {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (value !== undefined) headers.set(name, value);
  });
  return headers;
}

export function isAgent(value: unknown): value is AgentSelection {
  if (!value || typeof value !== "object") return false;
  const agent = value as Partial<AgentSelection>;
  return (
    typeof agent.cliId === "string" &&
    typeof agent.binary === "string" &&
    (agent.model === null || typeof agent.model === "string") &&
    (agent.variant === null || typeof agent.variant === "string")
  );
}

function isPayload(value: unknown): value is ModelingPayload {
  if (!value || typeof value !== "object") return false;
  const payload = value as Partial<ModelingPayload>;
  return (
    typeof payload.prompt === "string" &&
    isAgent(payload.agent) &&
    Array.isArray(payload.semanticBoxes) &&
    Array.isArray(payload.referenceImages)
  );
}

/** Parse the composer's form: `payload`, `uiState`, and one `images` part per image. */
export async function readInputForm(request: IncomingMessage): Promise<InputForm> {
  const body = await readBody(request);
  const formData = await new Request("http://localhost/form", {
    method: "POST",
    headers: requestHeaders(request),
    body: body as unknown as BodyInit,
  }).formData();

  const rawPayload = formData.get("payload");
  if (typeof rawPayload !== "string") throw new Error("Missing JSON payload form field");
  const payload: unknown = JSON.parse(rawPayload);
  if (!isPayload(payload)) {
    throw new Error("Payload must include a prompt, a known agent CLI, semanticBoxes, and referenceImages");
  }
  const rawState = formData.get("uiState");
  const uiState: unknown = typeof rawState === "string" ? JSON.parse(rawState) : null;
  if (!isInputState(uiState)) throw new Error("Missing or malformed uiState form field");

  const images = formData.getAll("images").filter((part): part is File => typeof part !== "string");
  if (images.length !== payload.referenceImages.length || images.length !== uiState.images.length) {
    throw new Error("Image file count does not match the structured image metadata");
  }

  const fields: Record<string, string> = {};
  formData.forEach((value, key) => {
    if (typeof value === "string" && !["payload", "uiState"].includes(key)) fields[key] = value;
  });
  return { payload, uiState, images, fields };
}

/**
 * Write a package into `target`, which must not exist yet. Everything lands in a
 * temporary sibling first and is renamed into place, so a failed Blender export
 * leaves nothing half-written behind. A box-drafting package leaves out
 * `bbox.blend`, since its agent does not model, and so does a package with no
 * boxes: there is nothing to put in the scene.
 */
export async function writeInputPackage(
  target: string,
  form: InputForm,
  extra: Record<string, string> = {},
  { blend = true }: { blend?: boolean } = {},
) {
  const { payload, images } = form;
  const temp = resolve(dirname(target), `.${randomUUID()}.tmp`);
  await mkdir(temp, { recursive: true });
  try {
    const sources: string[] = [];
    for (const [index, part] of images.entries()) {
      const source = resolve(temp, `.image_upload_${index + 1}`);
      await writeFile(source, new Uint8Array(await part.arrayBuffer()));
      sources.push(source);
      const description = payload.referenceImages[index]?.description?.trim();
      if (description) await writeFile(resolve(temp, `image_${index + 1}.txt`), description, "utf8");
    }

    const proxyPath = resolve(temp, "obb_proxy.json");
    await writeFile(resolve(temp, "prompt.txt"), payload.prompt, "utf8");
    await writeFile(proxyPath, `${JSON.stringify({ parts: payload.semanticBoxes }, null, 2)}\n`, "utf8");
    for (const [name, content] of Object.entries(extra)) {
      await writeFile(resolve(temp, name), content, "utf8");
    }

    const args = [ASSET_SCRIPT, "--obb-proxy", proxyPath, "--output-dir", temp];
    if (blend && payload.semanticBoxes.length) args.push("--output-blend", resolve(temp, "bbox.blend"));
    sources.forEach((source) => args.push("--image-source", source));
    await execFileAsync(PYTHON_EXECUTABLE, args, {
      cwd: STUDIO_ROOT,
      maxBuffer: 10 * 1024 * 1024,
      timeout: 120_000,
    });
    await Promise.all(sources.map((source) => rm(source, { force: true })));
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

/** `ui_state.json` for a package just written: the form's state plus file names. */
export function uiStateFile(form: InputForm) {
  const state: InputState = {
    ...form.uiState,
    images: form.uiState.images.map((image, index) => ({ ...image, file: `image_${index + 1}.png` })),
  };
  return `${JSON.stringify(state, null, 2)}\n`;
}

/**
 * Load a package back for the composer. `stateDir` holds `ui_state.json` when it
 * was written with one; without it the state is rebuilt from the agent's copy.
 */
export async function readInputState(packageDir: string, stateDir: string): Promise<InputState> {
  const saved: unknown = await readFile(resolve(stateDir, UI_STATE_FILE), "utf8")
    .then((text) => JSON.parse(text) as unknown)
    .catch(() => null);
  if (isInputState(saved)) return saved;

  const prompt = await readFile(resolve(packageDir, "prompt.txt"), "utf8").catch(() => "");
  const proxy = await readFile(resolve(packageDir, "obb_proxy.json"), "utf8")
    .then((text) => JSON.parse(text) as { parts?: [] })
    .catch(() => null);
  const files = await readdir(packageDir).catch(() => [] as string[]);
  const imageFiles = files
    .filter((file) => /^image_\d+\.png$/.test(file))
    .sort((a, b) => Number(a.match(/\d+/)?.[0]) - Number(b.match(/\d+/)?.[0]));
  const images = await Promise.all(imageFiles.map(async (file) => ({
    file,
    description: await readFile(resolve(packageDir, file.replace(/\.png$/, ".txt")), "utf8").catch(() => ""),
  })));
  return inputStateFromPackage(prompt, proxy, images, BOX_COLORS);
}

/** A file inside a package that the composer may fetch: images only, by name shape. */
export function packageImagePath(packageDir: string, name: string) {
  if (!/^image_\d+\.png$/.test(name)) throw new Error("Invalid package file");
  return resolve(packageDir, name);
}
