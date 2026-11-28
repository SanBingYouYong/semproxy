import type { SemanticBox } from "./types";

export const BOX_COLORS = [
  "#f2c14e",
  "#70d6c7",
  "#ef8354",
  "#82a7ff",
  "#d69cf4",
  "#b7d55a",
];

export const INITIAL_BOXES: SemanticBox[] = [
  {
    id: "body-main",
    label: "main body",
    description: "Primary chassis and engine enclosure",
    color: BOX_COLORS[0],
    center: [0, 0, 1.15],
    dimensions: [3.4, 2.1, 1.35],
    rotationDeg: [0, 0, 0],
  },
  {
    id: "cab",
    label: "operator cab",
    description: "Raised cabin on the left side of the chassis",
    color: BOX_COLORS[1],
    center: [-0.45, 0.1, 2.25],
    dimensions: [1.45, 1.7, 1.35],
    rotationDeg: [0, 0, 0],
  },
  {
    id: "boom",
    label: "articulated boom",
    description: "Long tapered lifting arm extending toward the front",
    color: BOX_COLORS[2],
    center: [2.2, 0, 2.25],
    dimensions: [3.4, 0.48, 0.55],
    rotationDeg: [0, -22, 0],
  },
];

export const DEFAULT_PROMPT =
  "Create a compact autonomous excavator with a tracked base, enclosed sensor cab, and articulated digging arm. Respect the semantic box layout and keep the silhouette mechanically plausible.";
