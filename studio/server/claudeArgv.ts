// How a Claude Code run is spelled on the command line, kept apart from the
// runner so it can be pinned by a test without spawning anything.
import type { AgentSelection } from "../src/types";

/**
 * Flags shared by a fresh run and a resumed one. Unlike codex, there is no
 * second subcommand with a smaller flag set — `--resume` is just another flag,
 * so both modes take exactly the same options.
 *
 * - `-p` is what makes the run non-interactive at all; without it `claude`
 *   opens a session and waits for a human.
 * - `--output-format stream-json` is the only machine-readable streaming form,
 *   and it requires `--verbose` — a plain `--print` emits the final answer and
 *   nothing the chat could show while the run is going.
 * - `--safe-mode` is the analogue of codex's `--ignore-user-config`: no
 *   CLAUDE.md discovery, hooks, MCP servers, plugins, custom agents or output
 *   styles from the user's own configuration load, so what runs is the brief
 *   and nothing else. Auth, model selection and the built-in tools are
 *   untouched, which is the whole point of preferring it to `--bare`.
 * - `--permission-mode bypassPermissions` is what `--auto` is for opencode: an
 *   unattended run has nobody to answer a permission prompt, and anything that
 *   would ask is otherwise refused. Note what this does *not* do — it is not a
 *   sandbox, so nothing but the preamble's instruction keeps the agent inside
 *   its workspace. That is the opposite of codex, which is confined by seatbelt
 *   and has to be told how to escape it.
 */
const COMMON = [
  "-p",
  "--output-format", "stream-json",
  "--verbose",
  "--safe-mode",
  "--permission-mode", "bypassPermissions",
];

/**
 * `claude -p` for one run. There is no flag for the working directory — no `-C`,
 * no `--dir` — so a run works wherever it was spawned, and the session store is
 * keyed by that directory too. The runner already spawns with the workspace as
 * its cwd, which is what makes both the run and a later resume land in the right
 * place.
 *
 * Resuming keeps the *same* session id rather than minting a new one (that is
 * what `--fork-session` would do), so the id recorded by the first run keeps
 * working however many times a workspace is continued.
 */
export function claudeArgv(options: {
  agent: AgentSelection;
  prompt: string;
  sessionId: string | null;
}) {
  const { agent, prompt, sessionId } = options;

  const argv = sessionId ? ["--resume", sessionId, ...COMMON] : [...COMMON];

  if (agent.model) argv.push("--model", agent.model);
  // Claude's reasoning efforts reuse the same `variants` field as opencode's
  // presets and codex's `model_reasoning_effort`; only the flag differs.
  if (agent.variant) argv.push("--effort", agent.variant);
  argv.push(prompt);
  return argv;
}
