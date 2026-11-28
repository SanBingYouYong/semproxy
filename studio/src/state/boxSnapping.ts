import { Euler, MathUtils, Matrix4, Vector3 } from "three";
import type { Vec3 } from "../types";

/**
 * Snapping a box being dragged with the gizmo onto the other boxes.
 *
 * It works the way snapping does in most 3D editors: while a drag is in
 * progress, the nearest contact between the dragged box and another box within a
 * small screen-space radius pulls the box into exact contact, and moving the
 * pointer past that radius lets go again. Contacts are, in order of preference:
 *
 * - **vertex** — a corner of one box on a corner of the other;
 * - **edge** — a corner on an edge, or two edges touching;
 * - **face** — a corner on a face, which makes parallel faces flush.
 *
 * The gizmo's axis constraint is kept: dragging the X arrow only ever moves the
 * box along X, so a snap that would need a move off that axis is projected onto
 * it (or, for a face, slides along it until the corner reaches the face's plane).
 *
 * Scaling snaps the faces the drag moves, along their own axis, onto the other
 * boxes' corners and faces. The gizmo scales about the box's centre, so the
 * opposite face moves with it, as it already does.
 *
 * Everything here is pure geometry on `{center, dimensions, rotationDeg}`; the
 * viewport decides the radius (in world units) and applies the result.
 */

export interface SnapBox {
  center: Vec3;
  dimensions: Vec3;
  rotationDeg: Vec3;
}

export type SnapKind = "vertex" | "edge" | "face";

export interface TranslateSnap {
  /** Where the box's centre goes. */
  center: Vec3;
  /** The point the box now touches, for the viewport's marker. */
  point: Vec3;
  kind: SnapKind;
}

export interface ScaleSnap {
  dimensions: Vec3;
  point: Vec3;
  kind: SnapKind;
}

/** Screen distance, in CSS pixels, within which a contact snaps. */
export const SNAP_PX = 12;

const PRIORITY: Record<SnapKind, number> = { vertex: 0, edge: 1, face: 2 };

interface Face {
  center: Vector3;
  /** Outward unit normal. */
  normal: Vector3;
  /** In-plane unit axes and the half-extents along them. */
  u: Vector3;
  v: Vector3;
  hu: number;
  hv: number;
}

interface Solid {
  center: Vector3;
  axes: [Vector3, Vector3, Vector3];
  half: [number, number, number];
  vertices: Vector3[];
  edges: Array<[Vector3, Vector3]>;
  faces: Face[];
}

export function boxAxes(rotationDeg: Vec3): [Vector3, Vector3, Vector3] {
  const rotation = new Matrix4().makeRotationFromEuler(new Euler(
    ...rotationDeg.map(MathUtils.degToRad) as Vec3, "XYZ",
  ));
  return [0, 1, 2].map((index) => new Vector3().setFromMatrixColumn(rotation, index)) as [Vector3, Vector3, Vector3];
}

function solid(box: SnapBox): Solid {
  const center = new Vector3(...box.center);
  const axes = boxAxes(box.rotationDeg);
  const half = box.dimensions.map((value) => Math.abs(value) / 2) as [number, number, number];
  const vertices: Vector3[] = [];
  for (let index = 0; index < 8; index++) {
    const signs = [index & 1 ? 1 : -1, index & 2 ? 1 : -1, index & 4 ? 1 : -1];
    vertices.push(axes.reduce((point, axis, i) => point.addScaledVector(axis, signs[i] * half[i]), center.clone()));
  }
  // Corners whose indexes differ in one bit share an edge.
  const edges: Array<[Vector3, Vector3]> = [];
  for (let a = 0; a < 8; a++) {
    for (const bit of [1, 2, 4]) if (!(a & bit)) edges.push([vertices[a], vertices[a | bit]]);
  }
  const faces: Face[] = [];
  for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3;
    const k = (i + 2) % 3;
    for (const sign of [-1, 1]) {
      faces.push({
        center: center.clone().addScaledVector(axes[i], sign * half[i]),
        normal: axes[i].clone().multiplyScalar(sign),
        u: axes[j], v: axes[k], hu: half[j], hv: half[k],
      });
    }
  }
  return { center, axes, half, vertices, edges, faces };
}

function closestOnSegment(point: Vector3, [a, b]: [Vector3, Vector3]) {
  const ab = b.clone().sub(a);
  const t = MathUtils.clamp(point.clone().sub(a).dot(ab) / Math.max(ab.lengthSq(), 1e-12), 0, 1);
  return a.clone().addScaledVector(ab, t);
}

function closestOnFace(point: Vector3, face: Face) {
  const offset = point.clone().sub(face.center);
  return face.center.clone()
    .addScaledVector(face.u, MathUtils.clamp(offset.dot(face.u), -face.hu, face.hu))
    .addScaledVector(face.v, MathUtils.clamp(offset.dot(face.v), -face.hv, face.hv));
}

/** The closest pair of points between two segments (Ericson, Real-Time Collision Detection 5.1.9). */
function closestBetweenSegments([p1, q1]: [Vector3, Vector3], [p2, q2]: [Vector3, Vector3]): [Vector3, Vector3] {
  const d1 = q1.clone().sub(p1);
  const d2 = q2.clone().sub(p2);
  const r = p1.clone().sub(p2);
  const a = d1.lengthSq();
  const e = d2.lengthSq();
  const f = d2.dot(r);
  let s: number;
  let t: number;
  if (a <= 1e-12 && e <= 1e-12) return [p1.clone(), p2.clone()];
  if (a <= 1e-12) {
    s = 0;
    t = MathUtils.clamp(f / e, 0, 1);
  } else {
    const c = d1.dot(r);
    if (e <= 1e-12) {
      t = 0;
      s = MathUtils.clamp(-c / a, 0, 1);
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > 1e-12 ? MathUtils.clamp((b * f - c * e) / denom, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = MathUtils.clamp(-c / a, 0, 1);
      } else if (t > 1) {
        t = 1;
        s = MathUtils.clamp((b - c) / a, 0, 1);
      }
    }
  }
  return [p1.clone().addScaledVector(d1, s), p2.clone().addScaledVector(d2, t)];
}

/** Projects onto the span of orthonormal `basis`. */
function project(vector: Vector3, basis: Vector3[]) {
  return basis.reduce((sum, axis) => sum.addScaledVector(axis, vector.dot(axis)), new Vector3());
}

interface Candidate {
  kind: SnapKind;
  /** How far apart the two features are now; the nearest wins within a kind. */
  distance: number;
  move: Vector3;
  point: Vector3;
}

function better(candidate: Candidate, best: Candidate | null) {
  if (!best) return true;
  const rank = PRIORITY[candidate.kind] - PRIORITY[best.kind];
  return rank < 0 || (rank === 0 && candidate.distance < best.distance);
}

/**
 * The allowed directions of a translate drag: the gizmo's `axis` ("X", "XY",
 * "XYZ", ...) read in the box's own frame for a local drag and in the world's
 * otherwise. The free-move handle ("XYZ") is always in world space.
 */
export function dragBasis(axis: string | null, space: "local" | "world", rotationDeg: Vec3): Vector3[] {
  const world: [Vector3, Vector3, Vector3] = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)];
  if (!axis || axis === "XYZ") return world;
  const frame = space === "local" ? boxAxes(rotationDeg) : world;
  return (["X", "Y", "Z"] as const).flatMap((name, index) => (axis.includes(name) ? [frame[index]] : []));
}

/**
 * Where to put a translated box so it touches the nearest other box, or null
 * when nothing is within `radius` (world units). `basis` is the drag's allowed
 * directions (`dragBasis`).
 */
export function snapTranslate(moving: SnapBox, others: SnapBox[], basis: Vector3[], radius: number): TranslateSnap | null {
  if (!(radius > 0) || !others.length || !basis.length) return null;
  const self = solid(moving);
  let best: Candidate | null = null;

  /** A point snap: `from` on the moving box onto `to` on another. */
  const consider = (kind: SnapKind, from: Vector3, to: Vector3) => {
    const offset = to.clone().sub(from);
    const distance = offset.length();
    if (distance > radius) return;
    const move = project(offset, basis);
    // A snap the constraint cannot move towards at all is no snap.
    if (move.lengthSq() < 1e-14 && distance > 1e-6) return;
    const candidate = { kind, distance, move, point: to };
    if (better(candidate, best)) best = candidate;
  };

  /** A plane snap: move until `from` lies in the plane through `to` with `normal`. */
  const considerPlane = (from: Vector3, to: Vector3, normal: Vector3, distance: number) => {
    if (distance > radius) return;
    const reach = project(normal, basis);
    // The constraint runs (nearly) along the plane, so it cannot reach it.
    if (reach.lengthSq() < 0.25) return;
    const gap = to.clone().sub(from).dot(normal);
    const move = reach.multiplyScalar(gap / reach.lengthSq());
    if (move.length() > radius * 2) return;
    const candidate: Candidate = { kind: "face", distance, move, point: from.clone().add(move) };
    if (better(candidate, best)) best = candidate;
  };

  for (const other of others) {
    const target = solid(other);
    // Skip boxes far out of reach before testing every feature pair.
    const reach = Math.hypot(...self.half) + Math.hypot(...target.half) + radius;
    if (self.center.distanceTo(target.center) > reach) continue;

    for (const corner of self.vertices) for (const theirs of target.vertices) consider("vertex", corner, theirs);

    for (const corner of self.vertices) for (const edge of target.edges) consider("edge", corner, closestOnSegment(corner, edge));
    for (const theirs of target.vertices) for (const edge of self.edges) consider("edge", closestOnSegment(theirs, edge), theirs);
    for (const edge of self.edges) {
      for (const theirs of target.edges) {
        const [from, to] = closestBetweenSegments(edge, theirs);
        consider("edge", from, to);
      }
    }

    for (const corner of self.vertices) {
      for (const face of target.faces) {
        const onFace = closestOnFace(corner, face);
        considerPlane(corner, onFace, face.normal, corner.distanceTo(onFace));
      }
    }
    for (const theirs of target.vertices) {
      for (const face of self.faces) {
        const onFace = closestOnFace(theirs, face);
        // The moving face is the one that travels, so the gap is measured from it.
        considerPlane(onFace, theirs, face.normal, theirs.distanceTo(onFace));
      }
    }
  }

  if (!best) return null;
  const chosen = best as Candidate;
  return {
    center: self.center.clone().add(chosen.move).toArray() as Vec3,
    point: chosen.point.toArray() as Vec3,
    kind: chosen.kind,
  };
}

/** The smallest a snapped dimension may get, matching the gizmo's own floor. */
const MIN_DIMENSION = 0.05;

/**
 * New dimensions for a box being scaled along its own axes `axes` (0, 1, 2),
 * so a face the drag moves touches the nearest other box, or null when nothing
 * is within `radius`. The box keeps its centre and rotation.
 */
export function snapScale(moving: SnapBox, others: SnapBox[], axes: number[], radius: number): ScaleSnap | null {
  if (!(radius > 0) || !others.length || !axes.length) return null;
  const self = solid(moving);
  let best: { axis: number; half: number; distance: number; kind: SnapKind; point: Vector3 } | null = null;
  const consider = (axis: number, half: number, distance: number, kind: SnapKind, point: Vector3) => {
    if (distance > radius || half * 2 < MIN_DIMENSION) return;
    if (!best || distance < best.distance) best = { axis, half, distance, kind, point };
  };

  for (const other of others) {
    const target = solid(other);
    const reach = Math.hypot(...self.half) + Math.hypot(...target.half) + radius;
    if (self.center.distanceTo(target.center) > reach) continue;

    for (const axis of axes) {
      // The two faces this axis moves; both travel, mirrored about the centre.
      for (const face of self.faces.slice(axis * 2, axis * 2 + 2)) {
        // Another box's corner near this face: move the face's plane through it.
        for (const corner of target.vertices) {
          const along = corner.clone().sub(self.center).dot(face.normal);
          if (along <= 0) continue;
          consider(axis, along, corner.distanceTo(closestOnFace(corner, face)), "vertex", corner);
        }
        // This face's corners reaching another box's face along the face's normal.
        const corners = [-1, 1].flatMap((su) => [-1, 1].map((sv) => face.center.clone()
          .addScaledVector(face.u, su * face.hu).addScaledVector(face.v, sv * face.hv)));
        for (const corner of corners) {
          for (const theirs of target.faces) {
            const facing = theirs.normal.dot(face.normal);
            if (Math.abs(facing) < 0.5) continue;
            const travel = theirs.center.clone().sub(corner).dot(theirs.normal) / facing;
            const hit = corner.clone().addScaledVector(face.normal, travel);
            const local = hit.clone().sub(theirs.center);
            if (Math.abs(local.dot(theirs.u)) > theirs.hu + 1e-9 || Math.abs(local.dot(theirs.v)) > theirs.hv + 1e-9) continue;
            consider(axis, self.half[axis] + travel, Math.abs(travel), "face", hit);
          }
        }
      }
    }
  }

  if (!best) return null;
  const chosen = best as { axis: number; half: number; kind: SnapKind; point: Vector3 };
  const dimensions = [...moving.dimensions] as Vec3;
  dimensions[chosen.axis] = chosen.half * 2;
  return { dimensions, point: chosen.point.toArray() as Vec3, kind: chosen.kind };
}

/** World units per CSS pixel at `distance` from a perspective camera. */
export function worldPerPixel(distance: number, fovDeg: number, viewportHeight: number) {
  return (2 * distance * Math.tan(MathUtils.degToRad(fovDeg) / 2)) / Math.max(viewportHeight, 1);
}
