import { Box3, Euler, MathUtils, Matrix4, Vector3 } from "three";
import type { SemanticBox, Vec3 } from "../types";

/** Where to put the camera and what to look at, for one framing request. */
export interface Framing {
  target: Vec3;
  position: Vec3;
  /** Camera-to-target distance, which the fog and grid fade scale with. */
  distance: number;
}

export interface FrameOptions {
  /** Vertical field of view, in degrees, as the camera is configured. */
  fovDeg: number;
  /** Viewport width / height; a wide panel is limited by the vertical fov. */
  aspect: number;
  /** Unit vector from the target towards the camera. */
  direction: Vec3;
  /** Breathing room around the content; 1 fits it exactly to the frustum. */
  margin?: number;
  minDistance?: number;
  maxDistance?: number;
}

const SIGNS = [-0.5, 0.5];

/**
 * The world-axis bounds of a set of OBBs, or null when there are none. An
 * oriented box can stick out well past its own centre once rotated, so every
 * corner is transformed rather than the extents being taken as they are.
 */
export function boundsOfBoxes(boxes: SemanticBox[]): Box3 | null {
  if (!boxes.length) return null;
  const bounds = new Box3();
  const corner = new Vector3();

  for (const box of boxes) {
    const rotation = new Matrix4().makeRotationFromEuler(new Euler(
      ...box.rotationDeg.map(MathUtils.degToRad) as Vec3, "XYZ",
    ));
    for (const x of SIGNS) for (const y of SIGNS) for (const z of SIGNS) {
      corner
        .set(x * box.dimensions[0], y * box.dimensions[1], z * box.dimensions[2])
        .applyMatrix4(rotation)
        .add(new Vector3(...box.center));
      bounds.expandByPoint(corner);
    }
  }

  return bounds.isEmpty() ? null : bounds;
}

/**
 * Pull the camera back along `direction` until everything in `bounds` fits.
 * The content is treated as the sphere around its bounding box, so the fit
 * holds whichever way the camera is pointing.
 */
export function framingFor(bounds: Box3, options: FrameOptions): Framing {
  const {
    fovDeg, aspect, direction, margin = 1.25, minDistance = 0, maxDistance = Infinity,
  } = options;

  const center = bounds.getCenter(new Vector3());
  const radius = Math.max(bounds.getSize(new Vector3()).length() / 2, 1e-3);

  // The narrower of the two half-angles is what the content has to fit inside;
  // on a wide panel that is the vertical one, on a tall panel the horizontal.
  const halfVertical = MathUtils.degToRad(fovDeg) / 2;
  const halfHorizontal = Math.atan(Math.tan(halfVertical) * Math.max(aspect, 1e-3));
  const half = Math.min(halfVertical, halfHorizontal);

  const distance = MathUtils.clamp(
    (radius / Math.sin(half)) * margin,
    minDistance,
    maxDistance,
  );
  const offset = new Vector3(...direction).normalize().multiplyScalar(distance);

  return {
    target: center.toArray() as Vec3,
    position: center.clone().add(offset).toArray() as Vec3,
    distance,
  };
}
