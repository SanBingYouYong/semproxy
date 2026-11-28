// How a codex run is spelled on the command line, kept apart from the runner so
// it can be pinned by a test without spawning anything.
import type { AgentSelection } from "../src/types";

/**
 * Flags shared by both modes.
 *
 * - `--ignore-user-config` keeps a run reproducible: no plugins, MCP servers, or
 *   `notify` hooks from the user's own `config.toml` load. Auth still comes from
 *   `CODEX_HOME`. The model and effort that file would have supplied are passed
 *   explicitly instead, so the selection recorded in the save is what runs.
 * - `-c notify=[]` belt-and-braces for the same thing: the configured notifier is
 *   a GUI app, and a headless run must never summon it.
 * - `--skip-git-repo-check` because a workspace is a plain directory.
 */
const COMMON = ["--json", "--skip-git-repo-check", "--ignore-user-config", "-c", "notify=[]"];

/**
 * What `--approve-for-me` amounts to, spelled as config. A run needs an approval
 * route or it cannot escalate a command out of the sandbox, which bpy requires
 * (see `AGENT_NOTES.codex`); plain `exec` leaves the policy at `never` and
 * refuses every escalation. `exec resume` does **not** accept the flag, so the
 * keys behind it are passed directly — verified to give a resumed session the
 * same escalation and the same unescalated write access.
 */
const APPROVAL = [
  "-c", 'approval_policy="on-request"',
  "-c", 'approvals_reviewer="auto_review"',
  "-c", 'sandbox_mode="workspace-write"',
];

/**
 * Inside the agent container, which is the sandbox: codex's own is switched off,
 * along with the approvals that exist only to escape it — so bpy runs without
 * escalating. Both `exec` and `exec resume` accept the flag, so a fresh run and a
 * resumed one match.
 */
const EXTERNAL_SANDBOX = ["--dangerously-bypass-approvals-and-sandbox"];

/**
 * `codex exec` for one run. Resuming is a different subcommand with a much
 * smaller flag set — no `--approve-for-me`, no `--sandbox`, and notably **no
 * `-C`**, so a resumed run takes the working directory from the process that
 * spawned it rather than from the session it resumes. The runner already spawns
 * with the workspace as its cwd (or the container's workdir), which is what
 * makes that safe.
 *
 * `externallySandboxed` is set for a run in the agent container.
 */
export function codexArgv(options: {
  agent: AgentSelection;
  workDir: string;
  prompt: string;
  threadId: string | null;
  externallySandboxed?: boolean;
}) {
  const { agent, workDir, prompt, threadId, externallySandboxed = false } = options;

  const argv = externallySandboxed
    ? threadId
      ? ["exec", "resume", threadId, ...COMMON, ...EXTERNAL_SANDBOX]
      : ["exec", ...COMMON, ...EXTERNAL_SANDBOX, "-C", workDir]
    : threadId
      ? ["exec", "resume", threadId, ...COMMON, ...APPROVAL]
      // `--approve-for-me` implies the workspace-write sandbox and refuses to be
      // combined with `--sandbox`, so the fresh path uses the flag and the resume
      // path uses the config keys.
      : ["exec", ...COMMON, "--approve-for-me", "-C", workDir];

  if (agent.model) argv.push("-m", agent.model);
  if (agent.variant) argv.push("-c", `model_reasoning_effort="${agent.variant}"`);
  argv.push(prompt);
  return argv;
}
