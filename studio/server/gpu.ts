// GPU access for the agent container, without nvidia-container-toolkit.
//
// What the toolkit (or a CDI spec on podman ≥ 4.1) does is no more than this:
// expose the /dev/nvidia* device nodes and bind-mount the host driver's
// user-space libraries — which must match the running kernel module exactly, so
// they cannot be baked into the image. Rootless podman 3.4 can do both itself,
// so the runner does it directly: every x86_64 driver library `ldconfig -p`
// lists is mounted read-only at its soname under /usr/lib/nvidia-host (on
// LD_LIBRARY_PATH), with the EGL vendor file that makes glvnd pick the NVIDIA
// driver over mesa, OptiX's nvoptix.bin, and nvidia-smi.
//
// That gives bpy Cycles on CUDA and OptiX, and EEVEE on the GPU through EGL.
import { execFile } from "node:child_process";
import { readdir, realpath, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { AGENT_GPUS } from "../ui.config";

const execFileAsync = promisify(execFile);

export const GPU_LIBRARY_DIR = "/usr/lib/nvidia-host";

/** Driver files mounted at the same path inside, when the host has them. */
const DRIVER_FILES = [
  "/usr/share/glvnd/egl_vendor.d/10_nvidia.json",
  "/usr/share/nvidia/nvoptix.bin",
  "/usr/bin/nvidia-smi",
];

/**
 * Which GPUs a turn gets: `all`, `off`, or a comma list of indexes (`0,1`),
 * which name /dev/nvidia<N> — the device minor, the same as nvidia-smi's index
 * on an ordinary single-driver machine.
 */
export function parseGpuSelection(value: string | undefined): "all" | "off" | string[] {
  const text = (value ?? "all").trim().toLowerCase();
  if (text === "all" || text === "") return "all";
  if (text === "off" || text === "none" || text === "0-gpus") return "off";
  const indexes = text.split(",").map((part) => part.trim()).filter(Boolean);
  if (!indexes.every((index) => /^\d+$/.test(index))) throw new Error(`PROXY_AGENT_GPUS must be all, off or a list like 0,1 — not ${value}`);
  return indexes;
}

/** The x86_64 driver libraries in `ldconfig -p` output: soname → host path. Bare `.so` dev links are skipped. */
export function driverLibraries(ldconfigOutput: string) {
  const libraries = new Map<string, string>();
  for (const line of ldconfigOutput.split("\n")) {
    const match = /^\s*(\S+)\s+\(([^)]*)\)\s+=>\s+(\S+)\s*$/.exec(line);
    if (!match) continue;
    const [, name, flags, path] = match;
    if (!flags.includes("x86-64") || name.endsWith(".so")) continue;
    // The driver's own libraries only — not a CUDA toolkit's (libcudart, …) that
    // happens to be on the host.
    if (!/^lib(cuda\.so|cudadebugger\.so|nvidia-|nvoptix|EGL_nvidia|GLX_nvidia|GLESv[12]_(CM_)?nvidia)/.test(name)) continue;
    if (!libraries.has(name)) libraries.set(name, path);
  }
  return libraries;
}

/** Device nodes for a selection: the per-GPU nodes chosen plus the shared control nodes. */
export function gpuDevices(nodes: string[], selection: "all" | string[]) {
  const perGpu = nodes.filter((node) => /^nvidia\d+$/.test(node));
  const chosen = selection === "all" ? perGpu : perGpu.filter((node) => selection.includes(node.slice("nvidia".length)));
  const shared = nodes.filter((node) => /^nvidia(ctl|-uvm|-uvm-tools|-modeset)$/.test(node));
  return { gpus: chosen.map((node) => node.slice("nvidia".length)).sort(), devices: [...chosen, ...shared].map((node) => `/dev/${node}`) };
}

export interface GpuAccess {
  /** podman flags: devices, read-only mounts, LD_LIBRARY_PATH. Empty when no GPU is given. */
  args: string[];
  /** GPU indexes the turn can see. */
  gpus: string[];
}

const NONE: GpuAccess = { args: [], gpus: [] };

/** GPU flags for one container turn on this host, or none when it has no NVIDIA GPU or they are switched off. */
export async function gpuAccess(selectionText = process.env.PROXY_AGENT_GPUS || AGENT_GPUS): Promise<GpuAccess> {
  const selection = parseGpuSelection(selectionText);
  if (selection === "off") return NONE;
  const nodes = (await readdir("/dev").catch(() => [] as string[])).filter((node) => node.startsWith("nvidia"));
  const { gpus, devices } = gpuDevices(nodes, selection);
  if (!gpus.length || !nodes.includes("nvidiactl")) return NONE;

  const { stdout } = await execFileAsync("ldconfig", ["-p"]).catch(() => execFileAsync("/sbin/ldconfig", ["-p"]));
  const libraries = driverLibraries(stdout);
  if (!libraries.has("libcuda.so.1")) return NONE;

  const args = devices.flatMap((device) => ["--device", device]);
  for (const [name, path] of libraries) {
    const real = await realpath(path).catch(() => null);
    if (real) args.push("-v", `${real}:${GPU_LIBRARY_DIR}/${name}:ro`);
  }
  for (const file of DRIVER_FILES) {
    if (await stat(file).catch(() => null)) args.push("-v", `${file}:${file}:ro`);
  }
  args.push("-e", `LD_LIBRARY_PATH=${GPU_LIBRARY_DIR}`);
  return { args, gpus };
}
