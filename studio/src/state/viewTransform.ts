import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  type ToneMapping,
} from "three";

/**
 * The tone curve the viewport puts between the model's colours and the screen —
 * what Blender calls the view transform.
 *
 * It is a choice rather than a constant because the agent's own renders and this
 * viewport were disagreeing about what a model looked like, and neither was
 * wrong. Blender's default view transform is **AgX**, which compresses the gamut
 * hard: a body panel whose glTF base colour is sRGB (237, 196, 63) — 73%
 * saturated — rendered to (199, 182, 139), barely 30%. R3F meanwhile applies
 * ACES Filmic unless told otherwise, which is milder. Comparing a produced model
 * against the renders the agent judged it by therefore meant comparing two
 * different tone curves.
 *
 * Forcing the agent to render in Standard would have worked too, but it takes a
 * choice away from whoever writes the brief and makes every past render
 * incomparable. Choosing here costs nothing and answers the question directly:
 * set AgX to see what the agent saw, Standard to see the colours the glTF
 * actually carries.
 */
export type ViewTransform = "agx" | "aces" | "neutral" | "standard";

export interface ViewTransformOption {
  id: ViewTransform;
  label: string;
  /** Shown as the control's tooltip. */
  hint: string;
  mapping: ToneMapping;
}

export const VIEW_TRANSFORMS: ViewTransformOption[] = [
  {
    id: "agx",
    label: "AgX",
    hint: "Blender's default, so this is what the agent's own renders look like",
    mapping: AgXToneMapping,
  },
  {
    id: "aces",
    label: "ACES",
    hint: "Filmic, and what this viewport used before the choice existed",
    mapping: ACESFilmicToneMapping,
  },
  {
    id: "neutral",
    label: "Neutral",
    hint: "Khronos PBR Neutral: tone maps highlights but holds saturation",
    mapping: NeutralToneMapping,
  },
  {
    id: "standard",
    label: "Standard",
    hint: "No tone curve — the colours the glTF actually carries",
    mapping: NoToneMapping,
  },
];

/** The viewport's default: unchanged from before the choice existed. */
export const DEFAULT_VIEW_TRANSFORM: ViewTransform = "aces";

export function findViewTransform(id: string | null | undefined) {
  return VIEW_TRANSFORMS.find((option) => option.id === id) ?? null;
}

export function toneMappingFor(id: ViewTransform) {
  return (findViewTransform(id) ?? VIEW_TRANSFORMS[1]).mapping;
}
