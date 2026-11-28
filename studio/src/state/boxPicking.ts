import { Box3, Euler, MathUtils, Matrix4, Quaternion, Raycaster, Vector2, Vector3, type Camera, type PerspectiveCamera } from "three";
import type { SemanticBox, Vec3 } from "../types";

/** A click this close to a box's drawn edge, in CSS pixels, picks that box. */
export const EDGE_RADIUS_PX = 8;
/** Clicks this close together count as the same spot, which cycles. */
export const SAME_SPOT_PX = 4;

export interface ScreenPoint { x: number; y: number }

const UNIT_BOX = new Box3(new Vector3(-0.5, -0.5, -0.5), new Vector3(0.5, 0.5, 0.5));
const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7].map((index) =>
  new Vector3(index & 1 ? 0.5 : -0.5, index & 2 ? 0.5 : -0.5, index & 4 ? 0.5 : -0.5));
/** Corner pairs that differ in exactly one axis: the box's twelve edges. */
const EDGES = CORNERS.flatMap((_, a) => [1, 2, 4].map((bit) => [a, a | bit] as const)).filter(([a, b]) => a !== b);

/** The unit box's transform into the world: what the viewport draws the box with. */
function boxMatrix(box: SemanticBox) {
  return new Matrix4().compose(
    new Vector3(...box.center),
    new Quaternion().setFromEuler(new Euler(...box.rotationDeg.map(MathUtils.degToRad) as Vec3, "XYZ")),
    new Vector3(...box.dimensions),
  );
}

function segmentDistance(p: Vector2, a: Vector2, b: Vector2) {
  const ab = b.clone().sub(a);
  const t = MathUtils.clamp(p.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-12), 0, 1);
  return a.clone().addScaledVector(ab, t).distanceTo(p);
}

/** Screen distance from `cursor` to the nearest of the box's edges, clipped at the near plane. */
function edgeDistance(world: Matrix4, camera: Camera, size: { width: number; height: number }, cursor: Vector2) {
  const near = (camera as PerspectiveCamera).near ?? 0;
  const view = CORNERS.map((corner) => corner.clone().applyMatrix4(world).applyMatrix4(camera.matrixWorldInverse));
  const toScreen = (point: Vector3) => {
    const ndc = point.clone().applyMatrix4(camera.projectionMatrix);
    return new Vector2((ndc.x + 1) / 2 * size.width, (1 - ndc.y) / 2 * size.height);
  };
  let best = Infinity;
  for (const [i, j] of EDGES) {
    let a = view[i];
    let b = view[j];
    // Behind the near plane (view space looks down -z) a point has no screen position.
    if (a.z > -near && b.z > -near) continue;
    if (a.z > -near) a = b.clone().lerp(a, (b.z + near) / (b.z - a.z));
    else if (b.z > -near) b = a.clone().lerp(b, (a.z + near) / (a.z - b.z));
    best = Math.min(best, segmentDistance(cursor, toScreen(a), toScreen(b)));
  }
  return best;
}

/**
 * The boxes a click could mean, best first. The proxies are see-through, so
 * what the eye aims at is an edge: a box with an edge near the cursor comes
 * first, nearest edge first, as wireframe picking does in Blender. Then the
 * boxes the click lands inside, smallest first — so a box nested in another
 * is picked from anywhere over it, and the outer one from everywhere else.
 */
export function pickCandidates(
  boxes: SemanticBox[], camera: Camera, size: { width: number; height: number }, cursor: ScreenPoint,
): string[] {
  const point = new Vector2(cursor.x, cursor.y);
  const raycaster = new Raycaster();
  raycaster.setFromCamera(new Vector2(cursor.x / size.width * 2 - 1, 1 - cursor.y / size.height * 2), camera);

  const scored = boxes.map((box) => {
    const world = boxMatrix(box);
    const local = raycaster.ray.clone().applyMatrix4(world.clone().invert());
    return {
      id: box.id,
      edge: edgeDistance(world, camera, size, point),
      inside: local.intersectsBox(UNIT_BOX),
      volume: box.dimensions[0] * box.dimensions[1] * box.dimensions[2],
    };
  });
  const byEdge = scored.filter((entry) => entry.edge <= EDGE_RADIUS_PX).sort((a, b) => a.edge - b.edge);
  const byVolume = scored.filter((entry) => entry.edge > EDGE_RADIUS_PX && entry.inside).sort((a, b) => a.volume - b.volume);
  return [...byEdge, ...byVolume].map((entry) => entry.id);
}

/** The previous pick, which a click on the same spot steps on from. */
export interface LastPick { at: ScreenPoint; id: string }

/**
 * Which candidate a click selects. A fresh spot takes the best one; clicking
 * the same spot again steps to the next box under the cursor, wrapping round.
 */
export function choosePick(candidates: string[], cursor: ScreenPoint, last: LastPick | null): string | null {
  if (!candidates.length) return null;
  const sameSpot = last && Math.hypot(cursor.x - last.at.x, cursor.y - last.at.y) <= SAME_SPOT_PX;
  const index = sameSpot ? candidates.indexOf(last.id) : -1;
  return candidates[(index + 1) % candidates.length];
}
