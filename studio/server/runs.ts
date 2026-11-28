// Launching, watching, and stopping one agent run. Only one runs at a time.
//
// The child is spawned detached with its stdout wired straight to events.jsonl,
// so the log keeps filling even if this dev server restarts; everything the UI
// shows is derived from those files rather than from a live pipe.
//
// In a container session (agentRuntime.ts) the child is `podman run`, which
// forwards the container's stdout and stderr and exits with the CLI's code, so
// the files, the exit-code wrapper and the pid all work as they do on the host.
import { spawn } from "node:child_process";
import { open, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  DRAFT_PREAMBLE,
  RUN_TIMEOUT_MINUTES,
  clampRunTimeout,
  taskPreamble,
  uiModelArm,
  type AgentRuntime,
  type ModelArm,
  type SessionTask,
} from "../ui.config";
import { releaseAgentHome } from "./agentHome";
import { agentWorkDir, containerCommand, defaultRuntime, stopContainer, type ContainerRuntime } from "./agentRuntime";
import { claudeArgv } from "./claudeArgv";
import { applyClaudeChunk, reduceClaudeEvents } from "./claudeEvents";
import { codexArgv } from "./codexArgv";
import { containerName } from "./containerArgv";
import { dshArgv, dshEnv } from "./dshArgv";
import { applyDshChunk, reduceDshEvents } from "./dshEvents";
import { opencodeArgv } from "./opencodeArgv";
import { applyCodexChunk, reduceCodexEvents } from "./codexEvents";
import { idPath, timestampId } from "./paths";
import { applyChunk, emptyStats, outcomeFromExitCode, reduceEvents, withoutDetail } from "./runEvents";
import { listWorkspaces, readWorkspace, workspaceDirs } from "./workspaces";
import type { AgentSelection, RunFeedItem, RunStats, RunStatus, RunSummary, TurnInfo } from "../src/types";

interface RunRecord {
  runId: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  pid: number | null;
  agent: AgentSelection;
  argv: string[];
  cwd: string;
  /** Deadline for this run; older records predate the field and use the default. */
  timeoutMinutes?: number;
  /** Set when the outcome could not be observed, e.g. the dev server restarted. */
  note?: string;
  /** What started this turn; records written before turns existed lack it. */
  turn?: TurnInfo;
  /** Set for a container turn; host turns and older records have none. */
  runtime?: ContainerRuntime;
}

interface ActiveRun {
  runId: string;
  workspaceId: string;
  pid: number;
  timer: NodeJS.Timeout;
}

let active: ActiveRun | null = null;

function runDirs(workspaceId: string, runId: string) {
  const dirs = workspaceDirs(workspaceId);
  const root = idPath(dirs.runs, runId, "run id");
  return {
    root,
    record: resolve(root, "run.json"),
    prompt: resolve(root, "prompt.txt"),
    events: resolve(root, "events.jsonl"),
    stderr: resolve(root, "stderr.log"),
    exitCode: resolve(root, "exit_code"),
  };
}

function isAlive(pid: number | null) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function writeRecord(record: RunRecord) {
  await writeFile(
    runDirs(record.workspaceId, record.runId).record,
    `${JSON.stringify(record, null, 2)}\n`,
    "utf8",
  );
}

async function readRecord(workspaceId: string, runId: string): Promise<RunRecord> {
  return JSON.parse(await readFile(runDirs(workspaceId, runId).record, "utf8")) as RunRecord;
}

/**
 * How one CLI's event log is folded. The rest of a run — the record, the exit
 * file, the deadline, the tailing — is identical whichever CLI produced it.
 */
interface CliEvents {
  /** Fold a whole log that is already on disk. */
  reduce: (source: string) => { stats: RunStats; feed: RunFeedItem[] };
  /** Fold an arriving chunk. `observing` is false for the backlog that was
   *  already in the file when watching began, whose arrival nobody timed. */
  fold: (
    stats: RunStats,
    feed: RunFeedItem[],
    chunk: string,
    carry: string,
    observing: boolean,
  ) => string;
  /** False when the CLI stamps nothing, so the only recoverable time is the
   *  events file's own mtime. */
  stamps: boolean;
}

const CLI_EVENTS: Record<string, CliEvents> = {
  opencode: {
    reduce: reduceEvents,
    fold: (stats, feed, chunk, carry) => applyChunk(stats, feed, chunk, carry),
    stamps: true,
  },
  codex: {
    reduce: reduceCodexEvents,
    fold: (stats, feed, chunk, carry, observing) =>
      applyCodexChunk(stats, feed, chunk, carry, observing ? () => Date.now() : () => null),
    stamps: false,
  },
  claude: {
    reduce: reduceClaudeEvents,
    fold: (stats, feed, chunk, carry) => applyClaudeChunk(stats, feed, chunk, carry),
    stamps: true,
  },
  dsh: {
    reduce: reduceDshEvents,
    fold: (stats, feed, chunk, carry, observing) =>
      applyDshChunk(stats, feed, chunk, carry, observing ? () => Date.now() : () => null),
    stamps: false,
  },
};

/** A record written before a CLI was named falls back to opencode, the first one. */
function cliEvents(cliId: string | undefined): CliEvents {
  return CLI_EVENTS[cliId ?? ""] ?? CLI_EVENTS.opencode;
}

/** A session's first prompt; the agent reads the brief from inputs/prompt.txt. */
export function composePrompt(
  cliId: string,
  task: SessionTask = "model",
  runtime: AgentRuntime = "host",
  arm: ModelArm = "partial",
) {
  return taskPreamble(cliId, task, arm, runtime);
}

/** How many boxes a session's inputs hold now, which picks its modeling prompt. */
async function inputBoxCount(workspaceId: string) {
  const proxy = await readFile(resolve(workspaceDirs(workspaceId).inputs, "obb_proxy.json"), "utf8")
    .then((text) => JSON.parse(text) as { parts?: unknown[] })
    .catch(() => null);
  return Array.isArray(proxy?.parts) ? proxy.parts.length : 0;
}

/**
 * The session a workspace last opened, from the newest run that recorded one.
 * codex, claude and dsh resume by naming it, and none writes it anywhere but
 * into its own event log. A resumed claude or dsh run keeps the same id rather than
 * minting a new one, so the first run's id keeps working however many times a
 * workspace is continued.
 */
export async function latestSessionId(workspaceId: string, cliId: string): Promise<string | null> {
  const workspace = (await listWorkspaces()).find((entry) => entry.id === workspaceId);
  for (const { runId } of workspace?.runs ?? []) {
    const source = await readFile(runDirs(workspaceId, runId).events, "utf8").catch(() => "");
    const { stats } = cliEvents(cliId).reduce(source);
    if (stats.sessionId) return stats.sessionId;
  }
  return null;
}

/** The limit a record was launched with; records written before the field default. */
function recordTimeout(record: RunRecord) {
  return clampRunTimeout(record.timeoutMinutes ?? RUN_TIMEOUT_MINUTES);
}

/**
 * Arm the run's deadline. The callback swallows its own failures: an unhandled
 * rejection here takes the whole dev server down, and a fired timer whose run has
 * since been deleted is exactly the case that did.
 */
function armTimeout(workspaceId: string, runId: string, startedAt: string, minutes: number) {
  const limit = minutes * 60_000;
  const remaining = limit - (Date.now() - Date.parse(startedAt));
  const timer = setTimeout(() => {
    stopRun(workspaceId, runId, "timeout").catch(() => {
      // The run is gone, so its deadline no longer means anything.
    });
  }, Math.max(1_000, Number.isFinite(remaining) ? remaining : limit));
  timer.unref?.();
  return timer;
}

/** Forget the tracked run, cancelling its deadline. */
function clearActive() {
  if (!active) return;
  clearTimeout(active.timer);
  active = null;
}

/**
 * Settle a record whose process is gone. The exit code the run recorded for
 * itself is authoritative; without it the outcome is genuinely unknowable.
 */
async function settle(record: RunRecord): Promise<RunRecord> {
  if (record.status !== "running" || isAlive(record.pid)) return record;

  const raw = await readFile(runDirs(record.workspaceId, record.runId).exitCode, "utf8")
    .catch(() => null);

  const settled: RunRecord = {
    ...record,
    finishedAt: record.finishedAt ?? new Date().toISOString(),
    ...outcomeFromExitCode(raw),
  };
  await writeRecord(settled).catch(() => {});
  await releaseHome(settled);
  return settled;
}

/**
 * After a container turn: a refreshed codex login goes back to the host and
 * every credential file leaves the agent home (agentHome.ts). Whatever that has
 * to say is appended to the turn's stderr.log, where the chat's run folder shows
 * it. Idempotent, so the paths that settle a run can all call it.
 */
async function releaseHome(record: RunRecord) {
  if (record.runtime?.kind !== "container") return;
  try {
    const { note } = await releaseAgentHome(record.agent.cliId, workspaceDirs(record.workspaceId).home);
    if (note) await writeFile(runDirs(record.workspaceId, record.runId).stderr, `[proxy-agent] ${note}\n`, { flag: "a" });
  } catch { /* A workspace that vanished has no home to clean. */ }
}

/**
 * Find a live run on disk. The child outlives this process, so after a dev-server
 * restart the in-memory handle is gone while the run is still going; run.json and
 * the pid are what actually say whether something is running. Records left
 * "running" by a vanished child are settled here so they do not linger.
 */
async function scanForRun(): Promise<ActiveRun | null> {
  for (const workspace of await listWorkspaces()) {
    for (const { runId } of workspace.runs) {
      let record: RunRecord;
      try {
        record = await readRecord(workspace.id, runId);
      } catch {
        continue;
      }
      if (record.status !== "running") continue;

      if (isAlive(record.pid)) {
        return {
          runId,
          workspaceId: workspace.id,
          pid: record.pid!,
          timer: armTimeout(workspace.id, runId, record.startedAt, recordTimeout(record)),
        };
      }
      await settle(record);
    }
  }
  return null;
}

export async function activeRun() {
  if (active && !isAlive(active.pid)) clearActive();
  // Only scan when nothing is tracked, so repeated polling cannot stack up timers.
  if (!active) active = await scanForRun();
  return active ? { runId: active.runId, workspaceId: active.workspaceId } : null;
}

/**
 * A follow-up whose session cannot be found — the first turn failed before the
 * CLI reported one — would reach an agent that has never seen the task, so it
 * carries the task with it.
 */
function withTask(cliId: string, task: SessionTask, runtime: AgentRuntime, arm: ModelArm, message: string) {
  return `${composePrompt(cliId, task, runtime, arm)}\n\n${message}`;
}

/** Wait for the workspace's newest turn to have exited, up to a limit. */
async function waitForPreviousTurn(workspaceId: string, limitMs = 15_000) {
  const workspace = (await listWorkspaces()).find((entry) => entry.id === workspaceId);
  const newest = workspace?.runs[0]?.runId;
  if (!newest) return;
  const record = await readRecord(workspaceId, newest).catch(() => null);
  const deadline = Date.now() + limitMs;
  while (record?.pid && isAlive(record.pid)) {
    if (Date.now() > deadline) throw new Error("The previous turn is still shutting down — try again in a moment");
    await new Promise((settle) => setTimeout(settle, 250));
  }
}

/**
 * How a launch prompt opens: the drafting prompt, and the modeling prompt in
 * its wording before ("with the bpy library") and since ("using") 2026-10-08.
 */
const LAUNCH_OPENINGS = ["Task: write python scripts ", DRAFT_PREAMBLE.slice(0, 40)];

/** Turns recorded before turns existed: a prompt that opens with a preamble was a launch. */
function turnOf(record: RunRecord, prompt: string): TurnInfo {
  if (record.turn) return record.turn;
  return LAUNCH_OPENINGS.some((opening) => prompt.startsWith(opening))
    ? { kind: "launch", text: "", inputsChanged: [] }
    : { kind: "message", text: prompt, inputsChanged: [] };
}

/** CLIs the runner knows how to drive; others can still be saved. */
export const RUNNABLE_CLI_IDS = new Set(["opencode", "codex", "claude", "dsh"]);

/**
 * CLIs that run only in the agent container. dsh is installed nowhere else, and
 * it is launched with its approvals and its own sandbox off, which only the
 * container makes safe (dshArgv.ts).
 */
const CONTAINER_ONLY_CLI_IDS = new Set(["dsh"]);

export function checkRunnable(agent: AgentSelection, runtime: AgentRuntime = defaultRuntime()) {
  if (!RUNNABLE_CLI_IDS.has(agent.cliId)) {
    return `Running ${agent.cliId} is not supported yet — only ${[...RUNNABLE_CLI_IDS].join(", ")} runs`;
  }
  return CONTAINER_ONLY_CLI_IDS.has(agent.cliId) && runtime !== "container"
    ? `${agent.cliId} runs only in the agent container, and this session's runtime is ${runtime}`
    : null;
}

export async function launchRun(options: {
  workspaceId: string;
  prompt?: string;
  resume?: boolean;
  /** Minutes before the run is stopped; out-of-range values fall back to the default. */
  timeoutMinutes?: number;
  /** What started this turn, kept for the chat. */
  turn?: TurnInfo;
}): Promise<RunRecord> {
  if (await activeRun()) throw new Error("A run is already in progress — stop it before starting another");

  const workspace = await readWorkspace(options.workspaceId);
  const unsupported = checkRunnable(workspace.agent, workspace.runtime ?? "host");
  if (unsupported) throw new Error(unsupported);

  const dirs = workspaceDirs(workspace.id);
  const runId = timestampId();
  const paths = runDirs(workspace.id, runId);
  await mkdir(paths.root, { recursive: true });

  const cliId = workspace.agent.cliId;
  const task = workspace.task ?? "model";
  const runtime: AgentRuntime = workspace.runtime ?? "host";
  const inContainer = runtime === "container";
  // What the CLI is told its working directory is: /work in a container.
  const workDir = agentWorkDir(runtime, dirs.work);
  const isCodex = cliId === "codex";
  const arm = uiModelArm(await inputBoxCount(workspace.id));
  let prompt = options.prompt?.trim() || composePrompt(cliId, task, runtime, arm);
  if (!prompt) throw new Error("The run needs a prompt");

  // A turn interrupted by "Send now" may still be shutting down. Two processes
  // resuming one session at once is exactly what must not happen, so the next
  // turn waits for the last one to be gone.
  await waitForPreviousTurn(workspace.id);

  // Tool caches sit *inside* the work directory for codex, so they are within
  // the sandbox's writable root by construction. Keeping them beside it and
  // granting access with `--add-dir` works for a fresh run but not a resumed
  // one, which accepts no such flag — `uv` could then not even open its cache.
  const cacheDir = resolve(dirs.work, ".cache");
  const resuming = options.resume === true;
  let argv: string[];
  if (isCodex) {
    if (!inContainer) await mkdir(cacheDir, { recursive: true });
    const threadId = resuming ? await latestSessionId(workspace.id, cliId) : null;
    if (resuming && !threadId) prompt = withTask(cliId, task, runtime, arm, prompt);
    argv = codexArgv({ agent: workspace.agent, workDir, prompt, threadId, externallySandboxed: inContainer });
  } else if (cliId === "claude") {
    // claude has no flag for the working directory, so the run — and the session
    // store it is keyed by — follow the cwd the child is spawned with, which is
    // the workspace.
    const sessionId = resuming ? await latestSessionId(workspace.id, cliId) : null;
    if (resuming && !sessionId) prompt = withTask(cliId, task, runtime, arm, prompt);
    argv = claudeArgv({ agent: workspace.agent, prompt, sessionId });
  } else if (cliId === "dsh") {
    // Resumed by id, like claude; container-only, so the cwd is always /work.
    const sessionId = resuming ? await latestSessionId(workspace.id, cliId) : null;
    if (resuming && !sessionId) prompt = withTask(cliId, task, runtime, arm, prompt);
    argv = dshArgv({ prompt, sessionId });
  } else {
    argv = opencodeArgv({ agent: workspace.agent, workDir, prompt, resume: resuming });
  }

  // A container turn runs `podman run … <binary> <argv>`, with the agent home
  // seeded for this turn; this is also where missing credentials or a missing
  // image refuse the turn, before anything is spawned.
  const container = inContainer
    ? await containerCommand({
      cliId,
      binary: workspace.agent.binary,
      argv,
      setEnv: cliId === "dsh" ? dshEnv(workspace.agent) : undefined,
      hostWorkDir: dirs.work,
      homeDir: dirs.home,
      name: containerName(workspace.id, runId),
      labels: { "proxy-studio.workspace": workspace.id, "proxy-studio.run": runId },
      timeoutMinutes: clampRunTimeout(options.timeoutMinutes),
    })
    : null;

  await writeFile(paths.prompt, prompt, "utf8");

  const env = { ...process.env, ...container?.env };
  if (workspace.isolatedHome && !inContainer) {
    env.XDG_DATA_HOME = resolve(dirs.home, "data");
    env.XDG_STATE_HOME = resolve(dirs.home, "state");
    env.XDG_CACHE_HOME = resolve(dirs.home, "cache");
  }
  if (isCodex && !inContainer) {
    // codex's own home is deliberately *not* redirected. It holds OAuth tokens
    // that codex refreshes in place, and a second copy refreshing the same
    // credentials can rotate the user's own login out from under them. The
    // workspace still gets its own tool caches, which is what the sandbox needs.
    // `CLAUDE_CONFIG_DIR` is left alone for exactly the same reason, and claude
    // runs no sandbox here, so it needs no cache of its own either.
    env.XDG_CACHE_HOME = cacheDir;
  }

  // Inherited descriptors: the child writes these files itself, so its output
  // survives this process. stdin is /dev/null because `opencode run` waits on an
  // open stdin and would never start otherwise.
  const eventsFile = await open(paths.events, "a");
  const stderrFile = await open(paths.stderr, "a");
  let child;
  try {
    // The run writes its own exit status to disk, so how it ended stays knowable
    // even when the process that launched it is gone. `"$@"` keeps the prompt a
    // single argument — nothing is ever pasted into a shell string.
    const [binary, binaryArgs] = container ? [container.command, container.args] : [workspace.agent.binary, argv];
    const [command, commandArgs] = process.platform === "win32"
      ? [binary, binaryArgs]
      : ["/bin/sh", ["-c", '"$@"; printf %s "$?" > "$RUN_EXIT_FILE"', "sh", binary, ...binaryArgs]];
    child = spawn(command, commandArgs, {
      cwd: dirs.work,
      env: { ...env, RUN_EXIT_FILE: paths.exitCode },
      detached: true,
      // A container turn writes its streams straight to fds 3 and 4
      // (containerArgv.ts EVENTS_FD), so podman's own output goes to stderr.log.
      stdio: container
        ? ["ignore", stderrFile.fd, stderrFile.fd, eventsFile.fd, stderrFile.fd]
        : ["ignore", eventsFile.fd, stderrFile.fd],
    });
  } finally {
    await eventsFile.close();
    await stderrFile.close();
  }

  const record: RunRecord = {
    runId,
    workspaceId: workspace.id,
    status: "running",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exitCode: null,
    pid: child.pid ?? null,
    agent: workspace.agent,
    // For a container turn, the whole podman command line: credentials are
    // passed by name only, so nothing secret is recorded here.
    argv: container ? [container.command, ...container.args] : [workspace.agent.binary, ...argv],
    cwd: dirs.work,
    timeoutMinutes: clampRunTimeout(options.timeoutMinutes),
    turn: options.turn ?? { kind: "launch", text: "", inputsChanged: [] },
    ...(container ? { runtime: container.runtime } : {}),
  };
  await writeRecord(record);

  const timer = armTimeout(workspace.id, runId, record.startedAt, recordTimeout(record));
  active = { runId, workspaceId: workspace.id, pid: child.pid ?? 0, timer };

  child.on("exit", (code, signal) => {
    if (active?.runId === runId) clearActive(); else clearTimeout(timer);
    finish(workspace.id, runId, code, signal !== null).catch(() => {});
  });
  child.on("error", (error) => {
    if (active?.runId === runId) clearActive(); else clearTimeout(timer);
    finish(workspace.id, runId, null, false, error.message).catch(() => {});
  });
  child.unref();

  return record;
}

async function finish(
  workspaceId: string,
  runId: string,
  exitCode: number | null,
  killed: boolean,
  errorMessage?: string,
) {
  try {
    const record = await readRecord(workspaceId, runId);
    if (record.status !== "running") {
      // A stop already settled it; the home is cleaned now that the turn is over.
      await releaseHome(record);
      return;
    }
    record.exitCode = exitCode;
    record.finishedAt = new Date().toISOString();
    record.status = errorMessage ? "failed" : killed ? "stopped" : exitCode === 0 ? "finished" : "failed";
    await writeRecord(record);
    if (errorMessage) {
      await writeFile(runDirs(workspaceId, runId).stderr, `${errorMessage}\n`, { flag: "a" });
    }
    await releaseHome(record);
  } catch { /* A run whose record vanished needs no bookkeeping. */ }
}

export async function stopRun(workspaceId: string, runId: string, status: RunStatus = "stopped") {
  const record = await readRecord(workspaceId, runId).catch(() => null);
  if (!record) {
    // Deleted while tracked: drop the handle so nothing keeps chasing it.
    if (active?.runId === runId) clearActive();
    throw new Error(`Run ${runId} no longer exists`);
  }
  if (record.status !== "running") {
    if (active?.runId === runId) clearActive();
    return record;
  }

  // The container first: killing the `podman run` client alone would leave it
  // running under conmon. Not awaited — `podman stop` waits out the grace
  // period — and the home is cleaned once it returns, which covers a stop the
  // dev server never sees exit.
  if (record.runtime?.kind === "container") {
    const stopped = { ...record };
    void stopContainer(record.runtime.container).then(() => releaseHome(stopped));
  }
  if (record.pid && isAlive(record.pid)) {
    try {
      process.kill(-record.pid, "SIGTERM"); // The whole group: opencode spawns tools.
    } catch {
      try { process.kill(record.pid, "SIGTERM"); } catch { /* Already gone. */ }
    }
    setTimeout(() => {
      if (isAlive(record.pid)) {
        try { process.kill(-record.pid!, "SIGKILL"); } catch { /* Already gone. */ }
      }
    }, 10_000);
  }

  if (active?.runId === runId) clearActive();
  record.status = status;
  record.finishedAt = new Date().toISOString();
  await writeRecord(record);
  return record;
}

/** When a file was last appended to, or null when it is not there yet. */
async function lastWriteTime(path: string) {
  return stat(path).then((info) => info.mtimeMs).catch(() => null);
}

/** Everything the UI shows for one run, derived from its files. */
export async function readRun(workspaceId: string, runId: string): Promise<RunSummary> {
  const record = await settle(await readRecord(workspaceId, runId));
  const paths = runDirs(workspaceId, runId);
  const source = await readFile(paths.events, "utf8").catch(() => "");
  const events = cliEvents(record.agent?.cliId);
  const { stats, feed } = events.reduce(source);
  // A CLI that stamps nothing leaves one recoverable time: when the log was last
  // appended to, which is exactly when the last event arrived, and the only
  // figure the "silent for N" readout needs.
  if (!events.stamps) stats.lastEventAt = await lastWriteTime(paths.events);
  const prompt = await readFile(paths.prompt, "utf8").catch(() => "");

  return {
    runId,
    workspaceId,
    status: record.status,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt,
    exitCode: record.exitCode,
    agent: record.agent,
    prompt,
    timeoutMinutes: recordTimeout(record),
    turn: turnOf(record, prompt),
    stats,
    feed: withoutDetail(feed),
    runtime: record.runtime ?? null,
  };
}

/** Every turn of a session, oldest first, for the chat. */
export async function readSessionRuns(workspaceId: string): Promise<RunSummary[]> {
  const workspace = (await listWorkspaces()).find((entry) => entry.id === workspaceId);
  const runs: RunSummary[] = [];
  for (const { runId } of [...(workspace?.runs ?? [])].reverse()) {
    runs.push(await readRun(workspaceId, runId).catch(() => null) as RunSummary);
  }
  return runs.filter(Boolean);
}

/** One feed item with its full detail, found by its sequence number. */
export async function readFeedItem(workspaceId: string, runId: string, seq: number) {
  const record = await readRecord(workspaceId, runId);
  const source = await readFile(runDirs(workspaceId, runId).events, "utf8").catch(() => "");
  const item = cliEvents(record.agent?.cliId).reduce(source).feed.find((entry) => entry.seq === seq);
  if (!item) throw new Error("That event is no longer in the run's feed");
  return item;
}

export interface RunUpdate {
  status: RunStatus;
  stats: RunStats;
  feed: RunFeedItem[];
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  timeoutMinutes: number;
  agent: AgentSelection;
  prompt: string;
  turn: TurnInfo;
  runtime: ContainerRuntime | null;
}

/**
 * Follow one run's events file, calling `onUpdate` as it grows and once more when
 * the run settles. Returns a function that stops following.
 */
export function watchRun(
  workspaceId: string,
  runId: string,
  onUpdate: (update: RunUpdate) => void,
  onEnd: () => void,
) {
  const paths = runDirs(workspaceId, runId);
  const stats = emptyStats();
  const feed: RunFeedItem[] = [];
  let offset = 0;
  let carry = "";
  let stopped = false;
  // Whatever is already in the file when watching begins was written before
  // anyone was looking; only what arrives after this can be timed.
  let observing = false;
  let prompt: string | null = null;

  const tick = async () => {
    if (stopped) return;
    try {
      const record = await settle(await readRecord(workspaceId, runId));
      const events = cliEvents(record.agent?.cliId);

      const size = (await stat(paths.events)).size;
      if (size > offset) {
        const file = await open(paths.events, "r");
        try {
          const length = size - offset;
          const buffer = Buffer.alloc(length);
          await file.read(buffer, 0, length, offset);
          offset = size;
          const chunk = buffer.toString("utf8");
          carry = events.fold(stats, feed, chunk, carry, observing);
        } finally {
          await file.close();
        }
      }
      observing = true;
      if (!events.stamps) stats.lastEventAt = await lastWriteTime(paths.events);

      const isOver = record.status !== "running";
      prompt ??= await readFile(paths.prompt, "utf8").catch(() => "");
      onUpdate({
        status: record.status,
        stats,
        feed: withoutDetail(feed),
        startedAt: record.startedAt,
        finishedAt: record.finishedAt,
        exitCode: record.exitCode,
        timeoutMinutes: recordTimeout(record),
        agent: record.agent,
        prompt,
        turn: turnOf(record, prompt),
        runtime: record.runtime ?? null,
      });
      if (isOver) {
        stopped = true;
        clearInterval(interval);
        onEnd();
      }
    } catch {
      stopped = true;
      clearInterval(interval);
      onEnd();
    }
  };

  const interval = setInterval(() => void tick(), 500);
  void tick();

  return () => {
    stopped = true;
    clearInterval(interval);
  };
}
