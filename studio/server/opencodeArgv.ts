// How an opencode run is spelled on the command line, kept apart from the runner
// so it can be pinned by a test without spawning anything, like codexArgv and
// claudeArgv.
import type { AgentSelection } from "../src/types";

/**
 * `opencode run` for one run. `--auto` is required headless: without it every
 * tool call waits for an approval nobody can give. A null model leaves the CLI's
 * own default. Resuming continues the directory's last session.
 */
export function opencodeArgv(options: {
  agent: AgentSelection;
  workDir: string;
  prompt: string;
  resume: boolean;
}) {
  const { agent, workDir, prompt, resume } = options;
  const argv = ["run", "--format", "json", "--dir", workDir, "--auto"];
  if (agent.model) argv.push("-m", agent.model);
  if (agent.variant) argv.push("--variant", agent.variant);
  if (resume) argv.push("--continue");
  argv.push(prompt);
  return argv;
}
