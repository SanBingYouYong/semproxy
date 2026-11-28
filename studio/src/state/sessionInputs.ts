// The composer's inputs in their three forms — what the UI edits, what the agent
// reads, and what is kept beside the agent's copy so it can be loaded back — and
// the conversions between them. Pure and dependency-free: the dev server uses it
// too, and the tests load it without a bundler.
import type { SessionTask } from "../../ui.config";
import type { AgentSelection, ModelingPayload, SemanticBox, Vec3 } from "../types";

/** One reference image as the composer keeps it, minus the browser-only File. */
export interface InputImageState {
  fileName: string;
  description: string;
  /** Name of the normalised copy inside the package, `image_N.png`, once written. */
  file?: string;
}

/**
 * `ui_state.json`: the composer's own view of an input package. The agent's
 * copy (`obb_proxy.json`) is lossy for the UI — no box colours, rotations as a
 * matrix, no original image names — so this is written beside it and preferred
 * when loading back. Never placed inside `inputs/`, which is the agent's. Draft
 * boxes are never in it: they live in a drafting session's `outputs/bbox.json`.
 */
export interface InputState {
  version: 1;
  prompt: string;
  boxes: SemanticBox[];
  images: InputImageState[];
}

function rounded(value: number) {
  return Number(value.toFixed(6));
}

const DEG = Math.PI / 180;

/** The rotation of an XYZ Euler angle in degrees, as three.js composes it. */
export function rotationFromEuler(rotationDeg: Vec3) {
  const [x, y, z] = rotationDeg.map((value) => value * DEG);
  const [a, b] = [Math.cos(x), Math.sin(x)];
  const [c, d] = [Math.cos(y), Math.sin(y)];
  const [e, f] = [Math.cos(z), Math.sin(z)];
  const matrix: [Vec3, Vec3, Vec3] = [
    [c * e, -c * f, d],
    [a * f + b * e * d, a * e - b * f * d, -b * c],
    [b * f - a * e * d, b * e + a * f * d, a * c],
  ];

  const [c1, c2, c3] = [Math.cos(x / 2), Math.cos(y / 2), Math.cos(z / 2)];
  const [s1, s2, s3] = [Math.sin(x / 2), Math.sin(y / 2), Math.sin(z / 2)];
  const q = [
    c1 * c2 * c3 - s1 * s2 * s3,
    s1 * c2 * c3 + c1 * s2 * s3,
    c1 * s2 * c3 - s1 * c2 * s3,
    c1 * c2 * s3 + s1 * s2 * c3,
  ];
  const length = Math.hypot(...q) || 1;

  return {
    quaternion: q.map((value) => rounded(value / length)) as [number, number, number, number],
    matrix: matrix.map((row) => row.map(rounded) as Vec3) as [Vec3, Vec3, Vec3],
  };
}

/** Inverse of `rotationFromEuler`: XYZ Euler degrees from a row-major matrix. */
export function eulerFromMatrix(matrix: [Vec3, Vec3, Vec3]): Vec3 {
  const [[m11, m12, m13], [, m22, m23], [, m32, m33]] = matrix;
  const y = Math.asin(Math.min(1, Math.max(-1, m13)));
  const [x, z] = Math.abs(m13) < 0.9999999
    ? [Math.atan2(-m23, m33), Math.atan2(-m12, m11)]
    : [Math.atan2(m32, m22), 0];
  return [x, y, z].map((value) => Number((value / DEG).toFixed(4)) + 0) as Vec3;
}

/** The package the agent receives, in the shape the server writes to disk. */
export function makePayload(
  prompt: string,
  agent: AgentSelection,
  images: Array<{ fileName: string; mimeType: string; sizeBytes: number; description: string }>,
  boxes: SemanticBox[],
): ModelingPayload {
  return {
    schemaVersion: "1.0",
    coordinateSystem: "right-handed-z-up",
    units: "meters",
    prompt: prompt.trim(),
    agent,
    referenceImages: images.map(({ fileName, mimeType, sizeBytes, description }, index) => ({
      imageIndex: index + 1,
      fileName,
      mimeType,
      sizeBytes,
      ...(description.trim() ? { description: description.trim() } : {}),
    })),
    semanticBoxes: boxes.map((box, index) => ({
      part_id: index,
      label: box.label.trim(),
      ...(box.description.trim() ? { description: box.description.trim() } : {}),
      center: box.center.map(rounded) as Vec3,
      dimensions: box.dimensions.map(rounded) as Vec3,
      rotation: rotationFromEuler(box.rotationDeg),
    })),
  };
}

interface SavedPart {
  part_id?: number;
  label?: string;
  description?: string;
  center?: Vec3;
  dimensions?: Vec3;
  rotation?: { matrix?: [Vec3, Vec3, Vec3] };
}

function isVec3(value: unknown): value is Vec3 {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === "number");
}

/**
 * Rebuild the composer's state from the agent's copy alone, for packages written
 * before `ui_state.json` existed. Colours come from the palette by position and
 * image names are the normalised ones, since neither was ever recorded.
 */
export function inputStateFromPackage(
  prompt: string,
  proxy: { parts?: SavedPart[] } | null,
  images: Array<{ file: string; description: string }>,
  palette: string[],
): InputState {
  const parts = Array.isArray(proxy?.parts) ? proxy.parts : [];
  return {
    version: 1,
    prompt,
    boxes: parts.map((part, index) => ({
      id: `box-${part.part_id ?? index}`,
      label: typeof part.label === "string" ? part.label : `part ${index + 1}`,
      description: typeof part.description === "string" ? part.description : "",
      color: palette[index % palette.length] ?? "#f2c14e",
      center: isVec3(part.center) ? part.center : [0, 0, 0],
      dimensions: isVec3(part.dimensions) ? part.dimensions : [1, 1, 1],
      rotationDeg: part.rotation?.matrix ? eulerFromMatrix(part.rotation.matrix) : [0, 0, 0],
    })),
    images: images.map(({ file, description }) => ({ fileName: file, description, file })),
  };
}

/** A loose check for a `ui_state.json` read back from disk. */
export function isInputState(value: unknown): value is InputState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<InputState>;
  return (
    state.version === 1 &&
    typeof state.prompt === "string" &&
    Array.isArray(state.boxes) &&
    Array.isArray(state.images)
  );
}

/** What the agent can see of a box; colour and id are the composer's alone. */
function agentView(box: SemanticBox) {
  return JSON.stringify([
    !!box.draft,
    box.label.trim(),
    box.description.trim(),
    box.center.map(rounded),
    box.dimensions.map(rounded),
    box.rotationDeg.map(rounded),
  ]);
}

export interface ComparableInputs {
  prompt: string;
  boxes: SemanticBox[];
  /** `key` identifies an image across edits; its file name is only a label. */
  images: Array<{ key: string; fileName: string; description: string }>;
}

/** Equal exactly when the agent would read the same package. */
export function inputSignature(inputs: ComparableInputs) {
  return JSON.stringify({
    prompt: inputs.prompt.trim(),
    boxes: inputs.boxes.map(agentView),
    images: inputs.images.map(({ key, description }) => [key, description.trim()]),
  });
}

function sameVec(a: Vec3, b: Vec3) {
  return a.every((value, index) => rounded(value) === rounded(b[index]));
}

/**
 * What changed between two versions of a session's inputs, as short phrases for
 * the message that tells the agent to re-read them. Boxes are matched by id, so a
 * renamed box reads as a rename rather than a removal and an addition.
 */
export function describeInputChanges(before: ComparableInputs, after: ComparableInputs) {
  const changes: string[] = [];
  if (before.prompt.trim() !== after.prompt.trim()) changes.push("the brief was edited");

  const previous = new Map(before.boxes.map((box) => [box.id, box]));
  const current = new Set(after.boxes.map((box) => box.id));
  // A draft is named as one, so the agent can tell its own proposals from the user's boxes.
  const kind = (box: SemanticBox) => (box.draft ? "draft box" : "box");
  for (const box of after.boxes) {
    const old = previous.get(box.id);
    if (!old) {
      changes.push(`${kind(box)} "${box.label.trim()}" was added`);
      continue;
    }
    const label = box.label.trim();
    const edits: string[] = [];
    if (old.draft && !box.draft) edits.push("accepted");
    if (!sameVec(old.center, box.center)) edits.push("moved");
    if (!sameVec(old.dimensions, box.dimensions)) edits.push("resized");
    if (!sameVec(old.rotationDeg, box.rotationDeg)) edits.push("rotated");
    if (old.description.trim() !== box.description.trim()) edits.push("re-described");
    if (old.label.trim() !== label) {
      changes.push(`${kind(old)} "${old.label.trim()}" was renamed to "${label}"${edits.length ? ` and ${edits.join(", ")}` : ""}`);
    } else if (edits.length) {
      changes.push(`${kind(old)} "${label}" was ${edits.join(", ")}`);
    }
  }
  for (const box of before.boxes) {
    if (!current.has(box.id)) changes.push(`${kind(box)} "${box.label.trim()}" was removed`);
  }
  if (before.boxes.length && after.boxes.length && changes.every((change) => !/^(draft )?box/.test(change))) {
    const order = (inputs: ComparableInputs) => inputs.boxes.map((box) => box.id).join("\n");
    if (order(before) !== order(after)) changes.push("the boxes were reordered");
  }

  const previousImages = new Map(before.images.map((image) => [image.key, image]));
  const currentImages = new Set(after.images.map((image) => image.key));
  for (const image of after.images) {
    const old = previousImages.get(image.key);
    if (!old) changes.push(`image ${image.fileName} was added`);
    else if (old.description.trim() !== image.description.trim()) {
      changes.push(`the note on image ${image.fileName} was edited`);
    }
  }
  for (const image of before.images) {
    if (!currentImages.has(image.key)) changes.push(`image ${image.fileName} was removed`);
  }
  return changes;
}

/**
 * The message a follow-up turn sends. When the inputs changed, the agent is told
 * so first, with what changed, and told to re-read them — it is resuming a
 * session whose memory of `inputs/` is now out of date.
 *
 * A drafting agent is always reminded to re-read its boxes: the user reviews its
 * draft between turns, and edits saved without a turn — accepting everything to
 * start modeling, say — are not in any change list. A modeling session left
 * with no boxes (`hasBoxes` false) has no `bbox.blend` to re-read.
 */
export function composeTurnMessage(text: string, changes: string[], task: SessionTask = "model", hasBoxes = true) {
  const body = text.trim();
  if (task === "draft") {
    const note = (changes.length
      ? `Note: the user changed things since your last turn — ${changes.join("; ")}. `
      : "Note: the user may have reviewed your boxes since your last turn. ") +
      "Re-read inputs/ and outputs/bbox.json before continuing: bbox.json now holds your draft as the user left it, " +
      "and any boxes they accepted have moved into inputs/obb_proxy.json, where they are fixed.";
    return body ? `${note}\n\n${body}` : `${note}\n\nPlease continue with these corrections.`;
  }
  if (!changes.length) return body;
  const note = `Note: the inputs under inputs/ were updated since your last turn — ${changes.join("; ")}. ` +
    (hasBoxes
      ? "Re-read inputs/prompt.txt, inputs/obb_proxy.json (and inputs/bbox.blend) and any images before continuing."
      : "Re-read inputs/prompt.txt and any images before continuing. There are no boxes now: inputs/obb_proxy.json " +
        "is empty and there is no inputs/bbox.blend.");
  return body ? `${note}\n\n${body}` : `${note}\n\nPlease continue with these corrections.`;
}
