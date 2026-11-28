# Agent container

Every turn of a studio session runs in this image by default. The image and the
way a turn is run are described below. The agent sees three things:

```text
image          python 3.13 + /opt/venv (bpy 5.2, numpy, Pillow, trimesh, scipy), uv,
               git, ripgrep, jq, and the four CLIs (claude, codex, opencode 1.x
               with its providers in /etc/opencode/opencode.jsonc, and dsh —
               DeepSeek's own harness — on Node 24)
/work          the workspace (rw), with /work/inputs mounted again read-only
/home/agent    the workspace's agent-home/ (rw): the CLI's session store, and
               for the length of one turn, its credentials
GPUs           both 3090s, with the host driver's libraries mounted read-only
```

Nothing else of the host is mounted: no repository, no datasets, no
ground truth, no `~/.claude` / `~/.codex` / opencode history, plugins or hooks. So
isolation is enforced rather than asked for, and the agent can be given full
access inside the container.

## Setup

```bash
container/build.sh                                  # builds localhost/proxy-studio-agent:latest (+ :<date>)
cp container/agent-secrets.env.example container/agent-secrets.env && chmod 600 container/agent-secrets.env
claude setup-token                                  # paste the token into agent-secrets.env
```

Each CLI is pinned on its own, apart from the host's copy, which is free to
update (codex's background daemon does so by itself). The image carries the
versions as `proxy-agent.<cli>-version` labels, and for container sessions the
UI lists only what those versions can run:

- **claude** — the host's catalogue (`~/.claude/cache/model-catalog`; a container
  turn caches none), minus the models whose `min_claude_code_version` is newer
  than the image's claude.
- **codex** — the catalogue the image's codex last fetched into a workspace's
  `agent-home/.codex/models_cache.json` (codex stamps it with its version); the
  host's stands in until a container turn has run.
- **opencode** — the host has 2.x, which dropped every flag and the config format
  the runner uses, so the image pins 1.18.34 and the UI runs
  `opencode models --verbose` in the image.
- **dsh** — has no host copy at all and runs only here. It learns its models from
  DeepSeek's `/models` listing at the start of every run, so the UI asks the same
  listing with the same key (see [DeepSeek Harness](#deepseek-harness-dsh)).

opencode's providers live in
`container/opencode/opencode.jsonc` (keys come from `"env"`; `"model"` is the
default the UI preselects) — edit it and rebuild to add one. Two are on ELM with
`ELM_API_KEY`: `elm` (Chat Completions: Qwen 3.5 397B) and `elm-responses`
(Responses API: GPT-6 Luna and Astra).
ELM refuses a request over 10 MiB, and opencode re-sends every image read so far
on each request, so the image also carries an opencode plugin,
`opencode/plugins/elm-image-cap.ts`. It re-encodes the oldest images as JPEG when
a request would pass 9 MiB.
The third, `deepseek`, is DeepSeek's own API with `DEEPSEEK_API_KEY`: the entry
only names the key, and its models (V4.1 Flash, V4 Pro) come from opencode's
models.dev catalogue. Every provider here is listed whether or not its key is
set; a turn on one without its key fails at the provider. Everything in
the image is pinned — the base image, `requirements.txt` (compiled from
`requirements.in` with `uv pip compile`), and each CLI by version and checksum —
and every run records the image id it ran (`run.json` → `runtime.imageId`).

## Credentials

Each turn's home is seeded just before it starts and cleaned as soon as it ends
(`server/agentHome.ts`), so a workspace at rest holds no credentials.
Variables are passed with `podman run -e NAME` and never appear in a recorded argv.

| CLI | What the container gets | Why |
|---|---|---|
| claude | `CLAUDE_CODE_OAUTH_TOKEN` from `agent-secrets.env` (`claude setup-token`) | The token never refreshes, so no copy can rotate the host's own login out. |
| codex | a copy of `~/.codex/auth.json`, or `CODEX_API_KEY` if set | codex (0.157 through 0.162) refreshes a ChatGPT login only within 5 minutes of the access token's expiry (10 days after issue). A turn is refused unless the token outlives its limit plus 30 minutes, so a container never refreshes it. If one does anyway (after a 401), the new login is written back to the host, unless the host's file changed meanwhile. |
| opencode | the provider keys `container/opencode/opencode.jsonc` names in `"env"` (e.g. `ELM_API_KEY`), from `agent-secrets.env` or the environment; nothing of the host's opencode | API keys do not rotate. |
| dsh | `DEEPSEEK_API_KEY`, from `agent-secrets.env` or the environment | An API key does not rotate, and dsh's headless profile reads keys from the environment only. |

## Running

New sessions run in the container (`AGENT_RUNTIME` in `ui.config.ts`;
`PROXY_AGENT_RUNTIME=host` to launch on the host instead). A session keeps the
runtime it started with. The chat's info panel shows the image and, while a turn
runs, copies a `podman exec -it <name> bash` command that opens a shell beside the
agent.

A turn is `podman run --rm --init --userns=keep-id …` (`server/containerArgv.ts`):
files the agent writes belong to you and the exit code is the CLI's. Stopping a
turn runs `podman stop`, which sends SIGTERM through catatonit and SIGKILL after
10 s.

The CLI writes its event stream to fd 3 and its stderr to fd 4, which the runner
opens on `events.jsonl` and `stderr.log` and hands in with `--preserve-fds`.
Do not let podman forward a container's stdout here: podman 3.4 drops data on
that path without an error (three 3 MB lines arrived as 483 KB, exit 0), and a
claude tool result carrying a render is one such line.

## DeepSeek Harness (dsh)

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) is DeepSeek's
own agent harness (npm `@deepseek-ai/dsh`, MIT), so a DeepSeek model can be run
under its own harness rather than through opencode's `deepseek` provider. It is a
developer preview that warns of breaking changes, so the image pins it with its
whole dependency tree (`dsh/package.json` + `dsh/package-lock.json`, `npm ci`) on
a pinned Node, and the runner's flags and event reader are pinned against that
version by tests (`tests/dshArgv.test.mjs`, `dshEvents.test.mjs`). To move
to a newer dsh, change the version in `dsh/package.json` and `DSH_VERSION` in the
Containerfile, run `npm install --package-lock-only` in `dsh/` (and re-pin
`allowScripts`), rebuild, and run one real turn before trusting the tests.

A turn is dsh's shipped one-shot mode, unchanged but for the model:

```text
dsh --profile headless --patch /etc/dsh/proxy-agent.patch.yml --json [--session-id <id>] -- <prompt>
```

- **Model and effort**: dsh takes neither as a flag. The overlay
  (`dsh/proxy-agent.patch.yml`) reads `DSH_MODEL` and `DSH_REASONING_EFFORT`, which
  the runner sets with `podman run -e NAME=value`, so they are in the recorded
  argv (`server/dshArgv.ts`). Efforts are `off | low | high | max` on every
  model; dsh's own defaults are `deepseek-flash` at `high`. As of 2026-11-02 the
  listing has DeepSeek-V4.1-Flash (`deepseek-flash`, reads images) and
  DeepSeek-V4-Pro (`deepseek-v4-pro`, text only — its `read_image` tool is then
  unavailable, so it cannot look at its renders or the references).
- **No approvals, no sandbox of its own**: `DSH_PERMISSION_MODE=danger-full-access`
  in the image, dsh's own switch, for the reason codex runs with its sandbox off.
  Hence there is no host runtime for dsh: the studio refuses it.
- **Telemetry off**: `DSH_TELEMETRY_DISABLED=1`. dsh still sends its
  anonymous-id attribution headers on model requests, as its API client always does.
- **Sessions** live in the agent home (`.dsh/sessions/`); a later turn resumes
  with `--session-id`, which keeps the same id. dsh refuses a session recorded in
  another working directory, which a container turn never trips (always `/work`).
- **Events**: `--json` writes `session`, `status` (turn/step start and end, with
  per-step usage), `thinking`, `text`, `tool_call`, `tool_result`, `final` and
  `error` lines, without timestamps (read as codex's are) and with strings capped
  at 8 KiB. Usage follows the Messages API: input excludes cache reads. dsh
  reports no cost, so `eval_arms.py` shows no price for it.
- Its bash tool waits 60 s by default (the model may ask for more), then moves the
  command to a background job and tells the model, as claude's does. dsh's
  web search and fetch tools are on, as in its shipped profile; they use the
  same key.

## GPU

podman 3.4 predates CDI, and nvidia-container-toolkit needs root, so the runner
does what the toolkit would (`server/gpu.ts`): it passes the
`/dev/nvidia*` nodes and mounts every x86_64 driver library `ldconfig -p`
lists, read-only, at its soname under `/usr/lib/nvidia-host` (on
`LD_LIBRARY_PATH`), plus glvnd's `10_nvidia.json`, OptiX's `nvoptix.bin` and
`nvidia-smi`. The driver has to be the host's, because it must match the
kernel module, so it is mounted per run rather than baked into the image, and
a driver upgrade needs no rebuild.

Inside, `nvidia-smi` sees both GPUs, Cycles finds them as CUDA and OptiX
devices, and EEVEE renders through NVIDIA's EGL instead of mesa. A 960×720
Cycles frame took 3.9 s on CUDA. Cycles still has to be told to use the GPU
(`cycles.device = "GPU"` plus the device preferences), and the prompts do not
mention it. EEVEE, Blender's default engine, uses the GPU on its own.

`AGENT_GPUS` in `ui.config.ts` (or `PROXY_AGENT_GPUS`) is `all`, `off`,
or indexes like `0` / `0,1`. Each run records the GPUs it got (`runtime.gpus`),
and the chat's info panel shows them. 

## Worth knowing

- **Network is open**, since the agent has to reach its model provider. The
  container holds no data beyond the workspace, but an agent could still download
  things.
- **codex runs with its own sandbox off** (`--dangerously-bypass-approvals-and-sandbox`)
  because the container is the sandbox. Its prompt therefore drops the host's
  bpy escalation note, as opencode's drops its repository note
  (`CONTAINER_NOTES` in `ui.config.ts`).
