// Edit these two strings to rename the header and browser tab together.
export const UI_TITLE = "Proxy Studio";
export const UI_SUBTITLE = "3D Input Composer";
export const UI_TAB_TITLE = [UI_TITLE, UI_SUBTITLE].filter(Boolean).join(" · ");

/**
 * Where the dev server finds a CLI's models: by asking it (`opencode-models`),
 * by reading the catalogue it cached for itself (`codex-models`,
 * `claude-models`), or by asking the provider listing it follows itself
 * (`dsh-models`). `null` means there is no way to find out, so whatever model
 * the CLI is configured with is used and the UI offers no model choice.
 */
export type AgentDiscovery = "opencode-models" | "codex-models" | "claude-models" | "dsh-models" | null;

/** A coding-agent CLI a saved input package can be handed to. */
export interface AgentCliOption {
  /** Stable key stored in saves and local preferences; never rename in place. */
  id: string;
  /** Name shown in the selector. */
  label: string;
  /** Executable a launcher would invoke, also probed for `--version`. */
  binary: string;
  discovery: AgentDiscovery;
}

// Add an entry here to offer another CLI; the selector and the save record follow.
export const AGENT_CLIS: AgentCliOption[] = [
  { id: "opencode", label: "opencode", binary: "opencode", discovery: "opencode-models" },
  { id: "codex", label: "codex", binary: "codex", discovery: "codex-models" },
  { id: "claude", label: "claude code", binary: "claude", discovery: "claude-models" },
  // DeepSeek's own harness; container only (server/runs.ts `checkRunnable`).
  { id: "dsh", label: "deepseek harness", binary: "dsh", discovery: "dsh-models" },
];

export const DEFAULT_AGENT_CLI_ID = AGENT_CLIS[0].id;

export function findAgentCli(id: string | null | undefined) {
  return AGENT_CLIS.find((cli) => cli.id === id) ?? null;
}

/**
 * The effort a launch config starts at whenever the chosen model offers it. Left
 * to itself the UI adopts the CLI's own remembered effort — for claude, whatever
 * that model was last set to in Claude Code (`state.thinking_by_model` in
 * `~/.claude/cache/model-catalog/*-cc.json`), which is often xhigh or max. `null`
 * restores that behaviour; a model without this level keeps the CLI's default.
 */
export const DEFAULT_EFFORT: string | null = "medium";

/** The effort to start a model at: DEFAULT_EFFORT if it offers it, else the CLI's. */
export function startingEffort(variants: string[], cliDefault: string | null) {
  if (DEFAULT_EFFORT && variants.includes(DEFAULT_EFFORT)) return DEFAULT_EFFORT;
  return cliDefault && variants.includes(cliDefault) ? cliDefault : null;
}

/**
 * Default cap on one run; Stop is always available before this, and the launch
 * form can raise or lower it per run. The default is not a generous margin: an
 * observed run took 84 minutes, almost all of it waiting on the provider.
 */
export const RUN_TIMEOUT_MINUTES = 120;
export const MIN_RUN_TIMEOUT_MINUTES = 1;
export const MAX_RUN_TIMEOUT_MINUTES = 1440;

/** A time limit the launcher will accept, or the default when it is not a number. */
export function clampRunTimeout(minutes: unknown) {
  const value = typeof minutes === "number" ? minutes : Number.parseFloat(String(minutes ?? ""));
  if (!Number.isFinite(value)) return RUN_TIMEOUT_MINUTES;
  return Math.min(MAX_RUN_TIMEOUT_MINUTES, Math.max(MIN_RUN_TIMEOUT_MINUTES, Math.round(value)));
}

/*
 * The UI's prompts, modeling and drafting: tests/preambles.test.mjs pins them
 * word for word. No prompt quotes the brief: each
 * points the agent at inputs/prompt.txt. The UI asks for no renders.
 */

/**
 * What a modeling session starts from: the user's boxes, which may leave parts
 * out (spec `model-partial`), or no boxes at all (`model-baseline`).
 */
export type ModelArm = "partial" | "baseline";

const modelTask = (inputs: string) => `Task: write python scripts using the bpy library to create a 3D model \
described by the ${inputs} under inputs/.`;

/** Where the brief and the images are. */
export const MODEL_INPUTS = `The text description is in inputs/prompt.txt, and you can find user-supplied images \
in inputs/ too. Each image is optionally accompanied by a short description in a txt file with the same name \
explaining how to interpret that image.`;

/** Where the boxes are, and how closely to follow them. */
const boxFiles = (where: string) => `The oriented bounding boxes ${where} - treat \
them as approximate 3D references rather than exact targets.`;
const MODEL_BOX_FILES = boxFiles("are in inputs/obb_proxy.json and inputs/bbox.blend");

/** What the boxes weigh against the brief and the images. */
const MODEL_BOX_AIM = `Aim for a good-quality model that meets the joint expectation of the text description, \
the reference images, and the box proxies.`;

/** The UI's boxes are as many as the user placed, which need not be every part. */
export const MODEL_PARTIAL = `The boxes may not cover every part: model anything they leave out from the text \
description and the reference images.`;

/** The aim when there are no boxes. */
export const MODEL_AIM = `Aim for a good-quality model that meets the joint expectation of the text description \
and the reference images.`;

/** Where the work goes and how to run bpy. */
export const MODEL_WORKSPACE = `Your workspace is limited to this directory containing inputs/ and outputs/ only. \
Put all your work in outputs/, like scripts or any renderings, and save the final mesh as outputs/mesh.glb. \
\`bpy\` is installed in a uv-managed venv, so use \`uv run python\` to execute scripts that need it. Check for GPU \
availability first if you want to use GPU to accelerate your rendering.`;

/** The format and frame of outputs/bbox.json, for drafting. */
export const BOX_FORMAT = `Write your boxes to outputs/bbox.json, in this shape:
{"boxes": [{"label": "seat", "description": "square padded cushion", "center": [0, 0, 0.45], "dimensions": [0.5, 0.5, 0.08], "rotation_deg": [0, 0, 0]}]}
Units are metres, right-handed with +Z up; the 3D model's front faces -Y and it stands on the ground plane z = 0. \
center is the box centre; dimensions are its full extents along its own X, Y and Z axes; rotation_deg is optional, \
XYZ Euler angles in degrees (default [0, 0, 0]); description is an optional short cue about shape or function. Use \
short, distinct part names as labels.`;

/** How to check outputs/bbox.json with tools/render_bboxes.py. */
export const BOX_CHECK = `Check your work by running \`uv run python tools/render_bboxes.py\` \
from your working directory. It validates bbox.json, prints every box's extents, \
and renders all the boxes — fixed ones grey and solid, yours coloured and dashed, each \
with a name tag — in perspective, front, right and top views to outputs/renders/bbox_views.png. Look at that image, \
compare it with the references, and revise until the layout is right.`;

/** The first prompt of a modeling session, before the CLI's note. */
export function modelPreamble(arm: ModelArm) {
  return (arm === "partial"
    ? [modelTask("text, images, and bounding boxes"),
      `${MODEL_INPUTS} ${MODEL_BOX_FILES} ${MODEL_PARTIAL} ${MODEL_BOX_AIM}`, MODEL_WORKSPACE]
    : [modelTask("text and images"), `${MODEL_INPUTS} ${MODEL_AIM}`, MODEL_WORKSPACE]).join("\n\n");
}

/** The UI's modeling prompt for a session holding this many boxes. */
export function uiModelArm(boxCount: number): ModelArm {
  return boxCount ? "partial" : "baseline";
}

/**
 * The first prompt of a box-drafting session, which lays out bounding boxes for
 * the user to review instead of modeling anything. The agent writes only the
 * boxes it adds, to `outputs/bbox.json`; the boxes the user placed or accepted
 * are in `inputs/obb_proxy.json` and stay fixed. `tools/render_bboxes.py` is
 * `tools/render_bboxes.py` of this package, copied into the workspace at launch.
 */
export const DRAFT_PREAMBLE = `Task: draft a bounding-box proxy — labeled 3D boxes laying out the parts — for the \
3D model the user describes with whatever they put under inputs/ in your working directory: a brief (inputs/prompt.txt, which may be empty), \
reference images (inputs/image_N.png, each with an optional note in inputs/image_N.txt), and boxes they have already \
placed (inputs/obb_proxy.json, which may hold none). Any of these can be partial or missing. You are not building the \
3D model: a separate modeling agent will later build it from these boxes.

Instantiate bounding boxes reflecting the appropriate granularity inferred from user input: one box per part, at the \
level of detail the brief, images and existing boxes call for — a few large masses when the input is sketchy, finer \
parts when it names or shows them. Get the overall size and proportions right (read them off the images; assume \
realistic real-world sizes when nothing gives a scale), and make parts touch, nest or overlap the way the real parts do.

${BOX_FORMAT} Keep any "color" a box in the file already has.

The boxes in inputs/obb_proxy.json are fixed — the user placed or accepted them. Do not repeat, move or resize them: \
bbox.json holds only the additional boxes, fitted around the fixed ones.

${BOX_CHECK} Then stop, and reply with a short summary of the parts: the user \
reviews the boxes and may ask for changes. Do not write modeling scripts, and do not read or write files outside your working directory — it holds \
everything you need.`;

/** A session either models the object or drafts the boxes it will be modeled from. */
export type SessionTask = "model" | "draft";

/**
 * Appended for CLIs that need to be told something about how their own tools
 * behave. Each note exists because a run was lost to the thing it describes.
 *
 * codex runs its shell tool inside seatbelt, and **bpy segfaults there** — exit
 * 139 with only a USD ArchWarn printed, on this machine regardless of which
 * paths are made writable, so it is not a file-permission problem to fix with
 * `--add-dir`. The trap is that a segfault does not look like a sandbox denial,
 * so codex's own escalation heuristic never fires and it reports the crash as
 * the answer. Told this explicitly it escalates, the automatic reviewer that
 * `--approve-for-me` installs approves, and bpy runs clean.
 *
 * opencode's environment block names two folders: the working directory (the
 * workspace) and a "Workspace root folder", the root of the git repo around it —
 * this project, since workspaces live under `output/`. Agents took the second for
 * their workspace: they cd'd there to run `tools/render_bboxes.py`, read their
 * inputs from there, and when that failed searched the whole repo with `find` or
 * glob, listing other sessions' workspaces. Its note says which folder is which.
 *
 * claude needs no such warning — bpy was verified to import and report its
 * version straight from its Bash tool, with no escalation and no sandbox in the
 * way. Its note is about the shell cap instead. claude's Bash tool returns after
 * 120 s, but unlike opencode's it does not abandon the command: it moves it to
 * the background and says so, and the agent is notified when it finishes. The
 * failure mode is therefore not a killed render but a wasted one — a reply with
 * no output, read as a failure and started again from scratch. Unlike the
 * others, this note came from a probe of the tool, not a lost run, and the
 * 2026-10-20 probes found it unneeded in container runs: no command came near
 * 120 s, with or without a GPU. It is kept because the UI has always sent it.
 */
export const AGENT_NOTES: Record<string, string> = {
  opencode: `Environment note: the "Workspace root folder" in your environment information is \
a repository that happens to contain your working directory — it is not your workspace. Your \
working directory holds everything the task needs. Run every command from it, refer to files by \
paths relative to it, and never cd into, list or search any folder above it.`,
  codex: `Sandbox note: the bpy library crashes with exit code 139 inside the sandbox, and the \
crash does not report itself as a sandbox denial. Every command that imports bpy — directly or \
by running a script that does — must be run with the shell tool parameter \
sandbox_permissions="require_escalated" and a short justification. Other commands can run normally.`,
  claude: `Shell note: the Bash tool returns after 120 seconds and moves the command to the \
background rather than killing it, so a reply saying so means the work is still running — read \
its output file, do not start the command again. A bpy build or render usually runs longer than \
that, so pass an explicit \`timeout\` (milliseconds, up to 600000) on those commands and its \
output comes back in line.`,
};

/**
 * Where an agent runs. `container` (the default) runs each turn in the agent
 * image (container/Containerfile), which holds only the toolchain: the agent
 * sees its workspace at /work and its own home, and can be given full access.
 * `host` is the original runner, the CLI spawned directly on this machine.
 * A session keeps the runtime it was launched with; `PROXY_AGENT_RUNTIME`
 * overrides this for new sessions.
 */
export type AgentRuntime = "container" | "host";
export const AGENT_RUNTIME: AgentRuntime = "container";
/** The agent image, as container/build.sh tags it; `PROXY_AGENT_IMAGE` overrides it. */
export const AGENT_IMAGE = "localhost/proxy-studio-agent:latest";
/**
 * The GPUs a container turn gets (server/gpu.ts): "all", "off", or indexes like
 * "0,1". A host without an NVIDIA GPU gives none either way. `PROXY_AGENT_GPUS`
 * overrides it.
 */
export const AGENT_GPUS = "all";

/**
 * The notes a container run gets instead. Both host notes are about the host:
 * there is no codex sandbox to escape (the container is the sandbox, and codex
 * runs with its own switched off — codexArgv `externallySandboxed`), and no
 * repository around /work for opencode to mistake for the workspace. claude's
 * shell cap is the CLI's own and applies anywhere.
 */
export const CONTAINER_NOTES: Record<string, string> = {
  claude: AGENT_NOTES.claude,
};

/**
 * The full prompt one CLI is launched with: the task's preamble and the CLI's
 * note for that runtime. `arm` picks the modeling prompt (`uiModelArm`).
 */
export function taskPreamble(
  cliId: string,
  task: SessionTask = "model",
  arm: ModelArm = "partial",
  runtime: AgentRuntime = "host",
) {
  const note = (runtime === "container" ? CONTAINER_NOTES : AGENT_NOTES)[cliId];
  const body = task === "draft" ? DRAFT_PREAMBLE : modelPreamble(arm);
  return note ? `${body}\n\n${note}` : body;
}
