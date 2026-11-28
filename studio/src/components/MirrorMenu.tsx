import { Check, ChevronDown, FlipHorizontal2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { MirrorAxis } from "../state/mirrorBox";

export interface MirrorMenuProps {
  open: boolean;
  /** The axis being previewed; null until one is probed. */
  axis: MirrorAxis | null;
  copy: boolean;
  /** The box whose centre the plane goes through; null for the world origin. */
  pivotLabel: string | null;
  /** The pivot is the box being mirrored: a flip in place. */
  pivotIsSelf: boolean;
  disabled: boolean;
  title: string;
  onToggle: () => void;
  onProbe: (axis: MirrorAxis) => void;
  onApply: (axis: MirrorAxis) => void;
  onCopy: () => void;
}

const AXES = [
  { key: "X", plane: "YZ" },
  { key: "Y", plane: "XZ" },
  { key: "Z", plane: "XY" },
] as const;

/** Matches `.mirror-menu`'s width, to keep the list on screen. */
const MENU_WIDTH = 236;

/**
 * The toolbar's Mirror tool. Closed it is one button; open (the button or M) it
 * lists the axes under it: hovering one previews it as its key does, clicking
 * applies it as Enter does. The toolbar scrolls sideways, which would clip a
 * dropdown inside it, so the list is portalled out and pinned under the button.
 */
export function MirrorMenu({ open, axis, copy, pivotLabel, pivotIsSelf, disabled, title, onToggle, onProbe, onApply, onCopy }: MirrorMenuProps) {
  const button = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = button.current?.getBoundingClientRect();
      if (rect) setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8)), top: rect.bottom + 6 });
    };
    // Opened with M, the button may be scrolled out of a narrow toolbar.
    button.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    place();
    window.addEventListener("resize", place);
    // Capture, so the toolbar's own sideways scroll moves the list with it.
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className={`icon-button mirror-button ${open ? "is-active" : ""}`}
        aria-expanded={open} aria-haspopup="menu" disabled={disabled} title={title} onClick={onToggle}>
        <FlipHorizontal2 size={16} />
        <span>Mirror</span>
        <kbd aria-hidden="true">M</kbd>
        <ChevronDown size={13} className={open ? "is-flipped" : ""} />
      </button>
      {open && anchor ? createPortal(
        <div className="mirror-menu" role="menu" aria-label="Mirror axis" style={{ left: anchor.left, top: anchor.top }}>
          {AXES.map(({ key, plane }, index) => (
            <button key={key} type="button" role="menuitem"
              className={`mirror-axis axis-${key.toLowerCase()} ${axis === index ? "is-probed" : ""}`}
              onMouseEnter={() => onProbe(index as MirrorAxis)}
              onFocus={() => onProbe(index as MirrorAxis)}
              onClick={() => onApply(index as MirrorAxis)}>
              <span className="mirror-axis-key">{key}</span>
              <span>across the {plane} plane</span>
              <kbd>{key}</kbd>
            </button>
          ))}
          <div className="mirror-menu-sep" />
          <button type="button" className={`toggle ${copy ? "is-on" : ""}`} aria-pressed={copy}
            title={copy ? "Mirror adds a reflected copy and keeps this box" : "Mirror moves this box to its reflection"}
            onClick={onCopy}>
            <span className="toggle-box">{copy ? <Check size={11} strokeWidth={3} /> : null}</span>
            As copy <kbd>C</kbd>
          </button>
          <p className="mirror-menu-note">
            Through <strong>{pivotIsSelf ? "its own centre (flip in place)" : pivotLabel ? `${pivotLabel}'s centre` : "the world origin"}</strong>.
            {" "}Click a box to mirror about its centre, the selected one to flip in place
            {pivotLabel ? ", empty space for the origin" : ""}.
          </p>
          <p className="mirror-menu-note is-keys">X/Y/Z preview · Enter apply · Esc cancel</p>
        </div>,
        document.body,
      ) : null}
    </>
  );
}
