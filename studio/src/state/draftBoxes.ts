// A drafting session's `outputs/bbox.json` — the boxes its agent proposes — read
// into the composer as draft boxes, and the composer's drafts written back to it.
// The format is the one the drafting prompt teaches and
// `tools/render_bboxes.py` validates; the colour rule matches that script's, so
// a box is the same colour in the agent's renders and in the viewport. Pure and
// dependency-free, like sessionInputs: the tests load it without a bundler.
import type { SemanticBox, Vec3 } from "../types";

export const DRAFT_FILE = "bbox.json";

function rounded(value: number) {
  return Number(value.toFixed(6));
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3
    && value.every((item) => typeof item === "number" && Number.isFinite(item));
}

const HEX = /^#[0-9a-f]{6}$/i;

/** The composer's draft boxes as `bbox.json` text, colours included so they hold. */
export function draftFileText(drafts: SemanticBox[]) {
  return `${JSON.stringify({
    boxes: drafts.map((box) => ({
      label: box.label.trim(),
      ...(box.description.trim() ? { description: box.description.trim() } : {}),
      center: box.center.map(rounded),
      dimensions: box.dimensions.map(rounded),
      rotation_deg: box.rotationDeg.map(rounded),
      color: box.color,
    })),
  }, null, 2)}\n`;
}

export interface ParsedDrafts {
  /** Null when the file could not be read at all; the caller keeps what it has. */
  boxes: SemanticBox[] | null;
  /** What was wrong, as short phrases; malformed boxes are skipped. */
  problems: string[];
}

/**
 * Read `bbox.json` as draft boxes. A box keeps the id of the previous draft with
 * the same label, so selection and the change summary follow it across the
 * agent's rewrites. A box without a colour takes
 * `palette[(fixedCount + index) % palette.length]`, as the render script does.
 */
export function parseDraftFile(
  text: string,
  fixedCount: number,
  palette: string[],
  previous: SemanticBox[],
  makeId: () => string,
): ParsedDrafts {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return { boxes: null, problems: [`bbox.json is not valid JSON (${error instanceof Error ? error.message : "parse error"})`] };
  }
  const records = Array.isArray(data) ? data : (data as { boxes?: unknown } | null)?.boxes;
  if (!Array.isArray(records)) return { boxes: null, problems: ['bbox.json has no "boxes" array'] };

  const unclaimed = [...previous];
  const boxes: SemanticBox[] = [];
  const problems: string[] = [];
  records.forEach((record: unknown, index) => {
    const entry = (record ?? {}) as Record<string, unknown>;
    const label = typeof entry.label === "string" ? entry.label.trim() : "";
    const rotation = entry.rotation_deg ?? [0, 0, 0];
    if (!label || !isVec3(entry.center) || !isVec3(entry.dimensions) || !isVec3(rotation)
      || entry.dimensions.some((value) => value <= 0)) {
      problems.push(`box ${index + 1}${label ? ` "${label}"` : ""} is malformed and was skipped`);
      return;
    }
    const match = unclaimed.findIndex((box) => box.label.trim().toLowerCase() === label.toLowerCase());
    const [earlier] = match >= 0 ? unclaimed.splice(match, 1) : [];
    boxes.push({
      id: earlier?.id ?? makeId(),
      label,
      description: typeof entry.description === "string" ? entry.description : "",
      color: typeof entry.color === "string" && HEX.test(entry.color)
        ? entry.color.toLowerCase()
        : palette[(fixedCount + index) % palette.length] ?? "#f2c14e",
      center: entry.center,
      dimensions: entry.dimensions,
      rotationDeg: rotation,
      draft: true,
    });
  });
  return { boxes, problems };
}

/** The boxes the agents take as given, and the drafts still under review. */
export function splitBoxes(boxes: SemanticBox[]) {
  return {
    fixed: boxes.filter((box) => !box.draft),
    drafts: boxes.filter((box) => box.draft),
  };
}
