// How a DeepSeek Harness (dsh) run is spelled on the command line, kept apart
// from the runner so it can be pinned by a test without spawning anything, like
// the other CLIs' argv builders.
import type { AgentSelection } from "../src/types";

/**
 * The overlay the agent image adds to dsh's shipped headless profile
 * (container/dsh/proxy-agent.patch.yml): it reads the model and effort from
 * `dshEnv`, and changes nothing else.
 */
export const DSH_PATCH = "/etc/dsh/proxy-agent.patch.yml";

/**
 * `dsh --profile headless` for one run: one task, then exit, with 0 only for a
 * completed turn.
 *
 * - `--patch` must come before the app's own flags: the launcher hands
 *   everything from its first unknown token on to the headless app.
 * - `--json` is the event stream dshEvents.ts reads; without it stdout holds
 *   only the final answer.
 * - `--session-id` resumes, and keeps the same id, so the first run's id keeps
 *   working however many times a workspace is continued (as for claude). dsh
 *   refuses an id whose session recorded another working directory, which a
 *   container turn never trips: it is always /work.
 * - `--` ends the options, so a chat message that opens with a dash is still
 *   the task.
 *
 * dsh has no working-directory flag; it works in the cwd, which is the
 * container's workdir. Approvals and dsh's own sandbox are switched off by the
 * image (`DSH_PERMISSION_MODE=danger-full-access`), since the container is the
 * sandbox — there is no host runtime for dsh (runs.ts `checkRunnable`).
 */
export function dshArgv(options: { prompt: string; sessionId: string | null }) {
  const { prompt, sessionId } = options;
  const argv = ["--profile", "headless", "--patch", DSH_PATCH, "--json"];
  if (sessionId) argv.push("--session-id", sessionId);
  argv.push("--", prompt);
  return argv;
}

/**
 * The model and effort, which dsh takes from its profile rather than a flag, as
 * the variables the overlay reads. Neither is secret, so they are set on the
 * podman command line and recorded with it. Unset, dsh falls back to its own
 * defaults (deepseek-flash, effort high).
 */
export function dshEnv(agent: AgentSelection): Record<string, string> {
  return {
    ...(agent.model ? { DSH_MODEL: agent.model } : {}),
    ...(agent.variant ? { DSH_REASONING_EFFORT: agent.variant } : {}),
  };
}
