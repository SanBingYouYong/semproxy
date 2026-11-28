# ProxyStudio

The interface of [SemProxy](../README.md): a standalone
React + TypeScript studio for bbox-guided agentic 3D modeling. It composes a
modeling brief, reference images, and editable semantic oriented bounding boxes
(OBBs), launches a coding agent on them as a **session**, and then talks to that
session turn by turn while showing what it builds. A coding agent
can also **draft the boxes** from whatever partial brief and images there are,
for the user to review, accept, and then model from.

## Layout

```text
┌ Sessions ────┬ viewport toolbar ────────────────────┬ Properties | Chat ┐
│ ⚙ Proxy …    │                                      │ boxes list        │
│ New  Load ▾  │            3D viewport               │ inspector         │
│ New session  │                                      │ launch / session  │
│ Sep 22 15:12 ├──────────────────────────────────────┤ config            │
│ …            │ brief │ image cards…  │ Inputs/Renders│ — or the chat —   │
└──────────────┴──────────────────────────────────────┴───────────────────┘
```

- **Settings** (the gear in the top left corner): a panel of display settings —
  dark/light appearance, viewport background, colour tone, and lighting — and the
  **Study** section: the switch that records interactions (see *Recording a user
  study*).
- **Sessions** (left): **New** starts a blank draft, **Load** starts a draft from an
  input template, and the list holds every session. The draft sits at the top until
  it is launched.
- **Viewport** (centre): the toolbar, the 3D view, and under it the **input strip**
  — the brief, the reference images as cards with a note each, and a switch that
  flips the cards to the agent's own renders once it has written some. Add images
  by dropping, browsing, or pasting (⌘V / Ctrl+V with the pointer over the image
  cards). Drag the strip's top edge to resize it and the handle between brief and
  cards to widen the brief; both are remembered.
- **Properties | Chat** (right): the box list, the inspector, and the launch panel;
  and, once a session is launched, its chat. Chat is locked until something is
  launched.

## Run locally

Once, from `studio/`: `npm install` for the app, `uv sync` for the Python side
(`bpy` and Pillow, which write `bbox.blend` and normalise images), and the agent
image and its credentials ([`container/README.md`](container/README.md)). Then,
from `studio/`:

```bash
./run.sh
```

It serves on `http://127.0.0.1:8100`; pass another port as its argument
(`./run.sh 8200`) or set `PORT`. The port is strict — a taken port is an
error rather than a silent move to the next one, which matters when an SSH
tunnel points at it. The server stays in the foreground; press `Ctrl-C` to stop
it.

From another machine, forward the port over SSH (`ssh -L 8100:127.0.0.1:8100
server`; this works through a `ProxyJump` gateway too, since the target is
resolved on the server) and open `http://localhost:8100`.

The folder buttons — **Open templates folder**, a session's folder in the
sidebar, and **Workspace** / **Run folder** in the chat's info panel — run the
server's file manager, which only helps when you share the server's desktop. The
server works out whether you do (`server/hostDesktop.ts`, reported at
`GET /api/host`): on Linux it needs a display (`DISPLAY` or `WAYLAND_DISPLAY`, an
`ssh -X` one included) and `xdg-open`, and on macOS and Windows it must not have
been started over SSH. When it cannot, the buttons are greyed out and ignore
clicks, and hovering one says why. The endpoint carries no paths, so nothing
about the server's layout reaches the browser. `PROXY_UI_OPEN_FOLDERS=1` or `0`
overrides the guess.

The equivalent manual command is:

```bash
npm run dev
```

The app uses Blender-compatible right-handed, Z-up coordinates and meters. The
3D editor supports orbit/pan/zoom and direct translate, rotate, and scale gizmos.
Keyboard shortcuts are `G` (move), `R` (rotate), `S` (scale),
`Cmd/Ctrl+D` (duplicate), and `Delete` (remove).

**Reset camera** (the first toolbar button) fits whatever the viewport is currently showing — the boxes where
they have been moved to, the produced model at whatever size it came out, or both —
and returns the camera to its canonical orientation on the way. The distance is
clamped to the orbit limits, and fog and the grid fade scale with it, so framing a
scene much larger than the default one does not simply bury it in fog.

Use the viewport **Undo / Redo** buttons or `Cmd/Ctrl+Z` and
`Cmd/Ctrl+Shift+Z` (`Ctrl+Y` also works). History includes box creation,
duplication, deletion, and inspector edits. Each gizmo drag or focused inspector
field edit is one step, with up to 100 steps retained for the current session.
A new edit after undo clears redo history. Text fields keep native text shortcuts.

**Appearance** in the settings panel switches the whole page between light (the default)
and dark mode. The **Background** swatch sets an independent viewport color; **Reset** restores the current theme's default. Handle hover highlights darken
on light viewport backgrounds and brighten on dark ones. Both appearance preferences
persist locally across reloads. The grid adapts to light or dark backgrounds.

## Appearance and manipulation

Edit `UI_TITLE` and `UI_SUBTITLE` in `ui.config.ts` to change the sidebar
title and browser-tab title together. Set the subtitle to an empty string to hide it.

The **Local / Global** switch changes the axes for move, rotate, and scale.
All three modes default to Local. Hotkeys appear directly below their icons.
Global scale keeps the box center and rotation; when stretching a rotated box
would cause shear, it fits the smallest enclosing box with the original rotation.
Local scale changes dimensions along the box's own axes as before.

The magnet button beside it toggles **snapping** (on by default; remembered
locally). While a box is moved with the gizmo, the nearest contact with another
box within about 12 screen pixels pulls it into exact contact — corner to corner
first, then corner or edge onto an edge, then corner onto a face, which makes
parallel faces flush. An axis-constrained drag stays on its axis. Scaling snaps
the faces the drag moves onto other boxes' corners and faces; since the gizmo
scales about the centre, the opposite face moves with it. Rotation and uniform
scaling do not snap. Hold **Shift** to suspend snapping, mid-drag included. A
yellow dot marks the point being snapped to. The geometry is in
`src/state/boxSnapping.ts`.

Briefs and image notes have no character cap. PNG, JPG, and WEBP references have
no app-imposed count or file-size cap, and the launch endpoint has no fixed request
size cap. Available browser/server memory and disk space still bound large inputs;
the local endpoint currently buffers the multipart request in memory.

## Coding agent

The **Launch config** at the bottom of the Properties tab picks which agent CLI,
model, and effort (the model's variant) the **next launch** runs with — **Start
modeling** or **Draft boxes for me**. Model names are never typed: the dev server
asks each CLI what it has and the UI offers only that.

**Limit (min)** beside them is the time limit for **each turn** — the launch and
every message after it. It defaults to `RUN_TIMEOUT_MINUTES` from
`ui.config.ts`, persists locally across reloads, and is clamped on blur and
again on the server to 1–1440 minutes; anything unparseable falls back to the
default. Each run records the limit it was launched with, so changing a field
never moves the deadline of a run already going. Provider latency varies enough that
the default is not a generous margin — one observed run took 84 minutes.

Edit `AGENT_CLIS` in `ui.config.ts` to change the offered CLIs. Each entry
supplies an `id` (stable key stored in saves), a `label`, the `binary`, and a
`discovery` mode:

- `"opencode-models"` — the server runs `opencode models --verbose` and reads back
  each model's id, display name, provider, context and output limits, tool/image/
  reasoning capabilities, and its variants (opencode's provider-specific reasoning
  presets, passed as `--variant`). Models are grouped by provider in the selector,
  and the capability line under it shows the selected model's configs. The model
  preselected is the one opencode itself would use — the most recent entry in
  `~/.local/state/opencode/model.json` (honoring `XDG_STATE_HOME`), with the
  variant recorded there — falling back to the first listed model.
- `"codex-models"` — codex has no listing command, so the server reads the
  catalogue codex itself last fetched, `$CODEX_HOME/models_cache.json` (`CODEX_HOME`
  defaults to `~/.codex` — codex ignores XDG). Entries codex does not mean to show
  are skipped, which keeps internal ones like its auto-review model out of the list.
  A container session reads the catalogue the image's own codex fetched instead —
  the newest `agent-home/.codex/models_cache.json` among the workspaces whose
  `client_version` is the image's codex (see `container/README.md`), falling back
  to the host's until one exists.
  Each model's **reasoning efforts** (`low` … `ultra`) are offered in the same
  variant selector opencode uses for its reasoning presets, and passed as
  `-c model_reasoning_effort=…`. The preselected model and effort are the ones
  `~/.codex/config.toml` names, so whatever you set codex to locally is what the UI
  starts on — except that `DEFAULT_EFFORT` (below) wins when the model offers it.
- `"claude-models"` — Claude Code has no listing command either, but every surface
  it serves caches the catalogue it was given under
  `$CLAUDE_CONFIG_DIR/cache/model-catalog` (`CLAUDE_CONFIG_DIR` defaults to
  `~/.claude`). There is one file per auth identity *and* per surface — `-cc` is the
  CLI, `-ccd` the desktop app — and they agree on the models but not on what each was
  last set to, so the CLI's own file wins and the newest breaks a tie. Each model's
  **effort levels** (`low` … `max`) are offered in the same variant selector, and
  passed as `--effort`; a model with `thinking.type: "none"` (Haiku) offers none, and
  the selector says so by having nothing to choose. The preselected model is the one
  that file's `state` records, so whatever you set `claude` to locally is what the UI
  starts on. Its effort there is whatever that model was last set to in Claude Code,
  often `xhigh` or `max`, so the UI starts every model at `DEFAULT_EFFORT`
  (`medium`, in `ui.config.ts`) instead whenever the model offers it; set it to
  `null` to start on the CLI's remembered effort again. This applies to every CLI. A container session reads the same file (a container turn
  caches none) but drops the models whose `min_claude_code_version` is newer than
  the image's claude (see `container/README.md`).
- `"dsh-models"` — DeepSeek Harness lists no models of its own: it reads DeepSeek's
  `https://api.deepseek.com/models` at the start of every run, so the server asks the
  same listing with `DEEPSEEK_API_KEY`. Every model offers dsh's efforts `off`,
  `low`, `high` and `max` (no `medium`, so it starts at dsh's own `high`), and the
  default model is dsh's, `deepseek-flash`. dsh exists only in the agent image: it is
  listed as not installed on a host runtime or when the image has no
  `proxy-agent.dsh-version` label (built before dsh was added).
- `null` — the CLI has no listing command, so the UI shows no model choice, says it
  launches with the last config that CLI was set to, and the save records
  `"model": null`. No CLI is set up this way now; the mode remains for adding one.

`GET /api/agent-clis` returns the detection result, cached for 30 seconds; the
refresh button beside the panel title re-detects with `?refresh=1`. A CLI that is
not installed reports `installed: false` and can still be saved with its default.

The launch endpoint re-runs detection and rejects any model or variant the CLI does
not currently report, so a session never names something the launcher could not
run. The draft's CLI choice persists locally across reloads; the model is
re-detected each time.

Once a session is launched, the panel shows its **Session config** as well. The
CLI is fixed (a session cannot change agent), while model, effort, and limit stay
editable and apply from the next turn. A model or effort change is checked against
what the CLI offers when the message is sent, and the change is recorded in the
session's `workspace.json` together with the limit.

The launch config is separate, and opening a session never changes it. In a
box-drafting session both are shown: **Drafting session config** for the drafting
agent's next turns, and **Launch config · for modeling** for what **Start modeling**
launches. The second can name any CLI, so boxes drafted with, say, opencode can be
modeled with claude. A modeling session shows only its session config. Click a
config's title to fold it down to a one-line summary and back; the choice is
remembered locally and applies to both. Both start folded.

## Drafting boxes

**Draft boxes for me**, under **Start modeling**, launches a box-drafting session
instead: an agent that lays out labeled boxes for whatever the composer holds — a
brief, images, boxes, or any part of them (it needs a brief or an image). The
right panel switches to its chat as for modeling.

The drafting workspace holds the usual input package minus `bbox.blend`, plus the
render tool:

```text
workspace/inputs/            prompt.txt, image_N.png/.txt, obb_proxy.json (fixed boxes, may be empty)
workspace/tools/render_bboxes.py   copied from tools/ at launch
workspace/outputs/bbox.json  the agent's draft: only the boxes it adds
workspace/outputs/renders/bbox_views.png   the tool's four-view check image
```

The prompt is `DRAFT_PREAMBLE` in `ui.config.ts`. It tells the agent to
instantiate bounding boxes reflecting the appropriate granularity inferred from
the input, to leave the boxes in `inputs/obb_proxy.json` alone (they are the
user's, or drafts the user accepted), and to write only additional boxes to
`outputs/bbox.json`:

```json
{"boxes": [{"label": "seat", "description": "square padded cushion",
            "center": [0, 0, 0.45], "dimensions": [0.5, 0.5, 0.08], "rotation_deg": [0, 0, 0]}]}
```

`rotation_deg` (optional) is XYZ Euler degrees composed as the editor does,
R = Rx·Ry·Rz; `description` and `color` are optional. The agent checks its work
with `uv run python tools/render_bboxes.py`, which validates the file (exit 1 with
a list of problems), prints each box's extents with warnings — below the ground,
repeating a fixed box, duplicate labels, nothing touching the ground — and draws
all boxes in perspective, front, right, and top views on one sheet: fixed boxes
grey and solid, drafts coloured and dashed, every box name-tagged, the
orthographic views on a shared metric grid. It is plain numpy + Pillow, so it
runs in well under a second. It finds the workspace from its own location, so it
works whichever directory it is run from (agents have run it from the repo root,
with a made-up `--workspace` flag), and a bare `python3` without numpy gets the
right command instead of a traceback. When the layout looks right the agent ends its turn;
the image shows up under **Renders** like any other.

The viewport reads `bbox.json` as **draft boxes** whenever it changes — during the
turn as well, since outputs are polled while one runs — and draws them with a
dashed outline, a fainter fill, and a dashed name tag carrying a **✓**. A box
without a `color` takes the palette slot after the fixed boxes, the rule the
render tool uses, so it is the same colour in both. Each turn's rewrites of the
file are one undo step, and a draft keeps its identity (and its selection) across
rewrites by its label.

Reviewing is ordinary editing: move, resize, rename, or delete drafts, and accept
one with the **✓** on its tag or in the box list, or all of them with **Accept
drafts** in the card under the agent's last message. Accepting, like every edit,
is undoable. A reply continues the drafting session: the fixed boxes are rewritten
into `inputs/obb_proxy.json`, the drafts as the user left them into
`outputs/bbox.json`, and the message tells the agent what changed (`draft box
"boom" was accepted, moved`) and always to re-read both files before continuing.

**Start modeling** — in the Properties tab or beside **Accept drafts** — launches
the modeling task from there: pending drafts are accepted, the drafting session's
inputs are saved as they now stand, and a new modeling session starts in a clean
workspace with the usual package, with the launch config as it is at that moment,
and a fresh agent session. Its `workspace.json` records `fromDraft`. Drafts are
never part of an input package or a template until accepted.

A change to `DRAFT_PREAMBLE` or to a CLI's flags changes what the agent is
asked or how it runs, so `tests/preambles.test.mjs` and the `*Argv` tests pin
both.

## Input package and templates

Whatever the composer holds is written as an **input package** — the directory the
agent reads:

```text
prompt.txt        Modeling brief as plain text
image_1.png       First uploaded image, normalized to PNG
image_1.txt       Optional note for image_1.png
image_2.png       Additional images use the same numbering
obb_proxy.json    Labeled semantic OBB records
bbox.blend        Boxes-only Blender scene matching obb_proxy.json
```

An `image_i.txt` file is created only when that image has a non-empty note. The
Blender file contains only the `Part_Bounding_Boxes` collection. Each wireframe
cube is named `<part_id>-<label>`, carries no custom properties, and uses the
center, full dimensions, and quaternion orientation in `obb_proxy.json`. PNG
normalization and `bbox.blend` generation (`tools/build_package_assets.py`) use
Pillow and `bpy` from this package's own `.venv` (`uv sync`).

Beside every package sits `ui_state.json`: the composer's own view of it — box
colours, Euler rotations, original image names — so loading it back is exact. It is
never placed inside the agent's `inputs/`. Packages written before it existed load
from `obb_proxy.json` alone (rotations recovered from the matrix, colours from the
palette).

**Templates** are packages saved by hand. **Save as template** (in the Properties
tab, for a draft or a launched session alike) asks for a name — Enter saves,
Escape cancels, and a blank name leaves the template shown by its timestamp, the
placeholder in the field — and writes it to `templates/<timestamp>/`
with an `agent.json` for the selection and a `template.json` holding the name.
**Load ▾** in the sidebar lists them by name, with the brief underneath; click one
to load it into the draft. Hovering an entry shows three buttons: **rename** (edit
in place, Enter keeps, Escape cancels, blank goes back to the timestamp),
**duplicate** (a copy under a new timestamp, named "… copy" when the original has
a name), and **delete**, which after a confirmation moves the folder to
`output/trash/<timestamp>-template-<id>/` rather than erasing it. **Open
templates folder** at the foot of the menu opens the directory. Nothing writes a
template implicitly. `templates/` is tracked by git (`output/` is not), so
templates are shared by committing them and appear for others after a pull; a
discard shows up as a deletion to commit.

Example JSON payload:

```json
{
  "schemaVersion": "1.0",
  "coordinateSystem": "right-handed-z-up",
  "units": "meters",
  "prompt": "Create a compact autonomous excavator…",
  "agent": {
    "cliId": "opencode",
    "binary": "opencode",
    "model": "elm/Qwen/Qwen3.5-397B-A17B-FP8",
    "variant": "high"
  },
  "referenceImages": [
    {
      "imageIndex": 1,
      "fileName": "front-view.png",
      "mimeType": "image/png",
      "sizeBytes": 482013,
      "description": "Front view showing the track spacing"
    }
  ],
  "semanticBoxes": [
    {
      "part_id": 0,
      "label": "main body",
      "description": "Primary chassis and engine enclosure",
      "center": [0, 0, 1.15],
      "dimensions": [3.4, 2.1, 1.35],
      "rotation": {
        "quaternion": [1, 0, 0, 0],
        "matrix": [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
      }
    }
  ]
}
```

The editor continues to expose XYZ Euler angles for direct manipulation, but
the saved OBB representation is a normalized quaternion in Blender order
`[w, x, y, z]`. The redundant 3×3 matrix follows the prior PartNet-Symh trial
format and stores the box axes as columns.

## Where the agent runs

By default every turn runs in the **agent container** — `podman run` of the image
built by `container/build.sh`, with the workspace mounted at `/work` (its
`inputs/` read-only) and `agent-home/` as the container's HOME. Nothing else of the
machine is visible to the agent: not this repository, not the datasets, not your
own CLI homes. See [`container/README.md`](container/README.md) for the image,
the credentials each CLI gets, and the limits.

Everything below still holds in a container session. The child the runner
spawns is `podman run`, which exits with the CLI's code; the CLI inside writes
straight to the run's `events.jsonl` and `stderr.log`, handed in as file
descriptors, because podman 3.4 drops data when it forwards a container's
stdout. `run.json` records the whole podman command line (credentials go by name
only) and a `runtime` block with the image tag, the image id it resolved to, the
container's name and its GPUs. Stopping runs `podman stop`. The info panel shows
the image and GPUs and, while the turn runs, copies the `podman exec` command
that opens a shell beside the agent.

A session keeps its runtime (`workspace.json` → `runtime`; sessions from before
it ran on the host). New sessions follow `AGENT_RUNTIME` in `ui.config.ts`, or
`PROXY_AGENT_RUNTIME=host|container` in the dev server's environment. The
host-specific notes in `AGENT_NOTES` are not sent to a container run —
`CONTAINER_NOTES` holds the ones that still apply. The rest of this section
describes host runs where they differ.

## Sessions and turns

**Start modeling** (or **Draft boxes for me**) writes a new workspace — the session —
from the composer's inputs and starts its first turn there. Nothing else is written. Only one turn runs at a time
across all sessions. `opencode`, `codex`, and `claude` are all driven.

```text
output/workspaces/<timestamp>/
  workspace.json          agent, limit, task (model/draft), title, whether the home is isolated
  ui_state.json           the composer's view of the current inputs
  workspace/inputs/       the input package the agent reads
  workspace/outputs/      where the agent puts its work
  workspace/.cache/       tool caches for a codex run (inside the sandbox's root)
  input_history/<ts>/     earlier inputs, moved aside when they were rewritten
  agent-home/             container: the CLI's HOME; host: isolated XDG dirs, opencode only
  runs/<timestamp>/       one per turn
    run.json              status, pid, argv, exit code, what started the turn
    prompt.txt            exact prompt sent
    events.jsonl          raw event stream, in whichever CLI's dialect ran
    stderr.log
    exit_code             written by the run itself as it exits
```

### The chat

After a launch the right panel switches to **Chat**. Each turn reads as a message
and what the agent did about it:

- The first bubble is the **inputs sent** — the brief and the agent it went to;
  later bubbles are your messages. Clicking a bubble shows the exact prompt.
- Under it the turn's events: tool calls with their outcome, reasoning, the agent's
  replies, errors. **Any event opens full-size** — a whole reasoning block, a tool's
  input and output — with **Events** to go back. The stream carries only one-line
  summaries; the full text is fetched on demand from
  `GET /api/runs/<workspace>/<run>/feed/<seq>`.
- A divider closes each turn with its duration and outcome (finished, interrupted,
  timed out, failed).
- The **info bar** at the top shows the current turn's elapsed time against its
  limit, steps, and tools; clicking it opens the turn's full statistics, session
  totals, and buttons for the workspace and run folders.

The composer always **continues this session** — there is no fresh-session switch;
a fresh start is **New**, or **Save as template** then **Load**. Enter sends,
Shift+Enter is a newline.

- **While a turn runs, a message waits.** It appears as a dashed **Queued** bubble
  and is sent when the turn ends. Its **Send now — interrupts** button stops the
  turn and sends it straight away instead; the next turn waits (up to 15 s) for
  the interrupted process to exit, so two processes never resume one session. The
  queue is kept per session in the browser, so it survives a reload; a turn that
  ends while nobody is watching leaves it queued rather than sending it later.
- With the composer empty, its button **interrupts** the turn. A queued message
  behind an interrupted turn is not sent automatically — it waits for **Send**.
- **Inputs are locked while a turn runs**: no gizmo, no inspector, no brief or
  image edits, no box shortcuts. The viewport stays fully viewable. When the turn
  ends or is interrupted they unlock, and any edit made then is shown above the
  composer as **Inputs updated · …** — e.g. `box "boom" was resized`. Sending
  writes the new package into the workspace (the old one moves to
  `input_history/`) and opens the message with a note telling the agent what
  changed and to re-read `inputs/`. Switching away from a session with unsent
  edits asks first.

A follow-up turn resumes the CLI's own session:

- opencode passes `--continue` and picks the session up out of
  that workspace's own agent home. codex has no `--continue`: it resumes a thread by
  name, so the launcher reads the newest `thread_id` back out of the workspace's own
  event logs and passes it to `codex exec resume`. claude works the same way, by
  session id rather than thread id — and a resumed claude run keeps the *same* id
  rather than minting a new one, so the first run's id keeps working however many
  times the workspace is continued. If no session id can be found — the first turn
  died before the CLI reported one — the message carries the whole task prompt.

  claude has no working-directory flag at all in either mode — no `-C`, no `--dir` —
  so both a fresh run and a resumed one go wherever they were spawned, and the
  session store is keyed by that directory too. The launcher spawns with the
  workspace as its cwd, which is what makes both land in the right place.

  `codex exec resume` takes a much smaller flag set than `codex exec`, which shapes
  the launcher: it rejects `--approve-for-me` outright, so the keys behind that flag
  (`approval_policy`, `approvals_reviewer`, `sandbox_mode`) are passed as `-c`
  instead — verified to give a resumed session the same escalation and the same
  unescalated write access. It also has **no `-C`**, so a resumed run takes its
  working directory from the process that spawned it; the launcher already spawns
  with the workspace as its cwd, which is the only reason that is safe. Run it from
  anywhere else and the agent writes wherever you happened to be.

For opencode the agent home is per workspace, not per run, so its session database
persists and a later run in the same workspace can continue the same session.
Seeding it copies `~/.local/share/opencode/auth.json` (and the models cache) into
`agent-home/`, so **those workspaces contain a copy of your provider credentials** —
`output/` is gitignored, but treat the folders accordingly.

**codex and claude deliberately keep their own homes.** `CODEX_HOME` and
`CLAUDE_CONFIG_DIR` are left pointing at `~/.codex` and `~/.claude` rather than being
redirected into the workspace, because both hold OAuth tokens that the CLI refreshes
in place: a second copy refreshing the same credentials can rotate your own login out
from under you. The trade is that their sessions land in your normal CLI history
(where `codex resume` and `claude --resume` can reach them) and those workspaces are
not self-contained. codex additionally gets its own tool caches inside the workspace,
which is what its sandbox needs; claude runs no sandbox here and needs none.

The first turn's prompt is the modeling prompt for the boxes the session's inputs
hold (`uiModelArm`: `model-partial` when there are any, which tells the agent they
may not cover every part, and `model-baseline` when there are none) or
`DRAFT_PREAMBLE` (drafting) from `ui.config.ts`, followed by that CLI's entry in `AGENT_NOTES` (or, in a
container, `CONTAINER_NOTES`) if it has one. Neither quotes the brief: the agent
reads `inputs/prompt.txt`.
`tests/preambles.test.mjs` holds the texts in full, so a change to a piece that
alters what the UI sends fails there first. Later turns send your message (with the
inputs note, when there is one). Each turn's time limit comes from the session
config; interrupting is always available before it.

### What codex needs that opencode does not

codex sandboxes its own tool calls, where opencode ran with `--auto` and no sandbox
at all. Three consequences are baked into the launcher, and each was found the hard
way:

- **bpy segfaults inside the sandbox** — exit 139 with only a USD `ArchWarn`
  printed. It is not a path permission problem: it still crashes with the venv,
  `/tmp`, and the cache all made writable. The trap is that a segfault does not look
  like a sandbox denial, so codex's own escalation heuristic never fires and it
  reports the crash as the result. `AGENT_NOTES.codex` therefore tells the agent
  outright to run anything importing bpy with `sandbox_permissions="require_escalated"`.
  Told that, it escalates, the automatic reviewer approves, and bpy runs clean.
- **An approval route has to exist** or no escalation is possible: plain `codex exec`
  leaves the approval policy at `never` and refuses every request. A fresh run passes
  `--approve-for-me`, which installs the automatic reviewer and implies the
  workspace-write sandbox — and which **cannot be combined with `--sandbox`**.
- **`--ignore-user-config`** keeps runs reproducible: none of your plugins, MCP
  servers, or `notify` hooks load. Auth still comes from `CODEX_HOME`. The model and
  effort your config would have supplied are passed explicitly instead, so the
  selection recorded in the save is what actually runs. `-c notify=[]` is belt and
  braces for the same thing — the configured notifier is a GUI app, which a headless
  run must never summon.

### What claude needs that codex does not

Almost the opposite set, because Claude Code's Bash tool is not sandboxed here:

- **bpy just works.** `uv run python -c "import bpy"` returns `bpyok 5.2.0 LTS`
  straight from the Bash tool, with no escalation and nothing to grant, so
  `AGENT_NOTES.claude` carries no sandbox warning at all.
- **Nothing confines the run to its workspace either.** `--permission-mode
  bypassPermissions` is what `--auto` is for opencode: an unattended run has nobody
  to answer a prompt, and anything that would ask is otherwise refused outright. It
  is not a sandbox, so the only thing keeping the agent inside its workspace is the
  preamble's instruction and the cwd it was spawned in — the reverse of codex, which
  is confined by seatbelt and has to be told how to escape.
- **The shell cap is different in kind.** claude's Bash tool also returns after 120 s,
  but unlike opencode's it does not abandon the command: it moves it to the
  background and says so, and the agent is notified when it finishes. The failure
  mode is therefore not a killed render but a wasted one, so `AGENT_NOTES.claude`
  says to read the output file rather than start the command again, and to pass an
  explicit `timeout` (up to 600000 ms) on a build or render so its output comes back
  in line.
- **`--safe-mode`** is the analogue of codex's `--ignore-user-config`: no CLAUDE.md
  discovery, hooks, MCP servers, plugins, custom agents, or output styles from your
  own configuration load, so what runs is the brief and nothing else. Auth, model
  selection, and the built-in tools are untouched, which is why it is preferred to
  `--bare`.
- **`--output-format stream-json` requires `--verbose`**, or the run prints its final
  answer and nothing the chat could show while it goes.

The child is spawned detached with its stdout wired straight to `events.jsonl`, so
the stream keeps filling even if Vite restarts, and stdin is `/dev/null` because
`opencode run` waits on an open stdin and would otherwise never start (codex reads
stdin too, but takes the EOF and carries on). Everything the UI shows is derived
from those files, so reloading the page — or restarting the dev server — picks the
live run back up.

Because a run outlives the server that launched it, it records its own outcome: the
CLI is wrapped in `sh -c '"$@"; printf %s "$?" > "$RUN_EXIT_FILE"'` (the prompt
stays a single argument, nothing is pasted into a shell string) so `exit_code` lands
on disk regardless of who is watching. A record still marked `running` whose process
is gone is settled from that file — `finished`, or `failed` with the code. Only a
run that left no `exit_code` at all becomes `unknown`, which means exactly that: the
process ended and nothing observed how.

A dropped event stream is never mistaken for a stalled run. `EventSource` is left to
reconnect on its own, the chat shows **reconnecting** and freezes its clock at the
last server update rather than counting upward, and a 5-second poll of the run
endpoint runs underneath as a floor. Server-side, every async handler is wrapped so a
rejection answers the request instead of ending the process, and an
`unhandledRejection` guard keeps a stray one from killing a server with a run in
flight.

The chat's info panel shows status, steps, tools, errors, token counts, cost,
**tool time**, and elapsed time for the current turn, and totals for the session.
Tool time is summed from each tool's own reported span, so the gap between it and
elapsed is what the run spent waiting on the provider — the split that explains why
the same brief and model can take 2 minutes or 84. The info bar shows elapsed against the turn's limit.

Three of those readouts mean something narrower for **codex**, because its stream
says less than opencode's:

- **Steps** counts turns, and one `codex exec` is a single turn however many tools it
  runs, so it sits at 1. opencode's step count is per model round-trip.
- **Tokens** arrive only in codex's closing `turn.completed`, so they stay at zero
  until the run ends rather than climbing as it goes.
- **Tool time** is measured by the server between a tool's `item.started` and
  `item.completed`, because codex reports no duration of its own. That means it
  counts only spans that happened while the page was watching; reload mid-run and it
  restarts from there. For the same reason the feed shows `--:--:--` against events
  replayed from a log rather than inventing a time for them — **codex timestamps
  nothing**. The one time that survives is the log's own mtime, which is when the
  last event landed, so the silence readout below stays correct across reloads.

One codex "error" is not counted as one: after a model change between turns, codex
resumes the thread with a warning (`This session was recorded with model … but is
resuming with …`) sent as an error item, and the turn carries on normally. The feed
shows it as a grey **Notice** instead.

**claude** has the opposite problem — its stream says more than opencode's, not less:

- **Steps** counts distinct `request_id`s, one per model round-trip, which is what
  opencode's step count means too.
- **Tokens** climb as the run goes. Every assistant line repeats the usage of the
  request it belongs to, each reading a little more complete than the last, so usage
  is kept per request and re-summed rather than added up line by line; the closing
  `result` then replaces the running sum with the authoritative one. Note that
  Anthropic counts only *uncached* input in `input_tokens`, so on a long run the
  `in` readout stays small while the bulk sits in the cache-read figure.
- **Tool time** is exact and survives a replay. A tool reports both ends — the
  `tool_use` block and its matching `tool_result` — and claude stamps every one of
  those lines with an ISO timestamp, so a finished run reloaded off disk reads
  exactly as the live one did, feed times included. It is also the only one of the
  three that shows a tool *while it runs*, which is why its **quiet** label is more
  trustworthy than opencode's.

Silence is labelled rather than left ambiguous. After a minute with nothing logged,
the working line under the running turn gains a badge: **awaiting the model** when the last event was a
`step_start`, meaning the turn began and nothing has come back, which is provider
latency; **quiet** when the agent already had control, so a tool is most likely still
running — opencode only logs a tool once it ends, so a long `bash` looks exactly like
a gap; and **no events yet** when the CLI has logged nothing at all since launch,
which is what a run hung before it started looks like. The last two turn red past ten
minutes; provider latency stays plain, because it is normal here. Endpoints:
`POST /api/sessions` (multipart, launch), `POST /api/runs` (next turn),
`GET /api/runs/active`, `GET /api/runs/<workspace>/<run>`,
`GET /api/runs/<workspace>/<run>/events` (SSE),
`GET /api/runs/<workspace>/<run>/feed/<seq>`, `POST /api/runs/<workspace>/<run>/stop`,
`GET /api/workspaces`, `POST /api/study/log` (a batch of recorded events),
`GET /api/workspaces/<id>/session`,
`POST /api/workspaces/<id>/inputs` (multipart), `GET/POST /api/templates`, and
`POST /api/open-folder`.

## Viewing the produced model

The toolbar's **Boxes** and **Model** checkboxes choose what the viewport draws;
**Model** is disabled until the open session has a `.glb` or `.gltf` in
`workspace/outputs/`, and at least one of the two always stays on. The first time a
model appears it is switched on beside the boxes, so the result shows up against
the boxes it was built from without taking the viewport away mid-run. With several
model files, a selector picks between them. **Labels**, between the two, shows or
hides the boxes' name tags; it belongs to **Boxes**, so it greys out and the tags go
with them whenever the boxes are hidden, and it keeps its own setting for when they
come back. The tags keep one size on screen however far you zoom. Outputs are
re-read every 10 s while a turn runs, so a model or render written mid-turn appears
without waiting for the end.

The input strip's **Renders** switch shows the images the agent wrote to
`workspace/outputs/` (PNG, JPG, WEBP); click one to see it large. The first time a
turn's own renders appear — a file written after that turn started — the strip
flips to them by itself, **once per turn**: switch back to the inputs and it stays
there for the rest of that turn. If it is already showing the renders, nothing
changes.

glTF is Y-up and this scene is Blender's Z-up, so the model is rotated a quarter
turn about X when it is added — the two then share one coordinate space and can be
compared directly.

### View transform

The **Color tone** setting under the background swatch picks the tone curve
the viewport puts between the model's colours and the screen — AgX, ACES
(the default, and what the viewport always did), Neutral, or Standard. The
setting is remembered locally.

It exists because the agent's renders and this viewport were disagreeing about
what a model looked like, and neither was wrong. Blender's default view transform
is **AgX**, which compresses the gamut hard: a body panel whose glTF base colour
is sRGB (237, 196, 63) — 73% saturated — came out of the render at (199, 182, 139),
barely 30%. R3F meanwhile applies ACES Filmic unless told otherwise. So the agent
was judging its work by one tone curve and you were judging it by another.

Set **AgX** to see what the agent saw when it looked at its own renders, and
**Standard** to see the colours the glTF actually carries. Forcing the agent to
render in Standard would also have closed the gap, but it takes a choice away
from whoever writes the brief and leaves every past render incomparable.

### Lighting

The **Lighting** setting under **Color tone** matters only when the shown model carries
lights of its own (it is greyed out otherwise). **Model**, the default, draws it
under those lights, with the studio rig's ambient and sky light turned down to a
faint fill and its sun off; **Studio** switches the model's lights off and draws it
under the rig, the neutral inspection view. The setting is remembered locally.

It exists because a lamp-lit scene came out burnt white here while the agent's own
render of it was a dim, warm room. Three things stacked up, the first by far the
largest:

- **Units.** Blender's glTF exporter, in its default *Standard* lighting mode,
  writes lights in photometric units: P watts becomes P / 4π × 683 candela. three's
  GLTFLoader copies that into `light.intensity` as-is, and three has no photometric
  exposure — an intensity of 1 already lights a white surface to about white. The
  office lamp's 35 W point light arrived as 1902. Models whose `asset.generator` is
  Blender's exporter now have the 683 divided back out, which gives the intensity
  Cycles itself lit with.
- **The studio rig.** Ambient, sky and sun lights were always on, adding fill to a
  scene whose brief asked for light from the lamp only.
- **No shadows.** GLTFLoader leaves shadows off, so the bulb inside the shade lit
  the room straight through it. The model's lights and meshes now cast and receive
  them. The translucent proxy boxes no longer cast shadows, since a lamp sits inside
  its own box.

What still differs from the agent's render is bounce light, which a rasterizer does
not compute, and the render's own exposure (+1.25 EV in the office scene), which a
glTF does not carry. **AgX** under **Model** is the closest match.

Worth knowing if you touch this: three bakes the tone mapping into each compiled
shader, so setting `gl.toneMapping` alone changes nothing already on screen. The
`ToneCurve` component traverses the scene marking materials `needsUpdate`, which
is what actually makes the change visible.

The viewport shows the open session's outputs. On page load, a turn still running
reopens its session (`GET /api/runs/active`). Files are listed by `GET /api/workspaces/<id>/outputs` and served by
`GET /api/workspaces/<id>/outputs/<path>`, which resolves the path after following
symlinks and refuses anything outside that workspace's outputs. Outputs are served
`no-store`, and the model URL carries the file's own `modifiedAt` as its
cache-buster (`src/state/modelUrl.ts`). It used to carry the run id, on the
reasoning that a rerun overwrites its outputs in place — true, but the run id is
fixed when a run *starts*, so watching a resumed run rewrite `excavator.glb` left
the URL byte-identical from launch to completion and the loader never re-ran. An
mtime changes if and only if the bytes did, which is the property the run id was
reached for.

Two things worth knowing if you touch the viewport code. The model is loaded
imperatively rather than with a suspending loader: suspending inside `Canvas`
pauses R3F's render loop, which blanks the whole scene — boxes and grid included —
until the file arrives. And `Canvas` measures with `resize={{ offsetSize: true,
debounce: 0 }}`, because the input strip can be resized under it; without it the
canvas latches onto a stale size and renders nothing until the window is resized.

## Sessions sidebar

Sessions are listed newest first, titled by when they were launched ("Sep 22
15:12") until renamed, with the agent underneath and a dot for the last turn's
outcome. Hovering one shows its **brief**, box and image counts, and number of
turns, plus three buttons:

- **Rename** (pencil) — type a name, Enter to keep, Escape to cancel; an empty name
  goes back to the timestamp.
- **Open workspace folder**.
- **Discard** moves the folder into `output/trash/<timestamp>-workspace-<id>/`
  rather than unlinking it, behind a confirmation. Nothing here deletes anything;
  empty the trash yourself when you are sure.

Opening a session loads its inputs back into the composer, its turns into the chat,
and its outputs into the viewport; the draft is kept aside and comes back when you
click **New session** again. A session with a turn in progress cannot be discarded,
and a second turn cannot start while one is going — both are refused by the
server, not just hidden in the UI.

## Recording a user study

**Settings → Study → Record interactions** records what the participant does in
the UI to `output/user_study/<start time>[_<participant>].jsonl`, one JSON event per
line, until it is switched off. Type a participant label first (e.g. `P07`); it goes
into the file name and the first event. A red dot on the gear shows while a
recording runs, and the panel shows the file, the start time and the event count —
or, if batches stop reaching the server, a warning (they are kept and retried).

What is recorded (`src/state/studyLog.ts`, `src/state/studyEvents.ts`):

- **Raw input**, captured at the window before any component sees it: every press
  (`press`, a click or a drag by whether it moved more than 5 px, with the button,
  the UI area, the control's label, distance and duration), every scroll burst
  (`wheel`, grouped while ticks are under 400 ms apart), every key press (`key`),
  pastes, file drops, focus on fields, and the tab or window losing focus. In a text
  field a printable key is only counted (`cat: "char"`), never named, so the log
  holds no keystroke-by-keystroke text; shortcuts and keys outside fields keep their
  names (`meta+z`, `g`, `Delete`).
- **What the app did with it**: each box action (select, add, remove, undo, redo,
  accept drafts), a gizmo drag as one `box_drag` and a stay in an inspector field
  (name, description, colour, position, dimensions, rotation — from focusing it to
  leaving it) as one `property_edit`, each with the net change per field; brief and
  image-note edits (their length), images added and removed, the camera where each
  orbit, pan or zoom came to rest (a click that left it in place is not a move),
  every confirmation dialog with its question and answer (`confirm`), and every
  change of tool, tab, display setting, launch config or notice shown. Fields with
  no name of their own are named by their label and legend (`input:Dimensions m X`).
- **Sessions and turns**: launches, messages (with their text, which is also in the
  run's `run.json`), queued messages, interrupts, every turn's status change with its
  start and finish times, and session, draft and template navigation.
- **Snapshots** of the whole composer — brief, boxes, image names and notes, open
  session, tool, tabs — when recording starts and stops and at every launch and
  message.

Every event has `seq` (counting from 0, so a gap means lost events), `ts` (epoch
ms) and `type`. A reload carries on with the same file (`page_load`), so a page
refresh mid-session does not end the recording. Batches go out every 2 s, and
whatever is left is sent as the page closes.

To summarise, from `studio/`:

```bash
python3 tools/summarize_study.py --events output/user_study/events.csv
```

It writes `output/user_study/summary.csv`, one row per recording: duration, active
time (input gaps of 30 s or less; `--idle` changes it), time a turn was running,
time away from the page, clicks and drags overall and per UI area, scroll gestures,
key counts by kind, box and session actions, launches and finished turns, plus
missing events. `--events` also writes every event as one flat table (common fields
as columns, the rest as JSON in `data`) for anything the summary does not cover.

## Scripts

- `npm run dev` — local Vite development server
- `npm test` — session inputs (payload ⇄ saved state, rotation round trip, change summary), draft boxes (bbox.json round trip, colour rule), history, global scaling, view framing, handle highlight, model-URL versioning, view transforms, scene lighting, study-recording classification, agent detection, run event (all four CLI dialects), opencode, codex, claude and dsh argv, and id-safety regression tests
- `npm run typecheck` — TypeScript validation
- `npm run build` — production build to `dist/`
- `npm run preview` — serve the production build locally
- `./run.sh [port]` — the dev server on 127.0.0.1 (8100 by default), strict about its port
- `uv sync` — the Python env `tools/build_package_assets.py` runs in
- `python3 tools/summarize_study.py` — summarise study recordings (see above)
