// The agent home a container run gets as its HOME: the workspace's
// `agent-home/`, holding the CLI's own session store (so a later turn resumes
// the same session) and, for the length of one turn, just enough credentials
// and configuration to reach the model. Nothing else of the user's own CLI
// homes — history, other sessions, plugins, hooks — is copied in.
//
// `prepareAgentHome` runs before a turn and `releaseAgentHome` after it: the
// first copies the credentials in and says which variables to pass through,
// the second hands a refreshed codex login back to the host and removes every
// credential file again, so a workspace at rest holds none.
//
// Secrets that only exist as variables come from `container/agent-secrets.env`
// (git-ignored; see container/README.md; `PROXY_AGENT_SECRETS` points elsewhere),
// then from this process's environment.
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { STUDIO_ROOT } from "./paths";

export const SECRETS_FILE = resolve(STUDIO_ROOT, "container/agent-secrets.env");
/** The provider config baked into the image as OPENCODE_CONFIG. */
export const OPENCODE_CONFIG_FILE = resolve(STUDIO_ROOT, "container/opencode/opencode.jsonc");
const secretsFile = () => process.env.PROXY_AGENT_SECRETS || SECRETS_FILE;

/** What the seeding wrote down for the release to compare against. */
const SEEDED_FILE = ".seeded.json";

/** Margin on top of a run's limit that a copied codex login must still be valid for. */
const CODEX_TOKEN_MARGIN_MINUTES = 30;

/** `KEY=VALUE` lines; `#` comments, blank lines and an `export ` prefix are allowed. */
export function parseEnvFile(text: string) {
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (/^(["']).*\1$/.test(value)) value = value.slice(1, -1);
    if (value) values[match[1]] = value;
  }
  return values;
}

async function readSecrets(): Promise<Record<string, string>> {
  const text = await readFile(secretsFile(), "utf8").catch(() => "");
  return parseEnvFile(text);
}

function pick(secrets: Record<string, string>, names: string[]) {
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = secrets[name] ?? process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/** One key as a turn would get it — the secrets file, then the environment — or null. */
export async function secretValue(name: string) {
  return pick(await readSecrets(), [name])[name] ?? null;
}

/** The one key a dsh turn gets: DeepSeek's own API, for the model and dsh's web search. */
export const DSH_KEY_NAME = "DEEPSEEK_API_KEY";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const codexHostHome = () => (process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : resolve(homedir(), ".codex"));

/** Where each CLI keeps its credentials inside the agent home. */
const HOME_FILES = {
  codexAuth: ".codex/auth.json",
};

/** The variables an opencode config names for its providers' keys (`"env": [...]`). */
export function opencodeKeyNames(configText: string) {
  const names = new Set<string>();
  for (const list of configText.matchAll(/"env"\s*:\s*\[([^\]]*)\]/g)) {
    for (const name of list[1].matchAll(/"([A-Za-z_][A-Za-z0-9_]*)"/g)) names.add(name[1]);
  }
  return [...names];
}

/** The `exp` of a JWT, in milliseconds, or null when it carries none. */
export function jwtExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8")) as { exp?: unknown };
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * Whether a copied ChatGPT login lasts the whole run without being refreshed.
 *
 * codex refreshes a ChatGPT login only once its access token is within five
 * minutes of expiring (`should_refresh_proactively`, codex-rs/login, unchanged 0.157–0.162), and
 * refreshing rotates the refresh token: the host's copy would then hold a dead
 * one and the user's own codex would be logged out. A login that outlives the
 * run's limit is therefore never refreshed in the container. One that does not
 * is refused here, before anything starts.
 */
export function checkCodexLogin(authText: string, timeoutMinutes: number, now = Date.now()) {
  let auth: { tokens?: { access_token?: string } | null };
  try {
    auth = JSON.parse(authText);
  } catch {
    return "~/.codex/auth.json is not valid JSON";
  }
  const token = auth.tokens?.access_token;
  if (!token) return "~/.codex/auth.json holds no ChatGPT login — run `codex login` on the host";
  const expiry = jwtExpiry(token);
  if (expiry === null) return null;
  const needed = now + (timeoutMinutes + CODEX_TOKEN_MARGIN_MINUTES) * 60_000;
  if (expiry > needed) return null;
  const when = new Date(expiry).toISOString().replace(/\.\d+Z$/, "Z");
  return `The host's codex login expires at ${when}, before this run's ${timeoutMinutes}-minute limit would end, so the \
container would refresh it and log the host out. Run \`codex login\` on the host (or lower the limit), then launch again.`;
}

export interface PreparedHome {
  /** Variables to pass into the container by name, with their values for the podman process. */
  env: Record<string, string>;
}

/**
 * Seed `home` for one container turn of `cliId`. Throws, before any container
 * starts, when the CLI has no usable credentials.
 */
export async function prepareAgentHome(cliId: string, home: string, options: { timeoutMinutes: number }): Promise<PreparedHome> {
  const secrets = await readSecrets();
  await mkdir(home, { recursive: true });
  const seeded: Record<string, string> = {};
  let env: Record<string, string> = {};

  if (cliId === "claude") {
    // A `claude setup-token` token never refreshes, so no copy of it can rotate
    // the host's own login — the reason a copied ~/.claude/.credentials.json is
    // not used.
    env = pick(secrets, ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]);
    if (!Object.keys(env).length) {
      throw new Error(`claude needs CLAUDE_CODE_OAUTH_TOKEN in ${secretsFile()} to run in a container — run \`claude setup-token\` on the host and put the token there`);
    }
    await mkdir(resolve(home, ".claude"), { recursive: true });
  } else if (cliId === "codex") {
    env = pick(secrets, ["CODEX_API_KEY"]);
    // No model catalogue is copied: the image's codex is pinned apart from the
    // host's and fetches the list made for its own version, which discovery
    // then reads back from here (agentDiscovery.ts `codexCatalogue`).
    await mkdir(resolve(home, ".codex"), { recursive: true });
    if (!env.CODEX_API_KEY) {
      const authText = await readFile(resolve(codexHostHome(), "auth.json"), "utf8").catch(() => null);
      if (authText === null) throw new Error("codex credentials not found at ~/.codex/auth.json — run `codex login` on the host");
      const problem = checkCodexLogin(authText, options.timeoutMinutes);
      if (problem) throw new Error(problem);
      await writeSecretFile(resolve(home, HOME_FILES.codexAuth), authText);
      seeded.codexAuth = sha256(authText);
    }
  } else if (cliId === "opencode") {
    // The providers are baked into the image (container/opencode/opencode.jsonc),
    // so nothing of the host's opencode is copied: only the keys they name.
    const names = opencodeKeyNames(await readFile(OPENCODE_CONFIG_FILE, "utf8").catch(() => ""));
    env = pick(secrets, names);
    if (!Object.keys(env).length) {
      throw new Error(`opencode has no provider key to pass: set ${names.join(" or ") || "the key its config names"} in ${secretsFile()} or the environment`);
    }
  } else if (cliId === "dsh") {
    // An API key does not rotate, and dsh's headless profile reads it from the
    // environment only, ignoring any saved sign-in. Its session store
    // (`.dsh/`) stays in the home, so a later turn resumes it.
    env = pick(secrets, [DSH_KEY_NAME]);
    if (!env[DSH_KEY_NAME]) {
      throw new Error(`dsh needs ${DSH_KEY_NAME} in ${secretsFile()} or the environment to run`);
    }
  }

  await writeFile(resolve(home, SEEDED_FILE), `${JSON.stringify(seeded)}\n`, "utf8");
  return { env };
}

async function writeSecretFile(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
}

/**
 * After a container turn: hand a codex login the container refreshed back to
 * the host — only when the host's copy is still the one that was seeded, so a
 * refresh the host made meanwhile is never overwritten — then remove every
 * credential file from the home. Safe to call more than once.
 */
export async function releaseAgentHome(cliId: string, home: string): Promise<{ synced: boolean; note?: string }> {
  const seeded = await readFile(resolve(home, SEEDED_FILE), "utf8")
    .then((text) => JSON.parse(text) as Record<string, string>)
    .catch(() => ({} as Record<string, string>));
  let result: { synced: boolean; note?: string } = { synced: false };

  if (cliId === "codex" && seeded.codexAuth) {
    const inside = await readFile(resolve(home, HOME_FILES.codexAuth), "utf8").catch(() => null);
    if (inside !== null && sha256(inside) !== seeded.codexAuth) {
      const hostPath = resolve(codexHostHome(), "auth.json");
      const host = await readFile(hostPath, "utf8").catch(() => null);
      if (host !== null && sha256(host) === seeded.codexAuth) {
        const temp = `${hostPath}.proxy-agent-${process.pid}`;
        await writeSecretFile(temp, inside);
        await rename(temp, hostPath);
        result = { synced: true, note: "the container refreshed the codex login; it was written back to ~/.codex/auth.json" };
      } else {
        result = { synced: false, note: "the container refreshed the codex login, but ~/.codex/auth.json changed meanwhile, so it was left alone" };
      }
    }
  }

  for (const file of [HOME_FILES.codexAuth, SEEDED_FILE]) {
    await rm(resolve(home, file), { force: true });
  }
  return result;
}
