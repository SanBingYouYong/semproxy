import { Line, LineBasicMaterial, Mesh, MeshBasicMaterial, type EventDispatcher, type Object3D } from "three";

/** Adapt the library's white hover highlight after it resets gizmo materials. */
export function installHandleHighlight(controls: Object3D, isLightBackground: () => boolean) {
  const restore: Array<() => void> = [];
  let axis: string | null = null;
  // TransformControls publishes axis-changed but its Object3D event type
  // does not declare that event. Keep the adapter limited to this public event.
  const events = controls as unknown as EventDispatcher<{ "axis-changed": { value: string | null } }>;
  const axisChanged = (event: { value: string | null }) => { axis = event.value; };
  events.addEventListener("axis-changed", axisChanged);
  restore.push(() => events.removeEventListener("axis-changed", axisChanged));
  controls.traverse((handle) => {
    if (!(handle instanceof Mesh || handle instanceof Line)) return;
    const material = handle.material;
    if (!(material instanceof MeshBasicMaterial || material instanceof LineBasicMaterial)) return;
    const baseColor = material.color.clone();
    const beforeRender = handle.onBeforeRender;
    handle.onBeforeRender = function (...args) {
      beforeRender.apply(this, args);
      if (isLightBackground() && axis && (handle.name === axis || axis.split("").includes(handle.name))) {
        material.color.copy(baseColor).multiplyScalar(0.25);
      }
    };
    restore.push(() => { handle.onBeforeRender = beforeRender; });
  });
  return () => restore.forEach((reset) => reset());
}
