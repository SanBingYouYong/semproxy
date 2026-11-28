// The pure parts of interaction recording (studyLog.ts): how presses, keys,
// targets and box edits are classified before they are written down.

/** A press that moves further than this is a drag, not a click. */
export const CLICK_SLOP_PX = 5;

/** Which part of the UI an element belongs to, by the first selector it sits inside. */
export const UI_AREAS: [selector: string, area: string][] = [
  [".settings-menu", "settings"],
  [".load-menu", "load_menu"],
  [".mirror-menu", "mirror_menu"],
  [".lightbox", "render_preview"],
  [".sidebar", "sidebar"],
  [".viewport-toolbar", "toolbar"],
  [".canvas-wrap", "viewport"],
  [".input-strip", "inputs"],
  [".tabs", "right_tabs"],
  [".properties", "properties"],
  [".chat", "chat"],
];

/** A participant label as it can appear in a file name: letters, digits and dashes. */
export function participantSlug(text: string) {
  return text.trim().replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/** `<timestamp>` or `<timestamp>_<participant>`, the recording's file name without `.jsonl`. */
export function recordingName(participant: string, now = new Date()) {
  const slug = participantSlug(participant);
  return `${now.toISOString().replace(/[:.]/g, "-")}${slug ? `_${slug}` : ""}`;
}

export function pressKind(distancePx: number) {
  return distancePx > CLICK_SLOP_PX ? "drag" : "click";
}

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const MODIFIERS = new Set(["Shift", "Meta", "Control", "Alt", "AltGraph", "CapsLock", "Fn", "OS"]);
const NAVIGATION = new Set(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"]);

/**
 * What one key press was, without what was typed: in a text field a printable
 * key is only a `char`, so a recording never holds the text keystroke by
 * keystroke. Shortcuts and keys outside text fields keep their name. A bare
 * modifier is not a press of its own (null).
 */
export function classifyKey(event: KeyLike, inTextField: boolean): { cat: string; key?: string } | null {
  if (MODIFIERS.has(event.key)) return null;
  const name = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (event.metaKey || event.ctrlKey || (event.altKey && !inTextField)) {
    const combo = [event.metaKey && "meta", event.ctrlKey && "ctrl", event.altKey && "alt", event.shiftKey && "shift", name];
    return { cat: "shortcut", key: combo.filter(Boolean).join("+") };
  }
  if (!inTextField) return { cat: "command", key: name };
  if (event.key.length === 1) return { cat: "char" };
  if (event.key === "Backspace" || event.key === "Delete") return { cat: "delete", key: event.key };
  if (NAVIGATION.has(event.key)) return { cat: "nav", key: event.key };
  return { cat: "other", key: event.key };
}

export interface TargetFacts {
  tag: string;
  role: string | null;
  ariaLabel: string | null;
  /** For a form field: the text of the label around it, after its fieldset's legend. */
  fieldLabel: string | null;
  title: string | null;
  placeholder: string | null;
  text: string;
}

/**
 * A short, stable name for what was pressed: its accessible label, else the
 * label it sits in, its title or placeholder, else its visible text. Never a
 * field's value.
 */
export function targetLabel(facts: TargetFacts) {
  const name = (facts.ariaLabel || facts.fieldLabel || facts.title || facts.placeholder || facts.text).replace(/\s+/g, " ").trim();
  const kind = facts.role ?? facts.tag;
  return name ? `${kind}:${name.slice(0, 60)}` : kind;
}

interface BoxLike {
  id: string;
  label: string;
}

export interface BoxChange {
  id: string;
  label: string;
  /** `added` and `removed` carry the whole box; `changed` only the fields that moved. */
  change: "added" | "removed" | "changed";
  from?: Record<string, unknown>;
  to?: Record<string, unknown>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const fields = (box: object) => ({ ...box }) as Record<string, unknown>;

/** The net difference between two box lists, by id. */
export function boxChanges<T extends BoxLike>(before: T[], after: T[]): BoxChange[] {
  const previous = new Map(before.map((box) => [box.id, box]));
  const changes: BoxChange[] = [];
  for (const box of after) {
    const old = previous.get(box.id);
    previous.delete(box.id);
    if (!old) {
      changes.push({ id: box.id, label: box.label, change: "added", to: fields(box) });
      continue;
    }
    const [a, b] = [fields(old), fields(box)];
    const from: Record<string, unknown> = {};
    const to: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!same(a[key], b[key])) { from[key] = a[key]; to[key] = b[key]; }
    }
    if (Object.keys(to).length) changes.push({ id: box.id, label: box.label, change: "changed", from, to });
  }
  for (const box of previous.values()) changes.push({ id: box.id, label: box.label, change: "removed", from: fields(box) });
  return changes;
}
