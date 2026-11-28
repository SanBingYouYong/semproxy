// Where a turn's agent process runs: in the agent container (the default) or
// directly on the host. The runner (runs.ts) builds a container turn's command
// here.
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AGENT_IMAGE, AGENT_RUNTIME, type AgentRuntime } from "../ui.config";
import { prepareAgentHome, releaseAgentHome } from "./agentHome";
import { CONTAINER_HOME, CONTAINER_WORKDIR, containerArgv } from "./containerArgv";
import { gpuAccess } from "./gpu";
import type { ContainerRuntime } from "../src/types";

/** What a run record says about where it ran; host runs and older records have none. */
export type { ContainerRuntime };

const execFileAsync = promisify(execFile);

export function defaultRuntime(): AgentRuntime {
  const override = process.env.PROXY_AGENT_RUNTIME;
  return override === "host" || override === "container" ? override : AGENT_RUNTIME;
}

export function agentImage() {
  return process.env.PROXY_AGENT_IMAGE || AGENT_IMAGE;
}

/** The working directory the CLI is told about: the mount point, or the host path. */
export function agentWorkDir(runtime: AgentRuntime, hostWorkDir: string) {
  return runtime === "container" ? CONTAINER_WORKDIR : hostWorkDir;
}

/** The full id of the image a tag points at now, or a pointer to the build script. */
/**
 * The image's id. `podman image inspect` computes the layers' sizes, mounting
 * them to do so, and two inspections at once can trip over each other's mounts
 * ("size/digest of layer … could not be calculated"): one in ~15 rounds of
 * three parallel calls, and a batch's first trials launch together. So a failure
 * is retried; only one that persists means the image is missing.
 */
export async function resolveImageId(image: string, attempts = 4) {
  let reason = "";
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const { stdout } = await execFileAsync("podman", ["image", "inspect", "--format", "{{.Id}}", image]);
      return stdout.trim();
    } catch (error) {
      reason = String((error as { stderr?: string }).stderr || error).trim().split("\n").at(-1) ?? "";
      if (attempt < attempts) await new Promise((done) => setTimeout(done, 500 * attempt + Math.random() * 500));
    }
  }
  throw new Error(`The agent image ${image} could not be inspected (${reason}) — if it is not built, run container/build.sh`);
}

/**
 * The podman command for one container turn, with the agent home seeded for
 * it. `env` holds the credentials podman passes through by name; the caller
 * puts them in the podman process's environment, never on its command line.
 * The run is pinned to the image id resolved here, so a rebuild mid-session
 * changes the next turn, never one already recorded.
 */
export async function containerCommand(options: {
  cliId: string;
  binary: string;
  argv: string[];
  /** Settings that are not secret, set on the command line (containerArgv `setEnv`). */
  setEnv?: Record<string, string>;
  hostWorkDir: string;
  homeDir: string;
  name: string;
  labels: Record<string, string>;
  timeoutMinutes: number;
}) {
  const image = agentImage();
  const imageId = await resolveImageId(image);
  const gpu = await gpuAccess();
  const { env } = await prepareAgentHome(options.cliId, options.homeDir, { timeoutMinutes: options.timeoutMinutes });
  const args = containerArgv({
    image: imageId,
    name: options.name,
    workDir: options.hostWorkDir,
    homeDir: options.homeDir,
    envNames: Object.keys(env),
    setEnv: options.setEnv,
    labels: options.labels,
    gpuArgs: gpu.args,
    binary: options.binary,
    argv: options.argv,
  });
  const runtime: ContainerRuntime = { kind: "container", image, imageId, container: options.name, gpus: gpu.gpus };
  return { command: "podman", args, env, runtime };
}

/**
 * Run one short command in the agent image — opencode's model listing, which
 * has to come from the opencode that will run, not the host's. The home is a
 * throwaway, seeded and released like a turn's, and no workspace is mounted.
 */
export async function runInImage(cliId: string, argv: string[], options: { timeoutMs: number }) {
  const imageId = await resolveImageId(agentImage());
  const home = await mkdtemp(join(tmpdir(), "proxy-agent-probe-"));
  try {
    const { env } = await prepareAgentHome(cliId, home, { timeoutMinutes: 1 });
    const { stdout } = await execFileAsync("podman", [
      "run", "--rm", "--userns=keep-id",
      "-v", `${home}:${CONTAINER_HOME}`, "-e", `HOME=${CONTAINER_HOME}`,
      ...Object.keys(env).flatMap((name) => ["-e", name]),
      imageId, ...argv,
    ], { env: { ...process.env, ...env }, timeout: options.timeoutMs, maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } finally {
    await releaseAgentHome(cliId, home).catch(() => {});
    await rm(home, { recursive: true, force: true });
  }
}

/**
 * Stop a container turn: SIGTERM to the CLI through catatonit, SIGKILL after
 * the grace period. Killing the `podman run` client alone is not enough — the
 * container would carry on under conmon. A container already gone is fine.
 */
export async function stopContainer(name: string, graceSeconds = 10) {
  await execFileAsync("podman", ["stop", "-t", String(graceSeconds), name]).catch(() => {});
}
