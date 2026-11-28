import { Euler, MathUtils, Matrix4 } from "three";
import type { SemanticBox, Vec3 } from "../types";

/** 0, 1, 2: mirror across the world plane normal to X, Y or Z. */
export type MirrorAxis = 0 | 1 | 2;

/**
 * Reflect a box across the world-aligned plane through `pivot` — the world
 * origin, or another box's centre. Mirroring a box about its own centre would
 * change nothing, so the plane is always somewhere else: the move that turns a
 * left armrest into the right one.
 *
 * A reflection is not a rotation: applied to the box's orientation it flips the
 * handedness. A box is symmetric about its own axes, so flipping the same local
 * axis back (R·Q·R) restores a proper rotation without changing the shape, and
 * every local axis keeps the dimension it had.
 */
export function mirroredBox(
  box: SemanticBox, axis: MirrorAxis, pivot: Vec3 = [0, 0, 0],
): Pick<SemanticBox, "center" | "rotationDeg"> {
  const flip = new Matrix4().makeScale(...([0, 1, 2].map((index) => (index === axis ? -1 : 1)) as Vec3));
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(
    ...box.rotationDeg.map(MathUtils.degToRad) as Vec3, "XYZ",
  ));
  const mirrored = flip.clone().multiply(rotation).multiply(flip);
  const euler = new Euler().setFromRotationMatrix(mirrored, "XYZ");
  const center = [...box.center] as Vec3;
  center[axis] = 2 * pivot[axis] - center[axis] + 0;
  return {
    center,
    // Tidy the float noise and the -0 a reflection of an unrotated box produces.
    rotationDeg: ([euler.x, euler.y, euler.z].map((value) =>
      Math.round(MathUtils.radToDeg(value) * 1e6) / 1e6 + 0) as Vec3),
  };
}
