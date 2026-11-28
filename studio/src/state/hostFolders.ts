// The "Open folder" buttons run the server's file manager, which only helps when
// the user shares the server's desktop (server/hostDesktop.ts). When they do not
// — the UI reached over an SSH tunnel — the buttons are disabled with the reason.
import type { HostInfo } from "../types";

/** Null while folders open normally (or before the server has said); otherwise why not. */
export function foldersUnavailable(host: HostInfo | null) {
  return host && !host.canOpenFolders ? host.reason ?? "This server cannot open folders" : null;
}

/**
 * Props for an "Open folder" button. An unavailable one is marked
 * `aria-disabled` rather than `disabled` and its clicks are dropped: a natively
 * disabled button gets no hover events in some browsers, and the tooltip giving
 * the reason is the point.
 */
export function folderButton(unavailable: string | null, label: string, onClick: () => void, className = "") {
  return unavailable
    ? {
      title: `${label} — unavailable: ${unavailable}`,
      "aria-disabled": true as const,
      className: `${className} is-unavailable`.trim(),
      onClick: (event: { preventDefault: () => void }) => event.preventDefault(),
    }
    : { title: label, className: className || undefined, onClick };
}
