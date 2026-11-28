import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import type { Vec3 } from "../types";

// World-axis scaling can shear a rotated OBB. Project the scaled edges onto
// its original axes to get the smallest enclosing OBB with that orientation.
export function globallyScaledDimensions(dimensions: Vec3, rotationDeg: Vec3, factors: Vec3): Vec3 {
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(
    ...rotationDeg.map(MathUtils.degToRad) as Vec3, "XYZ",
  ));
  const axes = [0, 1, 2].map((index) => new Vector3().setFromMatrixColumn(rotation, index));
  const stretch = new Vector3(...factors.map((value) => Math.max(0.001, Math.abs(value))) as Vec3);
  return axes.map((axis) => Math.max(0.05, axes.reduce((sum, edge, index) =>
    sum + Math.abs(axis.dot(edge.clone().multiply(stretch))) * dimensions[index], 0,
  ))) as Vec3;
}
