import type { Mesh, Object3D } from "three";

type TaggedHandle = Mesh & { tag?: string };

/**
 * Keep the move arrows pointing away from the centre from every view.
 *
 * When an axis faces away from the camera the gizmo hides the "fwd" arrow
 * and mirrors the "bwd" one onto the far end of the line. The library bakes
 * that "bwd" arrow pointing back at the centre, so after the mirror it still
 * points inward. Giving it the "fwd" arrow's shape makes the mirror land it
 * on the far end pointing outward, like the arrow it replaces.
 */
export function pointMoveArrowsOutward(controls: Object3D) {
  // three-stdlib keeps its per-mode handle groups on the gizmo but does not
  // declare them on TransformControls' type.
  const gizmo = (controls as unknown as { gizmo?: { gizmo?: Record<string, Object3D> } }).gizmo;
  const handles = (gizmo?.gizmo?.translate?.children ?? []) as TaggedHandle[];
  for (const backward of handles) {
    if (backward.tag !== "bwd") continue;
    const forward = handles.find((handle) => handle.tag === "fwd" && handle.name === backward.name);
    if (!forward || backward.geometry === forward.geometry) continue;
    backward.geometry.dispose();
    backward.geometry = forward.geometry;
  }
}
