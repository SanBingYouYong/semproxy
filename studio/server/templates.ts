// Input templates: packages saved by hand from the composer and loaded back into
// it to start a new session. A template may carry a name (`template.json`); an
// unnamed one is shown by its timestamp, as sessions are. Nothing writes one
// implicitly — launching a session writes only its workspace. The Load menu can
// rename, duplicate and discard one; a discard moves it to output/trash/.
import { cp, mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { AgentSelection, TemplateSummary } from "../src/types";
import {
  packageImagePath,
  readInputState,
  uiStateFile,
  writeInputPackage,
  UI_STATE_FILE,
  type InputForm,
} from "./inputPackage";
import { TEMPLATE_ROOT, TRASH_ROOT, idPath, timestampId } from "./paths";

/** Beside the package: what the template is called, when it was given a name. */
const TEMPLATE_META = "template.json";

function excerpt(text: string, limit = 140) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
}

async function readJson<T>(path: string): Promise<T | null> {
  return readFile(path, "utf8").then((text) => JSON.parse(text) as T).catch(() => null);
}

export function templatePath(id: unknown) {
  return idPath(TEMPLATE_ROOT, id, "template id");
}

export async function listTemplates(): Promise<TemplateSummary[]> {
  const entries = await readdir(TEMPLATE_ROOT, { withFileTypes: true }).catch(() => []);
  const templates: TemplateSummary[] = [];

  for (const entry of entries) {
    // Skip the hidden `.<uuid>.tmp` folders a template in progress writes.
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const path = resolve(TEMPLATE_ROOT, entry.name);
    const files: string[] = await readdir(path).catch(() => []);
    if (!files.includes("obb_proxy.json")) continue;

    const proxy = await readJson<{ parts?: unknown[] }>(resolve(path, "obb_proxy.json"));
    const prompt = await readFile(resolve(path, "prompt.txt"), "utf8").catch(() => "");
    const info = await stat(path).catch(() => null);
    templates.push({
      id: entry.name,
      name: await readName(entry.name),
      createdAt: (info?.mtime ?? new Date()).toISOString(),
      promptExcerpt: excerpt(prompt),
      boxCount: Array.isArray(proxy?.parts) ? proxy.parts.length : 0,
      imageCount: files.filter((file) => /^image_\d+\.png$/.test(file)).length,
      agent: await readJson<AgentSelection>(resolve(path, "agent.json")),
    });
  }
  return templates.sort((a, b) => b.id.localeCompare(a.id));
}

export async function createTemplate(form: InputForm) {
  await mkdir(TEMPLATE_ROOT, { recursive: true });
  const id = timestampId();
  const name = (form.fields.name ?? "").trim().slice(0, 80) || null;
  await writeInputPackage(templatePath(id), form, {
    "agent.json": `${JSON.stringify(form.payload.agent, null, 2)}\n`,
    [UI_STATE_FILE]: uiStateFile(form),
    [TEMPLATE_META]: `${JSON.stringify({ name }, null, 2)}\n`,
  });
  return { id, name };
}

export async function readTemplate(id: string) {
  const path = templatePath(id);
  await stat(path);
  return {
    id,
    inputs: await readInputState(path, path),
    agent: await readJson<AgentSelection>(resolve(path, "agent.json")),
  };
}

async function readName(id: string) {
  const meta = await readJson<{ name?: unknown }>(resolve(templatePath(id), TEMPLATE_META));
  return typeof meta?.name === "string" && meta.name.trim() ? meta.name.trim() : null;
}

async function writeName(id: string, name: string | null) {
  await writeFile(resolve(templatePath(id), TEMPLATE_META), `${JSON.stringify({ name }, null, 2)}\n`, "utf8");
}

/** An empty name goes back to showing the timestamp. */
export async function renameTemplate(id: string, title: string) {
  await stat(templatePath(id));
  const name = title.trim().slice(0, 80) || null;
  await writeName(id, name);
  return name;
}

/** Copy a template under a fresh id; a named one gets " copy" appended. */
export async function duplicateTemplate(id: string) {
  const source = templatePath(id);
  await stat(source);
  const copy = timestampId();
  await cp(source, templatePath(copy), { recursive: true });
  const name = await readName(id);
  await writeName(copy, name ? `${name} copy`.slice(0, 80) : null);
  return copy;
}

/** Move a template into output/trash/ instead of unlinking it. */
export async function discardTemplate(id: string) {
  const source = templatePath(id);
  await stat(source);
  await mkdir(TRASH_ROOT, { recursive: true });
  const target = resolve(TRASH_ROOT, `${timestampId()}-template-${id}`);
  await rename(source, target);
  return target.slice(resolve(TRASH_ROOT, "..", "..").length + 1);
}

export function templateImage(id: string, name: string) {
  return packageImagePath(templatePath(id), name);
}
