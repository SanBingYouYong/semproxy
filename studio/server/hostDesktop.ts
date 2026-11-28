// Whether this server can open a folder where the person using the UI will see
// it. "Open folder" runs the server's file manager (open / explorer / xdg-open),
// which only helps when the browser and the server share a desktop. Reached
// through an SSH tunnel, the server is a remote machine: with no display there
// is nothing to open on, and with one it would be someone else's screen.
import { access, constants } from "node:fs/promises";
import { delimiter, join } from "node:path";

export interface HostDesktop {
  canOpenFolders: boolean;
  /** Why not, for the disabled buttons' tooltips; null when they work. */
  reason: string | null;
}

/**
 * The rule, from the server's own environment:
 *
 * - `PROXY_UI_OPEN_FOLDERS=1|0` decides outright, for setups the rule misreads.
 * - Linux and the other unixes need a display (`DISPLAY` or `WAYLAND_DISPLAY`)
 *   and `xdg-open`. A display forwarded over SSH (`ssh -X`) counts: the file
 *   manager then draws on the user's own screen.
 * - macOS and Windows always have a desktop, but a server started over SSH
 *   (`SSH_CONNECTION`) would open the folder on that machine's screen, not the
 *   user's.
 */
export function detectDesktop(
  env: Record<string, string | undefined>,
  platform: string,
  hasXdgOpen: boolean,
): HostDesktop {
  const override = env.PROXY_UI_OPEN_FOLDERS;
  if (override === "1" || override === "0") {
    return override === "1"
      ? { canOpenFolders: true, reason: null }
      : { canOpenFolders: false, reason: "Opening folders is switched off (PROXY_UI_OPEN_FOLDERS=0)" };
  }
  const overSsh = Boolean(env.SSH_CONNECTION || env.SSH_CLIENT);
  if (platform === "darwin" || platform === "win32") {
    return overSsh
      ? { canOpenFolders: false, reason: "The UI server was started over SSH, so a folder would open on its screen, not yours" }
      : { canOpenFolders: true, reason: null };
  }
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) {
    return {
      canOpenFolders: false,
      reason: overSsh
        ? "The UI server runs on a remote machine reached over SSH, with no desktop to open folders on"
        : "The UI server has no desktop (no DISPLAY) to open folders on",
    };
  }
  return hasXdgOpen
    ? { canOpenFolders: true, reason: null }
    : { canOpenFolders: false, reason: "The UI server has no xdg-open to open folders with" };
}

async function onPath(command: string) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    if (await access(join(dir, command), constants.X_OK).then(() => true, () => false)) return true;
  }
  return false;
}

/** This server's answer; the environment is fixed for the process, so it is read once. */
let cached: Promise<HostDesktop> | null = null;
export function hostDesktop() {
  cached ??= (async () => detectDesktop(
    process.env,
    process.platform,
    process.platform === "darwin" || process.platform === "win32" ? false : await onPath("xdg-open"),
  ))();
  return cached;
}
