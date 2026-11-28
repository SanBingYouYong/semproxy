// Model discovery for the configured coding-agent CLIs. Everything here runs in
// the Vite dev/preview server process, never in the browser.
import { execFile } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { AGENT_CLIS, findAgentCli, type AgentCliOption } from "../ui.config";
import { DSH_KEY_NAME, OPENCODE_CONFIG_FILE, secretValue } from "./agentHome";
import { agentImage, defaultRuntime, runInImage } from "./agentRuntime";
import { STUDIO_ROOT, WORKSPACE_ROOT } from "./paths";
import type { AgentCliStatus, AgentModel, AgentSelection } from "../src/types";

const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 20_000;
const CACHE_TTL_MS = 30_000;

let cache: { at: number; statuses: AgentCliStatus[] } | null = null;

/**
 * `opencode models --verbose` prints a `provider/model` line followed by that
 * model's pretty-printed JSON, whose closing brace is the only one in column 0.
 */
export function parseOpencodeModels(stdout: string): AgentModel[] {
  const lines = stdout.split("\n");
  const models: AgentModel[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const header = lines[index].trim();
    if (!header.includes("/") || lines[index + 1] !== "{") continue;

    const start = index + 1;
    let end = start;
    while (end < lines.length && lines[end] !== "}") end += 1;
    if (end >= lines.length) break;
    index = end;

    let record: Record<string, unknown>;
    try {
      record = JSON.parse(lines.slice(start, end + 1).join("\n")) as Record<string, unknown>;
    } catch {
      continue; // A model we cannot read is simply not offered.
    }

    const capabilities = (record.capabilities ?? {}) as Record<string, unknown>;
    const limit = (record.limit ?? {}) as Record<string, unknown>;
    const variants = record.variants && typeof record.variants === "object"
      ? Object.keys(record.variants as Record<string, unknown>)
      : [];

    models.push({
      id: header,
      name: typeof record.name === "string" && record.name ? record.name : header,
      provider: typeof record.providerID === "string" ? record.providerID : header.split("/")[0],
      variants,
      contextTokens: typeof limit.context === "number" ? limit.context : null,
      outputTokens: typeof limit.output === "number" ? limit.output : null,
      reasoning: capabilities.reasoning === true,
      toolcall: capabilities.toolcall === true,
      attachment: capabilities.attachment === true,
    });
  }

  return models;
}

interface CliDefault {
  model: string | null;
  variant: string | null;
}

/**
 * opencode stores the model it last resolved in its state directory, which is the
 * model `opencode run` picks when no `-m` is passed.
 */
export function readOpencodeDefault(stateJson: string, models: AgentModel[]): CliDefault {
  const fallback: CliDefault = { model: models[0]?.id ?? null, variant: null };
  let state: Record<string, unknown>;
  try {
    state = JSON.parse(stateJson) as Record<string, unknown>;
  } catch {
    return fallback;
  }

  const recent = Array.isArray(state.recent) ? state.recent : [];
  const first = recent[0] as { providerID?: unknown; modelID?: unknown } | undefined;
  if (typeof first?.providerID !== "string" || typeof first?.modelID !== "string") return fallback;

  const id = `${first.providerID}/${first.modelID}`;
  const model = models.find((candidate) => candidate.id === id);
  if (!model) return fallback;

  const variants = (state.variant ?? {}) as Record<string, unknown>;
  const variant = variants[id];
  return {
    model: id,
    variant: typeof variant === "string" && model.variants.includes(variant) ? variant : null,
  };
}

/**
 * codex has no model-listing command, but it keeps the catalogue it fetched in
 * `$CODEX_HOME/models_cache.json`. Reasoning efforts map onto the same `variants`
 * field opencode's reasoning presets use, so the selector needs no new concepts.
 * Entries it does not mean to show (`visibility` other than `list`) are skipped,
 * which is what keeps internal entries like the auto-review model out.
 */
export function parseCodexModels(cacheJson: string): AgentModel[] {
  let cache: Record<string, unknown>;
  try {
    cache = JSON.parse(cacheJson) as Record<string, unknown>;
  } catch {
    return [];
  }
  const entries = Array.isArray(cache.models) ? cache.models : [];
  const models: AgentModel[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const record = entry as Record<string, unknown>;
    const id = typeof record.slug === "string" ? record.slug : "";
    if (!id) continue;
    if (typeof record.visibility === "string" && record.visibility !== "list") continue;

    const levels = Array.isArray(record.supported_reasoning_levels)
      ? record.supported_reasoning_levels
      : [];
    const variants = levels
      .map((level) => (level && typeof level === "object"
        ? (level as Record<string, unknown>).effort
        : level))
      .filter((effort): effort is string => typeof effort === "string" && effort.length > 0);

    models.push({
      id,
      name: typeof record.display_name === "string" && record.display_name
        ? record.display_name
        : id,
      provider: "codex",
      variants,
      // The cache carries no context or output limits, and every codex model
      // reasons and calls tools.
      contextTokens: null,
      outputTokens: null,
      reasoning: variants.length > 0,
      toolcall: true,
      attachment: true,
    });
  }

  return models;
}

/**
 * The model `codex exec` would pick, from `$CODEX_HOME/config.toml`. Only the two
 * top-level keys that decide it are read — a whole TOML parser would be a
 * dependency for two strings, and anything it could not understand falls back to
 * the model's own default effort.
 */
export function readCodexDefault(configToml: string, models: AgentModel[]): CliDefault {
  const scalar = (key: string) => {
    // Top-level only: a key indented or under a `[table]` header is a different
    // setting, and codex's own `model` lives at the root of the file.
    const pattern = new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`, "m");
    const body = configToml.split(/^\s*\[/m)[0];
    return pattern.exec(body)?.[1] ?? null;
  };

  const id = scalar("model");
  const model = models.find((candidate) => candidate.id === id) ?? models[0] ?? null;
  if (!model) return { model: null, variant: null };

  const effort = scalar("model_reasoning_effort");
  return {
    model: model.id,
    variant: effort && model.variants.includes(effort) ? effort : null,
  };
}

/** codex keeps everything in `CODEX_HOME`, defaulting to `~/.codex` — not XDG. */
export function codexHome() {
  return process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : resolve(homedir(), ".codex");
}

/** The image's build file, whose `ARG <CLI>_VERSION` lines are the CLIs it pins. */
const CONTAINERFILE = resolve(STUDIO_ROOT, "container/Containerfile");

/** The version `ARG <CLI>_VERSION` pins `cliId` to, from the Containerfile's text. */
export function pinnedVersion(containerfile: string, cliId: string) {
  const pattern = new RegExp(`^ARG ${cliId.toUpperCase()}_VERSION=(\\S+)$`, "m");
  return pattern.exec(containerfile)?.[1] ?? null;
}

/**
 * The version of `cliId` in the agent image: its `proxy-agent.<cli>-version`
 * label, or — for an image built before the labels existed, or none built yet —
 * the pin it is built from.
 */
async function imageCliVersion(cliId: string) {
  return (await imageLabelVersion(cliId))
    // Not built yet: the pin it will be built from.
    ?? readFile(CONTAINERFILE, "utf8").then((text) => pinnedVersion(text, cliId)).catch(() => null);
}

/** The `proxy-agent.<cli>-version` label of the agent image, or null without one. */
async function imageLabelVersion(cliId: string) {
  try {
    const { stdout } = await execFileAsync("podman", [
      "image", "inspect", "--format", `{{index .Config.Labels "proxy-agent.${cliId}-version"}}`, agentImage(),
    ], { timeout: PROBE_TIMEOUT_MS });
    const label = stdout.trim();
    if (/^\d+\.\d+\.\d+/.test(label)) return label;
  } catch {
    // No image, or no such label.
  }
  return null;
}

/** Dotted versions compared part by part as numbers: negative when `a` is older. */
export function compareVersions(a: string, b: string) {
  const left = a.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const right = b.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * Of the catalogues codex cached in agent homes, the newest one a codex of
 * `version` fetched itself. codex stamps each cache with its own version
 * (`client_version`) and the server tailors the list to it, so a cache written
 * by another version — the host's, say — is not this codex's list.
 */
export function pickCodexCatalogue(candidates: { source: string; text: string }[], version: string) {
  let best: { source: string; text: string; fetchedAt: string } | null = null;
  for (const candidate of candidates) {
    let cache: Record<string, unknown>;
    try {
      cache = JSON.parse(candidate.text) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (cache.client_version !== version) continue;
    // RFC 3339 in UTC throughout, so the strings order as the times do.
    const fetchedAt = typeof cache.fetched_at === "string" ? cache.fetched_at : "";
    if (!best || fetchedAt > best.fetchedAt) best = { ...candidate, fetchedAt };
  }
  return best;
}

/** Every catalogue a container turn's codex has cached, one per workspace. */
async function workspaceCodexCatalogues() {
  const ids = await readdir(WORKSPACE_ROOT).catch(() => [] as string[]);
  const found = await Promise.all(ids.map(async (id) => {
    const path = resolve(WORKSPACE_ROOT, id, "agent-home/.codex/models_cache.json");
    const text = await readFile(path, "utf8").catch(() => null);
    return text === null ? null : { source: path, text };
  }));
  return found.filter((entry): entry is { source: string; text: string } => entry !== null);
}

/**
 * Which catalogue lists codex's models. A host session reads the host's. A
 * container session reads the one the image's own codex last fetched, since the
 * image pins its codex apart from the host's; until a container turn has
 * fetched one, the host's stands in, with a note saying so.
 */
async function codexCatalogue(host: string) {
  const hostCache = resolve(host, "models_cache.json");
  const hostText = () => readFile(hostCache, "utf8").catch(() => null);
  if (defaultRuntime() !== "container") return { text: await hostText(), note: `from ${hostCache}` };

  const version = await imageCliVersion("codex");
  const own = version ? pickCodexCatalogue(await workspaceCodexCatalogues(), version) : null;
  if (own) return { text: own.text, note: `the image's codex ${version} fetched, from ${own.source}` };
  return {
    text: await hostText(),
    note: `from ${hostCache} — the image's codex ${version ?? "(unknown version)"} has not fetched its own yet, \
so this is the host's list until a container turn has run`,
  };
}

async function discoverCodex(base: Omit<AgentCliStatus, "installed" | "note">): Promise<AgentCliStatus> {
  const home = codexHome();
  const catalogue = await codexCatalogue(home);
  const models = catalogue.text === null ? [] : parseCodexModels(catalogue.text);

  if (!models.length) {
    return {
      ...base,
      installed: true,
      note: "No readable models_cache.json — codex launches with its own configured model",
    };
  }

  const fallback = await readFile(resolve(home, "config.toml"), "utf8")
    .then((toml) => readCodexDefault(toml, models))
    .catch(() => ({ model: models[0].id, variant: null }));

  return {
    ...base,
    installed: true,
    models,
    defaultModel: fallback.model,
    defaultVariant: fallback.variant,
    note: `${models.length} models ${catalogue.note}`,
  };
}

/**
 * Claude Code has no model-listing command either, but every surface it serves
 * caches the catalogue it was given under `$CLAUDE_CONFIG_DIR/cache/model-catalog`.
 * `thinking.effort_options` maps straight onto the existing `variants` field, so
 * effort reuses opencode's variant selector with no new UI concepts — the only
 * difference from codex is the flag the runner spells it with.
 */
export function parseClaudeModels(catalogJson: string, cliVersion: string | null = null): AgentModel[] {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(catalogJson) as Record<string, unknown>;
  } catch {
    return [];
  }

  const catalog = (record.catalog ?? {}) as Record<string, unknown>;
  const config = (catalog.config ?? {}) as Record<string, unknown>;
  const entries = Array.isArray(config.models) ? config.models : [];
  const models: AgentModel[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const model = entry as Record<string, unknown>;
    const id = typeof model.id === "string" ? model.id : "";
    if (!id) continue;
    // A model the catalogue says needs a newer Claude Code than `cliVersion` is
    // one that claude cannot run.
    const minimum = model.min_claude_code_version;
    if (cliVersion && typeof minimum === "string" && compareVersions(cliVersion, minimum) < 0) continue;

    const thinking = (model.thinking ?? {}) as Record<string, unknown>;
    // A model with `thinking.type === "none"` — Haiku, today — offers no efforts
    // at all, and an empty `variants` is exactly how the selector says so.
    const options = Array.isArray(thinking.effort_options) ? thinking.effort_options : [];
    const variants = options
      .map((option) => (option && typeof option === "object"
        ? (option as Record<string, unknown>).id
        : option))
      .filter((effort): effort is string => typeof effort === "string" && effort.length > 0);

    const capabilities = (model.capabilities ?? {}) as Record<string, unknown>;
    models.push({
      id,
      name: typeof model.name === "string" && model.name ? model.name : id,
      provider: "anthropic",
      variants,
      // The catalogue carries no context or output limits, and every model it
      // lists calls tools.
      contextTokens: null,
      outputTokens: null,
      reasoning: variants.length > 0,
      toolcall: true,
      attachment: capabilities.mm_images === true || capabilities.mm_pdf === true,
    });
  }

  return models;
}

/**
 * The model `claude -p` would pick, from the same catalogue file. Its `state` is
 * what the surface last resolved — the model chosen and the effort remembered
 * for it — so it is the CLI's own default rather than a guess at one.
 */
export function readClaudeDefault(catalogJson: string, models: AgentModel[]): CliDefault {
  const fallback: CliDefault = { model: models[0]?.id ?? null, variant: null };
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(catalogJson) as Record<string, unknown>;
  } catch {
    return fallback;
  }

  const state = (((record.catalog ?? {}) as Record<string, unknown>).state ?? {}) as Record<string, unknown>;
  const model = models.find((candidate) => candidate.id === state.model);
  if (!model) return fallback;

  // Effort is remembered per model, so the top-level `thinking` only stands in
  // when the chosen model has no entry of its own.
  const perModel = Array.isArray(state.thinking_by_model) ? state.thinking_by_model : [];
  const entry = perModel.find((candidate) => (candidate as Record<string, unknown>)?.id === model.id);
  const thinking = ((entry as Record<string, unknown> | undefined)?.thinking ?? state.thinking ?? {}) as
    Record<string, unknown>;
  const effort = typeof thinking.effort === "string" ? thinking.effort : null;

  return {
    model: model.id,
    variant: effort && model.variants.includes(effort) ? effort : null,
  };
}

/** Claude Code keeps everything in `CLAUDE_CONFIG_DIR`, defaulting to `~/.claude`. */
export function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR
    ? resolve(process.env.CLAUDE_CONFIG_DIR)
    : resolve(homedir(), ".claude");
}

/**
 * Which cached catalogue to read. There is one file per auth identity *and* per
 * surface, and the surface is the suffix: `-cc` is the CLI, `-ccd` the desktop
 * app. They usually agree on the models but not on `state`, which records what
 * that surface was last set to, so the CLI's own file wins when there is one.
 * Among equals the newest wins, and a half-written `.tmp.` file is not a
 * candidate at all.
 */
export function pickCatalogFile(entries: Array<{ name: string; mtimeMs: number }>) {
  const candidates = entries.filter((entry) => entry.name.endsWith(".json"));
  const ranked = [...candidates].sort((a, b) => {
    const surface = Number(b.name.endsWith("-cc.json")) - Number(a.name.endsWith("-cc.json"));
    return surface || b.mtimeMs - a.mtimeMs;
  });
  return ranked[0]?.name ?? null;
}

async function readClaudeCatalog(home: string) {
  const dir = resolve(home, "cache/model-catalog");
  const names = await readdir(dir).catch(() => [] as string[]);
  const entries: Array<{ name: string; mtimeMs: number }> = [];
  for (const name of names) {
    const info = await stat(resolve(dir, name)).catch(() => null);
    if (info?.isFile()) entries.push({ name, mtimeMs: info.mtimeMs });
  }

  const chosen = pickCatalogFile(entries);
  if (!chosen) return { dir, path: null as string | null, source: "" };
  const path = resolve(dir, chosen);
  return { dir, path, source: await readFile(path, "utf8").catch(() => "") };
}

/**
 * The catalogue is fetched per account, and only by the host's claude — a
 * container turn's `claude -p` caches none — so both runtimes read the host's.
 * A container session then drops the models newer than the image's claude,
 * which is pinned apart from the host's.
 */
async function discoverClaude(base: Omit<AgentCliStatus, "installed" | "note">): Promise<AgentCliStatus> {
  const { dir, path, source } = await readClaudeCatalog(claudeHome());
  const version = defaultRuntime() === "container" ? await imageCliVersion("claude") : null;
  const models = parseClaudeModels(source, version);
  const dropped = version ? parseClaudeModels(source).length - models.length : 0;

  if (!models.length) {
    return {
      ...base,
      installed: true,
      note: `No readable catalogue in ${dir} — claude launches with its own configured model`,
    };
  }

  const fallback = readClaudeDefault(source, models);
  return {
    ...base,
    installed: true,
    models,
    defaultModel: fallback.model,
    defaultVariant: fallback.variant,
    note: `${models.length} models from ${path}${version ? ` that the image's claude ${version} can run` : ""}\
${dropped ? ` (${dropped} more need a newer one)` : ""}`,
  };
}

/**
 * dsh's efforts, for every model: `off` turns thinking off, the rest are the
 * Messages API's `output_config.effort` (dsh-llm-deepseek `REASONING_EFFORTS`;
 * dsh offers all four whatever the listing says). dsh's default is `high`.
 */
export const DSH_EFFORTS = ["off", "low", "high", "max"];
/** The model dsh's shipped profile starts at (dsh-base `agent-default-model`). */
const DSH_DEFAULT_MODEL = "deepseek-flash";
/** The listing dsh itself follows to learn the official models. */
const DEEPSEEK_MODELS_URL = "https://api.deepseek.com/models";

/**
 * DeepSeek's `/models` listing, which dsh reads at the start of every run to
 * know what it can call: each row's `input_modalities` says whether it can see
 * images (dsh's `read_image` tool needs that).
 */
export function parseDshModels(listingJson: string): AgentModel[] {
  let listing: Record<string, unknown>;
  try {
    listing = JSON.parse(listingJson) as Record<string, unknown>;
  } catch {
    return [];
  }
  const rows = Array.isArray(listing.data) ? listing.data : [];
  const models: AgentModel[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const record = row as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id : "";
    if (!id) continue;
    const inputs = Array.isArray(record.input_modalities) ? record.input_modalities : ["text"];
    models.push({
      id,
      name: typeof record.name === "string" && record.name ? record.name : id,
      provider: "deepseek",
      variants: DSH_EFFORTS,
      contextTokens: typeof record.context_window === "number" ? record.context_window : null,
      outputTokens: typeof record.max_output_tokens === "number" ? record.max_output_tokens : null,
      reasoning: true,
      toolcall: true,
      attachment: inputs.includes("image"),
    });
  }
  return models;
}

/**
 * dsh lists no models of its own: it asks DeepSeek's `/models` on every run, so
 * the UI asks the same listing with the same key. dsh exists only in the agent
 * image, so an image without it (built before it was added) offers nothing.
 */
async function discoverDsh(base: Omit<AgentCliStatus, "installed" | "note">): Promise<AgentCliStatus> {
  if (defaultRuntime() !== "container") {
    return { ...base, installed: false, note: "dsh runs only in the agent container (PROXY_AGENT_RUNTIME is host)" };
  }
  const version = await imageLabelVersion("dsh");
  if (!version) {
    return { ...base, installed: false, note: `${agentImage()} has no dsh — rebuild it with container/build.sh` };
  }
  const key = await secretValue(DSH_KEY_NAME);
  if (!key) {
    return { ...base, installed: true, note: `Set ${DSH_KEY_NAME} in container/agent-secrets.env to list and run DeepSeek's models` };
  }
  try {
    const response = await fetch(DEEPSEEK_MODELS_URL, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`${DEEPSEEK_MODELS_URL} answered ${response.status}`);
    const models = parseDshModels(await response.text());
    if (!models.length) return { ...base, installed: true, note: `${DEEPSEEK_MODELS_URL} listed no models` };
    return {
      ...base,
      installed: true,
      models,
      defaultModel: models.some((model) => model.id === DSH_DEFAULT_MODEL) ? DSH_DEFAULT_MODEL : models[0].id,
      defaultVariant: "high",
      note: `${models.length} models from ${DEEPSEEK_MODELS_URL}, run by the image's dsh ${version}`,
    };
  } catch (error) {
    return {
      ...base,
      installed: true,
      note: `Could not list models: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

function opencodeStatePath() {
  const xdgState = process.env.XDG_STATE_HOME;
  const base = xdgState ? resolve(xdgState) : resolve(homedir(), ".local/state");
  return resolve(base, "opencode/model.json");
}

async function isInstalled(binary: string) {
  try {
    await execFileAsync(binary, ["--version"], { timeout: PROBE_TIMEOUT_MS });
    return true;
  } catch {
    return false;
  }
}

async function discoverCli(cli: AgentCliOption): Promise<AgentCliStatus> {
  const base = {
    id: cli.id,
    label: cli.label,
    binary: cli.binary,
    models: [] as AgentModel[],
    defaultModel: null as string | null,
    defaultVariant: null as string | null,
  };

  // The CLIs in the agent image are pinned apart from the host's, so a container
  // session lists what the image can run and needs none of them on the host:
  // opencode is asked in the image, codex's catalogue is read from the agent
  // homes (`codexCatalogue`) and claude's is filtered by version.
  const fromImage = cli.discovery !== null && defaultRuntime() === "container";
  if (!fromImage && !(await isInstalled(cli.binary))) {
    return { ...base, installed: false, note: `${cli.binary} was not found on this machine` };
  }
  if (cli.discovery === null) {
    return {
      ...base,
      installed: true,
      note: `Launches with the last config ${cli.label} was set to`,
    };
  }
  if (cli.discovery === "codex-models") return discoverCodex(base);
  if (cli.discovery === "claude-models") return discoverClaude(base);
  if (cli.discovery === "dsh-models") return discoverDsh(base);

  try {
    const stdout = fromImage
      // A container start and, on a cold home, a catalogue fetch: allow longer.
      ? await runInImage(cli.id, [cli.binary, "models", "--verbose"], { timeoutMs: 3 * PROBE_TIMEOUT_MS })
      : (await execFileAsync(cli.binary, ["models", "--verbose"], {
        timeout: PROBE_TIMEOUT_MS,
        maxBuffer: 32 * 1024 * 1024,
      })).stdout;
    const models = parseOpencodeModels(stdout);
    if (!models.length) {
      return { ...base, installed: true, note: `${cli.binary} models returned no models` };
    }

    let fallback: CliDefault = { model: models[0].id, variant: null };
    try {
      if (fromImage) {
        // The host's last choice says nothing about the image's providers; the
        // baked config's own `model` does.
        const configured = /"model"\s*:\s*"([^"]+)"/.exec(await readFile(OPENCODE_CONFIG_FILE, "utf8"))?.[1];
        if (configured && models.some((model) => model.id === configured)) fallback = { model: configured, variant: null };
      } else {
        fallback = readOpencodeDefault(await readFile(opencodeStatePath(), "utf8"), models);
      }
    } catch { /* No state file yet: the first listed model stands in. */ }

    return {
      ...base,
      installed: true,
      models,
      defaultModel: fallback.model,
      defaultVariant: fallback.variant,
      note: `${models.length} models from ${cli.binary} models${fromImage ? ` in ${agentImage()}` : ""}`,
    };
  } catch (error) {
    return {
      ...base,
      installed: true,
      note: `Could not list models: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  }
}

export async function discoverAgentClis(refresh = false): Promise<AgentCliStatus[]> {
  if (!refresh && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.statuses;
  const statuses = await Promise.all(AGENT_CLIS.map(discoverCli));
  cache = { at: Date.now(), statuses };
  return statuses;
}

/**
 * Selections are only ever built from what was detected, so a save that names
 * anything else is rejected rather than passed on to a launcher later.
 */
export function checkAgentSelection(
  selection: AgentSelection,
  statuses: AgentCliStatus[],
): string | null {
  const cli = findAgentCli(selection.cliId);
  if (!cli) return `Unknown agent CLI: ${String(selection.cliId)}`;
  if (selection.binary !== cli.binary) return `Agent binary does not match ${cli.label}`;

  const status = statuses.find((candidate) => candidate.id === cli.id);
  if (selection.model === null) {
    return selection.variant === null
      ? null
      : `${cli.label} cannot take a variant without a model`;
  }
  if (!status?.models.length) {
    return `${cli.label} reports no models right now, so it can only be saved with its own default`;
  }

  const model = status.models.find((candidate) => candidate.id === selection.model);
  if (!model) return `${cli.label} does not currently offer ${selection.model}`;
  if (selection.variant !== null && !model.variants.includes(selection.variant)) {
    return `${model.id} does not offer the ${selection.variant} variant`;
  }
  return null;
}
