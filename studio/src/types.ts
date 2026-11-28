import type { SessionTask } from "../ui.config";
import type { InputState } from "./state/sessionInputs";

export type Vec3 = [number, number, number];

export type TransformSpace = "local" | "world";

export type TransformMode = "translate" | "rotate" | "scale";

/** What the viewport draws: the proxy boxes, the model a run produced, or both. */
export type SceneDisplay = "boxes" | "model" | "both";

export interface OutputFile {
  path: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface SemanticBox {
  id: string;
  label: string;
  description: string;
  color: string;
  center: Vec3;
  dimensions: Vec3;
  rotationDeg: Vec3;
  /** Proposed by a box-drafting agent and not accepted yet. Drafts live in the
   *  session's `outputs/bbox.json`, never in the input package. */
  draft?: boolean;
}

export interface ReferenceImage {
  id: string;
  file: File;
  previewUrl: string;
  description: string;
}

export type SaveState =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "success"; message: string }
  | { kind: "error"; message: string };

/** One model a CLI reports as available, with the configs it accepts. */
export interface AgentModel {
  /** Passed to the CLI verbatim, e.g. `elm/Qwen/Qwen3.5-397B-A17B-FP8`. */
  id: string;
  name: string;
  provider: string;
  /** Provider-specific reasoning presets; empty when the model has none. */
  variants: string[];
  contextTokens: number | null;
  outputTokens: number | null;
  reasoning: boolean;
  toolcall: boolean;
  attachment: boolean;
}

/** What the dev server could detect about one configured CLI. */
export interface AgentCliStatus {
  id: string;
  label: string;
  binary: string;
  installed: boolean;
  /** Empty when the CLI cannot list models; its own default is used instead. */
  models: AgentModel[];
  defaultModel: string | null;
  defaultVariant: string | null;
  /** Why the model list is empty, or how detection went. */
  note: string;
}

export interface AgentSelection {
  /** `id` of an entry in `AGENT_CLIS`. */
  cliId: string;
  binary: string;
  /** `null` means the CLI launches with the model it is configured with. */
  model: string | null;
  variant: string | null;
}

export interface ModelingPayload {
  schemaVersion: "1.0";
  coordinateSystem: "right-handed-z-up";
  units: "meters";
  prompt: string;
  agent: AgentSelection;
  referenceImages: Array<{
    imageIndex: number;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
    description?: string;
  }>;
  semanticBoxes: Array<{
    part_id: number;
    label: string;
    description?: string;
    center: Vec3;
    dimensions: Vec3;
    rotation: {
      quaternion: [number, number, number, number];
      matrix: [Vec3, Vec3, Vec3];
    };
  }>;
}

export interface RunStats {
  steps: number;
  tools: number;
  errors: number;
  tokens: {
    input: number;
    output: number;
    reasoning: number;
    total: number;
    cacheRead: number;
    cacheWrite: number;
  };
  cost: number;
  /** Total local tool time, summed from each tool's own reported span. */
  toolMillis: number;
  /** Session the CLI reported — opencode's session, codex's thread. Codex needs
   *  it by name to resume, so it is read back out of a finished run's events. */
  sessionId: string | null;
  lastTool: string | null;
  lastError: string | null;
  /** When the run last logged anything; null before its first event. */
  lastEventAt: number | null;
  /** Kind of that event, which says what the silence since then means. */
  lastEventKind: "step_start" | "step_finish" | "tool" | "text" | "error" | "other" | null;
}

export interface RunFeedItem {
  /** Position in the run's whole feed, stable across a replay; the handle for
   *  fetching the item's full detail. */
  seq: number;
  /** When the server saw this event; null when the CLI timestamps nothing and
   *  the line was read from a backlog, so its time is genuinely unknown. */
  at: number | null;
  /** `notice`: something the CLI flagged that did not go wrong, e.g. a warning. */
  kind: "tool" | "error" | "text" | "reasoning" | "notice";
  /** One-line summary. */
  text: string;
  /** The full text — a whole reasoning block, a tool's input and output. Only
   *  present when fetched on its own; streams carry `hasDetail` instead. */
  detail?: string;
  hasDetail?: boolean;
}

/** What started a turn: the launch itself, or a message sent to the session. */
export interface TurnInfo {
  kind: "launch" | "message";
  /** The message as typed; empty for a launch. */
  text: string;
  /** Input edits announced with the message, as short phrases. */
  inputsChanged: string[];
}

/** `unknown`: the process is gone but nothing observed how it ended. */
export type RunStatus =
  | "running"
  | "finished"
  | "failed"
  | "stopped"
  | "timeout"
  | "unknown";

/** Where a container turn ran; host turns carry none. */
export interface ContainerRuntime {
  kind: "container";
  /** The tag asked for, and the image it resolved to at launch — what actually ran. */
  image: string;
  imageId: string;
  /** The container's name, for `podman exec` / `podman logs` while it runs. */
  container: string;
  /** NVIDIA GPU indexes the turn could use; empty for a CPU-only turn. Absent on older records. */
  gpus?: string[];
}

export interface RunSummary {
  runId: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  agent: AgentSelection;
  prompt: string;
  /** The cap this run was launched with, in minutes. */
  timeoutMinutes: number;
  turn: TurnInfo;
  stats: RunStats;
  feed: RunFeedItem[];
  runtime: ContainerRuntime | null;
}

export interface RunBrief {
  runId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  promptExcerpt: string;
}

/** A session is a workspace: its inputs, its outputs, and every turn run in it. */
export interface WorkspaceSummary {
  id: string;
  title: string | null;
  createdAt: string;
  agent: AgentSelection;
  /** Modeling, or drafting boxes; sessions from before drafting existed model. */
  task: SessionTask;
  /** The limit the session's next turn runs with, unless the turn changes it. */
  timeoutMinutes: number;
  /** The drafting session a modeling session was started from. */
  fromDraft: string | null;
  /** The session's current brief, for the sidebar's hover card. */
  brief: string;
  boxCount: number;
  imageCount: number;
  /** Newest first. */
  runs: RunBrief[];
}

/** An input package saved by hand, to start new sessions from. */
export interface TemplateSummary {
  id: string;
  /** Given when it was saved; null shows the timestamp instead. */
  name: string | null;
  createdAt: string;
  promptExcerpt: string;
  boxCount: number;
  imageCount: number;
  agent: AgentSelection | null;
}

/** A turn as the chat renders it: server-pushed run state plus a local clock. */
export interface RunView {
  runId: string;
  workspaceId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  timeoutMinutes: number;
  agent: AgentSelection;
  prompt: string;
  turn: TurnInfo;
  stats: RunStats;
  feed: RunFeedItem[];
  runtime: ContainerRuntime | null;
  /** Milliseconds, refreshed locally so the elapsed time ticks between events. */
  now: number;
  /** When this state last came from the server; the clock does not run past it offline. */
  updatedAt: number;
}

/** One `update` frame of the run event stream. */
export type RunUpdatePayload = Omit<RunView, "now" | "updatedAt">;

/** What the UI server can do on its own machine (GET /api/host). */
export interface HostInfo {
  /** False when the server's file manager would not open where the user sees it. */
  canOpenFolders: boolean;
  reason: string | null;
}

/** Everything the UI needs to reopen a session. */
export interface SessionDetail {
  workspace: WorkspaceSummary;
  /** The inputs as last written, which is what the agent currently reads. */
  inputs: InputState;
  /** Every turn, oldest first. Feed items carry no detail here. */
  runs: RunSummary[];
  /** A drafting session's `outputs/bbox.json` as it stands, when there is one. */
  draftFile: { text: string; modifiedAt: string } | null;
}
