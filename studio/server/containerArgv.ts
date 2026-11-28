// How a containerised run is spelled on the podman command line, kept apart from
// the runner so it can be pinned by a test without spawning anything, like the
// per-CLI argv builders it wraps.
//
// A container run sees three things: the image (container/Containerfile), its
// workspace at /work, and its own home at /home/agent. Nothing else of the host
// is mounted — not the repository, not the datasets, not the user's CLI homes —
// so the agent can be given full access inside it.

/** Where the workspace is mounted; the per-CLI argv builders get this as workDir. */
export const CONTAINER_WORKDIR = "/work";
/** Where the workspace's `agent-home/` is mounted, and the container's HOME. */
export const CONTAINER_HOME = "/home/agent";

/**
 * The descriptors a container turn writes its streams to: the caller opens the
 * run's `events.jsonl` as fd 3 and `stderr.log` as fd 4 in the `podman run`
 * process, and they reach the CLI unchanged.
 *
 * podman 3.4 forwards an attached container's stdout through conmon and drops
 * data on the way — three 3 MB lines arrived as 483 KB, with exit 0 — and one
 * stream-json line of a tool result carrying a render is that large. Writing to
 * descriptors passed in with `--preserve-fds` leaves conmon out of the data path
 * entirely, and the container never learns where the files are.
 */
export const EVENTS_FD = 3;
export const STDERR_FD = 4;

/**
 * One container per turn, named after the session and the turn so `podman ps`
 * and `podman exec` can find it while it runs. Ids are timestamps, which podman
 * accepts as they are.
 */
export function containerName(workspaceId: string, runId: string) {
  return `proxy-agent-${workspaceId}-${runId}`;
}

/**
 * `podman run` for one turn.
 *
 * - `--rm`: the container holds nothing worth keeping — the workspace and the
 *   home are bind mounts, and stdout/stderr go straight to the run's files.
 * - `--init` puts catatonit at PID 1, so the SIGTERM a stop forwards reaches the
 *   CLI and the tools it spawned are reaped.
 * - `--userns=keep-id` runs as the host user, so every file the agent writes in
 *   the workspace is the user's own, not a subuid's.
 * - `inputs/` is mounted a second time read-only over the writable workspace:
 *   the agent reads its inputs but cannot change what the next turn — or the
 *   evaluation — reads back.
 * - `-e NAME` without a value passes the variable through from the podman
 *   process's own environment, so credentials never appear in the argv that
 *   run.json records. `setEnv` is for settings that are not secret and belong
 *   in that record (dsh's model and effort, dshArgv.ts `dshEnv`): `-e NAME=value`.
 * - stdin stays closed (no `-i`), which is what `opencode run` needs to start.
 * - the CLI's stdout and stderr are the descriptors passed in (EVENTS_FD,
 *   STDERR_FD); `podman run`'s own two carry only podman's messages.
 * - `gpuArgs` add the NVIDIA devices and the host driver's libraries, read-only
 *   (gpu.ts); the driver is the host's because it must match the kernel module.
 */
export function containerArgv(options: {
  image: string;
  name: string;
  /** Host paths of the workspace and of its agent home. */
  workDir: string;
  homeDir: string;
  /** Variables to pass through by name. */
  envNames: string[];
  /** Variables to set, value and all, on the recorded command line; never secrets. */
  setEnv?: Record<string, string>;
  labels: Record<string, string>;
  /** Device and driver flags from gpu.ts; none for a CPU-only turn. */
  gpuArgs?: string[];
  binary: string;
  argv: string[];
}) {
  const { image, name, workDir, homeDir, envNames, setEnv = {}, labels, gpuArgs = [], binary, argv } = options;
  return [
    "run", "--rm", "--init",
    "--preserve-fds", "2",
    "--name", name,
    "--userns=keep-id",
    "--hostname", "agent",
    "--workdir", CONTAINER_WORKDIR,
    "-v", `${workDir}:${CONTAINER_WORKDIR}`,
    "-v", `${workDir}/inputs:${CONTAINER_WORKDIR}/inputs:ro`,
    "-v", `${homeDir}:${CONTAINER_HOME}`,
    "-e", `HOME=${CONTAINER_HOME}`,
    ...envNames.flatMap((envName) => ["-e", envName]),
    ...Object.entries(setEnv).flatMap(([envName, value]) => ["-e", `${envName}=${value}`]),
    ...Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]),
    ...gpuArgs,
    image,
    "sh", "-c", `exec "$@" >&${EVENTS_FD} 2>&${STDERR_FD}`, "sh",
    binary,
    ...argv,
  ];
}
