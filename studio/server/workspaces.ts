// A workspace is a session: the input package the agent reads, the outputs it
// writes, and every turn run in it. Launching from the composer creates one
// directly; nothing else is written anywhere.
//
// A session runs its agent in the agent container (agent-home/ is then the
// container's HOME, whichever CLI it is) or directly on the host, and keeps
// that runtime for every turn: a resumed session has to find its CLI's session
// store where the first turn left it.
//
// A session either models the object or drafts boxes for it. A drafting
// workspace also carries `tools/render_bboxes.py`, and its agent writes the boxes
// it proposes to `outputs/bbox.json`; the boxes the user placed or accepted are in
// the input package as usual.
import { copyFile, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
  packageImagePath,
  readInputState,
  uiStateFile,
  writeInputPackage,
  UI_STATE_FILE,
  type InputForm,
} from "./inputPackage";
import { BBOX_TOOL, WORKSPACE_ROOT, idPath, timestampId } from "./paths";
import { RUN_TIMEOUT_MINUTES, clampRunTimeout, type AgentRuntime, type SessionTask } from "../ui.config";
import { defaultRuntime } from "./agentRuntime";
import type { AgentSelection, RunBrief, WorkspaceSummary } from "../src/types";

/** Where a drafting agent writes the boxes it proposes, inside `outputs/`. */
export const DRAFT_FILE = "bbox.json";

export interface WorkspaceRecord {
  id: string;
  /** Workspaces made before sessions were copied from a save; newer ones are not. */
  sourceSaveId?: string;
  createdAt: string;
  agent: AgentSelection;
  /** Set when the CLI runs against an isolated home inside the workspace. */
  isolatedHome: boolean;
  /** Where the agent runs; sessions from before containers ran on the host. */
  runtime?: AgentRuntime;
  /** What the user called it; the timestamp id stands in when unset. */
  title?: string | null;
  copiedFrom?: string;
  /** Absent on sessions from before drafting existed, which all modeled. */
  task?: SessionTask;
  /** The limit the next turn runs with, set at launch and updated when a turn
   *  changes it. Older records lack it and take their newest run's. */
  timeoutMinutes?: number;
  /** The drafting session a modeling session was started from. */
  fromDraft?: string | null;
}

export function workspacePath(id: unknown) {
  return idPath(WORKSPACE_ROOT, id, "workspace id");
}

export function workspaceDirs(id: string) {
  const root = workspacePath(id);
  return {
    root,
    work: resolve(root, "workspace"),
    inputs: resolve(root, "workspace/inputs"),
    outputs: resolve(root, "workspace/outputs"),
    /** A drafting session's copy of the box renderer. */
    tools: resolve(root, "workspace/tools"),
    /** The CLI's own home: opencode's isolated XDG dirs on the host, HOME in a container. */
    home: resolve(root, "agent-home"),
    runs: resolve(root, "runs"),
    record: resolve(root, "workspace.json"),
    /** The composer's view of the current inputs, kept out of the agent's way. */
    uiState: resolve(root, UI_STATE_FILE),
    /** Earlier inputs, moved aside whenever they are rewritten between turns. */
    inputHistory: resolve(root, "input_history"),
  };
}

/**
 * opencode reads credentials from `$XDG_DATA_HOME/opencode/auth.json` and falls
 * back to a slow catalog fetch without a seeded models cache, so both are copied
 * from the user's own opencode home into the workspace's isolated one.
 */
async function seedOpencodeHome(home: string) {
  const dataHome = process.env.XDG_DATA_HOME
    ? resolve(process.env.XDG_DATA_HOME)
    : resolve(homedir(), ".local/share");
  const cacheHome = process.env.XDG_CACHE_HOME
    ? resolve(process.env.XDG_CACHE_HOME)
    : resolve(homedir(), ".cache");

  await mkdir(resolve(home, "data/opencode"), { recursive: true });
  await mkdir(resolve(home, "cache/opencode"), { recursive: true });
  await mkdir(resolve(home, "state"), { recursive: true });

  await copyFile(
    resolve(dataHome, "opencode/auth.json"),
    resolve(home, "data/opencode/auth.json"),
  ).catch(() => {
    throw new Error(
      "opencode credentials not found at ~/.local/share/opencode/auth.json — run `opencode providers login` first",
    );
  });
  // A missing catalog only costs a refetch, so this one is allowed to fail.
  await copyFile(
    resolve(cacheHome, "opencode/models.json"),
    resolve(home, "cache/opencode/models.json"),
  ).catch(() => {});
}

/** A new session: the workspace, its input package, and the agent's home. */
export async function createWorkspace(
  form: InputForm,
  options: { task: SessionTask; timeoutMinutes: number; fromDraft: string | null },
) {
  const agent = form.payload.agent;
  const id = timestampId();
  const dirs = workspaceDirs(id);
  const drafting = options.task === "draft";
  await mkdir(dirs.outputs, { recursive: true });
  await mkdir(dirs.runs, { recursive: true });
  await writeInputPackage(dirs.inputs, form, {}, { blend: !drafting });
  await writeFile(dirs.uiState, uiStateFile(form), "utf8");
  if (drafting) {
    await mkdir(dirs.tools, { recursive: true });
    await copyFile(BBOX_TOOL, resolve(dirs.tools, "render_bboxes.py"));
  }

  // A container's home is seeded at every turn instead (agentHome.ts), since
  // its credentials are removed again when the turn ends.
  const runtime = defaultRuntime();
  const isolatedHome = runtime === "container" || agent.cliId === "opencode";
  if (runtime === "container") await mkdir(dirs.home, { recursive: true });
  else if (isolatedHome) await seedOpencodeHome(dirs.home);

  const record: WorkspaceRecord = {
    id,
    createdAt: new Date().toISOString(),
    agent,
    isolatedHome,
    runtime,
    title: null,
    task: options.task,
    timeoutMinutes: options.timeoutMinutes,
    fromDraft: options.fromDraft,
  };
  await writeFile(dirs.record, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  return record;
}

/**
 * The boxes a drafting session's composer sends back, as `bbox.json` text: the
 * user's edits to the agent's draft, which the agent reads on its next turn.
 */
function draftFileText(raw: string) {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { boxes?: unknown }).boxes)) {
    throw new Error('The draft boxes must be an object with a "boxes" array');
  }
  return `${JSON.stringify(parsed, null, 2)}\n`;
}

/**
 * Rewrite a session's inputs between turns. The new package is written beside
 * the old one and swapped in, and the old one is kept under `input_history/`, so
 * what each turn actually read stays on disk.
 */
export async function replaceInputs(id: string, form: InputForm) {
  const dirs = workspaceDirs(id);
  const drafting = (await readWorkspace(id)).task === "draft";
  // Checked before anything moves, so a malformed draft leaves the inputs alone.
  const draft = drafting && form.fields.drafts !== undefined ? draftFileText(form.fields.drafts) : null;
  const stamp = timestampId();
  const incoming = resolve(dirs.root, `.inputs-${stamp}`);
  await writeInputPackage(incoming, form, {}, { blend: !drafting });
  await mkdir(dirs.inputHistory, { recursive: true });
  await rename(dirs.inputs, resolve(dirs.inputHistory, stamp)).catch(() => {});
  await rename(incoming, dirs.inputs);
  await writeFile(dirs.uiState, uiStateFile(form), "utf8");
  if (draft !== null) await writeFile(resolve(dirs.outputs, DRAFT_FILE), draft, "utf8");
}

/** A drafting session's `outputs/bbox.json` as it stands, or null before there is one. */
export async function readDraftFile(id: string) {
  const path = resolve(workspaceDirs(id).outputs, DRAFT_FILE);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) return null;
  return { text: await readFile(path, "utf8"), modifiedAt: info.mtime.toISOString() };
}

export async function readSessionInputs(id: string) {
  const dirs = workspaceDirs(id);
  return readInputState(dirs.inputs, dirs.root);
}

export function workspaceImage(id: string, name: string) {
  return packageImagePath(workspaceDirs(id).inputs, name);
}

/**
 * Record a model, effort or limit change made between turns. The CLI stays the
 * one the session was launched with.
 */
export async function updateWorkspaceConfig(id: string, change: { agent?: AgentSelection; timeoutMinutes?: number }) {
  const record = await readWorkspace(id);
  if (change.agent && change.agent.cliId !== record.agent.cliId) throw new Error("A session keeps the CLI it was launched with");
  const next: WorkspaceRecord = {
    ...record,
    agent: change.agent ?? record.agent,
    timeoutMinutes: change.timeoutMinutes ?? record.timeoutMinutes,
  };
  await writeFile(workspaceDirs(id).record, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

export async function readWorkspace(id: string): Promise<WorkspaceRecord> {
  const dirs = workspaceDirs(id);
  const record = JSON.parse(await readFile(dirs.record, "utf8")) as WorkspaceRecord;
  if (record.id !== id) throw new Error(`Workspace ${id} has a mismatched record`);
  return record;
}

/** One line per run, cheap enough to include in every workspace listing. */
async function listRunBriefs(id: string): Promise<Array<RunBrief & { timeoutMinutes?: number }>> {
  const entries = await readdir(workspaceDirs(id).runs, { withFileTypes: true }).catch(() => []);
  const briefs: Array<RunBrief & { timeoutMinutes?: number }> = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const runDir = resolve(workspaceDirs(id).runs, entry.name);
    const record = await readFile(resolve(runDir, "run.json"), "utf8")
      .then((text) => JSON.parse(text) as {
        status: RunBrief["status"];
        startedAt: string;
        finishedAt: string | null;
        timeoutMinutes?: number;
      })
      .catch(() => null);
    if (!record) continue;
    const prompt = await readFile(resolve(runDir, "prompt.txt"), "utf8").catch(() => "");
    briefs.push({
      runId: entry.name,
      status: record.status,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
      promptExcerpt: prompt.replace(/\s+/g, " ").trim().slice(0, 120),
      timeoutMinutes: record.timeoutMinutes,
    });
  }

  return briefs.sort((a, b) => b.runId.localeCompare(a.runId));
}

export async function listWorkspaces(): Promise<WorkspaceSummary[]> {
  const entries = await readdir(WORKSPACE_ROOT, { withFileTypes: true }).catch(() => []);
  const summaries: WorkspaceSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const record = await readWorkspace(entry.name);
      const inputs = workspaceDirs(entry.name).inputs;
      const files: string[] = await readdir(inputs).catch(() => []);
      const proxy = await readFile(resolve(inputs, "obb_proxy.json"), "utf8")
        .then((text) => JSON.parse(text) as { parts?: unknown[] })
        .catch(() => null);
      const runs = await listRunBriefs(entry.name);
      summaries.push({
        id: record.id,
        title: record.title ?? null,
        createdAt: record.createdAt,
        agent: record.agent,
        task: record.task ?? "model",
        timeoutMinutes: clampRunTimeout(record.timeoutMinutes ?? runs[0]?.timeoutMinutes ?? RUN_TIMEOUT_MINUTES),
        fromDraft: record.fromDraft ?? null,
        brief: (await readFile(resolve(inputs, "prompt.txt"), "utf8").catch(() => "")).trim(),
        boxCount: Array.isArray(proxy?.parts) ? proxy.parts.length : 0,
        imageCount: files.filter((file) => /^image_\d+\.png$/.test(file)).length,
        runs: runs.map(({ timeoutMinutes: _limit, ...brief }) => brief),
      });
    } catch {
      // A half-written or foreign folder is skipped rather than breaking the list.
    }
  }

  return summaries.sort((a, b) => b.id.localeCompare(a.id));
}

/** Files a finished run left in `workspace/outputs/`, newest last. */
export async function listOutputs(id: string) {
  const outputs = workspaceDirs(id).outputs;
  const entries = await readdir(outputs, { withFileTypes: true, recursive: true }).catch(() => []);
  const files: Array<{ path: string; sizeBytes: number; modifiedAt: string }> = [];

  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith(".")) continue;
    const parent = entry.parentPath ?? outputs;
    const full = resolve(parent, entry.name);
    const info = await stat(full).catch(() => null);
    if (!info) continue;
    files.push({
      path: full.slice(outputs.length + 1),
      sizeBytes: info.size,
      modifiedAt: info.mtime.toISOString(),
    });
  }

  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Resolve one output file for serving. The path is re-checked after following
 * symlinks, so nothing outside the workspace's outputs can be read.
 */
export async function outputFilePath(id: string, relativePath: string) {
  if (relativePath.includes("..") || relativePath.startsWith("/")) {
    throw new Error("Invalid output path");
  }
  const outputs = await realpath(workspaceDirs(id).outputs);
  const full = await realpath(resolve(outputs, relativePath));
  if (full !== outputs && !full.startsWith(`${outputs}/`)) throw new Error("Invalid output path");
  if (!(await stat(full)).isFile()) throw new Error("Not a file");
  return full;
}
