import { Check } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import {
  Edges,
  GizmoHelper,
  GizmoViewport,
  Grid,
  Html,
  OrbitControls,
  TransformControls,
} from "@react-three/drei";
import {
  Box3,
  BoxGeometry,
  Color,
  DoubleSide,
  Group,
  Euler,
  MathUtils,
  Vector3,
  type Fog,
  type Light,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
} from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { installHandleHighlight } from "../state/handleHighlight";
import { pointMoveArrowsOutward } from "../state/outwardArrows";
import { globallyScaledDimensions } from "../state/globalScale";
import { boundsOfBoxes, framingFor } from "../state/frameView";
import { viewScaleFor } from "../state/viewScale";
import { SNAP_PX, dragBasis, snapScale, snapTranslate, worldPerPixel } from "../state/boxSnapping";
import { SAME_SPOT_PX, choosePick, pickCandidates, type LastPick, type ScreenPoint } from "../state/boxPicking";
import type { MirrorAxis } from "../state/mirrorBox";
import { toneMappingFor, type ViewTransform } from "../state/viewTransform";
import { MODEL_LIGHTING_FILL, adaptModelLights, type SceneLighting } from "../state/sceneLighting";
import type { SceneDisplay, SemanticBox, TransformMode, TransformSpace, Vec3 } from "../types";

export interface MirrorPreview {
  /** The selected box as it would be after mirroring. */
  box: SemanticBox;
  source: SemanticBox;
  axis: MirrorAxis;
  pivot: Vec3;
}

interface SceneEditorProps {
  boxes: SemanticBox[];
  /** Which of the proxy boxes and the produced model the viewport shows. */
  display: SceneDisplay;
  /** Draw each box's name tag; only meaningful while the boxes are shown. */
  showLabels: boolean;
  /** Served from the workspace outputs; null when no run has produced one. */
  modelUrl: string | null;
  selectedId: string | null;
  mode: TransformMode;
  space: TransformSpace;
  /** While a turn runs the boxes can be selected and looked at, not moved. */
  locked: boolean;
  /** Gizmo drags snap the box onto the other boxes; holding Shift suspends it. */
  snapping: boolean;
  viewRevision: number;
  /** Where the Mirror tool would put the selected box; null while nothing is previewed. */
  mirrorPreview: MirrorPreview | null;
  /** The box the mirror plane goes through, which stays undimmed. */
  mirrorPivotId: string | null;
  backgroundColor: string;
  /** Tone curve applied to the whole scene; see `state/viewTransform.ts`. */
  viewTransform: ViewTransform;
  /** Whose lights the produced model is drawn under; see `state/sceneLighting.ts`. */
  lighting: SceneLighting;
  /** Reports whether the loaded model carries lights of its own. */
  onModelLit: (lit: boolean) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  onSelect: (id: string | null) => void;
  onChange: (id: string, patch: Partial<SemanticBox>) => void;
  /** Accept a draft box from the check on its name tag. */
  onAccept: (id: string) => void;
  /** Where the camera came to rest after an orbit, pan or zoom by hand; a
   *  press that left it where it was (a click to select) is not reported. */
  onCameraEnd?: (pose: CameraPose) => void;
}

interface CameraPose { position: Vec3; target: Vec3 }

const roundVec = (vector: Vector3) => vector.toArray().map((value) => Math.round(value * 1000) / 1000) as Vec3;

function toRadians(rotation: Vec3): Vec3 {
  return rotation.map((value) => MathUtils.degToRad(value)) as Vec3;
}

function toDegrees(rotation: Vec3): Vec3 {
  return rotation.map((value) => MathUtils.radToDeg(value)) as Vec3;
}

interface ObbProps {
  box: SemanticBox;
  selected: boolean;
  /** Another box is selected; this one steps back so the selection stands out. */
  dimmed: boolean;
  locked: boolean;
  mode: TransformMode;
  space: TransformSpace;
  onDragStart: () => void;
  onDragEnd: () => void;
  lightBackground: boolean;
  showLabel: boolean;
  /** The boxes a drag snaps onto; null while snapping is off or this box is not selected. */
  snapTargets: SemanticBox[] | null;
  onChange: (patch: Partial<SemanticBox>) => void;
  onAccept: () => void;
}

/** The marker on the point a snapped drag touches, in screen pixels. */
const SNAP_MARK_PX = 4;
const SNAP_MARK_COLOR = "#ffd166";

/** The gizmo's scale handle as box axes; uniform scaling ("XYZ") does not snap. */
function scaleAxes(axis: string | null) {
  if (!axis || axis.includes("XYZ")) return [];
  return (["X", "Y", "Z"] as const).flatMap((name, index) => (axis.includes(name) ? [index] : []));
}

/**
 * A draft box's dashed outline. It is drawn from a box of the real dimensions in
 * an unscaled frame rather than inside the scaled proxy, because line dashes are
 * measured in the line's own space: under the proxy's scale a long edge would
 * get long dashes and a short one short ones.
 */
function DraftOutline({ box }: { box: SemanticBox }) {
  const [x, y, z] = box.dimensions;
  const geometry = useMemo(() => new BoxGeometry(x, y, z), [x, y, z]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const dash = Math.min(0.12, Math.max(0.025, Math.max(x, y, z) / 14));
  return (
    <group position={box.center} rotation={toRadians(box.rotationDeg)}>
      <Edges geometry={geometry} threshold={15} color={box.color} dashed dashSize={dash} gapSize={dash * 0.7}
        lineWidth={1.6} renderOrder={2} />
    </group>
  );
}

/**
 * The selected box's outline: a thick halo in the background's opposite tone
 * with the box's own colour inside it, so it reads on any background and any
 * box colour — the yellow box included, which an accent-coloured outline would
 * not. It ignores depth: the boxes are see-through anyway, and this keeps the
 * selection visible inside a produced model that wraps it.
 */
function SelectionOutline({ color, lightBackground }: { color: string; lightBackground: boolean }) {
  return (
    <>
      <Edges scale={1.002} threshold={15} color={lightBackground ? "#101416" : "#ffffff"} lineWidth={3.4}
        depthTest={false} transparent opacity={0.9} renderOrder={10} />
      <Edges scale={1.002} threshold={15} color={color} lineWidth={1.6}
        depthTest={false} transparent renderOrder={11} />
    </>
  );
}

/** The gizmo's axis colours, which the mirror plane takes after. */
const AXIS_COLORS = ["#ff6b57", "#76c76f", "#66a5ff"] as const;
/** Rotates the XY-facing plane geometry to face along X, Y or Z. */
const PLANE_ROTATIONS: Vec3[] = [[0, Math.PI / 2, 0], [Math.PI / 2, 0, 0], [0, 0, 0]];
const noRaycast = () => null;

/**
 * What the Mirror tool would do: the box's reflection as a dashed ghost, the
 * mirror plane in the axis colour, and a dot at the point it goes through.
 * None of it takes clicks, so picking a pivot box behind it still works.
 */
function MirrorGhost({ preview }: { preview: MirrorPreview }) {
  const { box, source, axis, pivot } = preview;
  const reach = Math.max(...source.dimensions);
  const size = Math.max(1, reach * 1.6);
  // Where the box's centre meets the plane, so the plane sits between box and ghost.
  const planeCenter = source.center.map((value, index) => (index === axis ? pivot[axis] : value)) as Vec3;
  const color = AXIS_COLORS[axis];
  return (
    <>
      <group position={box.center} rotation={toRadians(box.rotationDeg)} scale={box.dimensions}>
        <mesh raycast={noRaycast}>
          <boxGeometry args={[1, 1, 1]} />
          <meshBasicMaterial color={box.color} transparent opacity={0.14} depthWrite={false} />
        </mesh>
      </group>
      <DraftOutline box={box} />
      <mesh position={planeCenter} rotation={PLANE_ROTATIONS[axis]} raycast={noRaycast} renderOrder={1}>
        <planeGeometry args={[size, size]} />
        <meshBasicMaterial color={color} transparent opacity={0.12} side={DoubleSide} depthWrite={false} />
        <Edges color={color} lineWidth={1.2} transparent opacity={0.8} />
      </mesh>
      <mesh position={pivot} raycast={noRaycast} renderOrder={12}>
        <sphereGeometry args={[Math.max(0.03, size * 0.015), 16, 12]} />
        <meshBasicMaterial color={color} depthTest={false} transparent />
      </mesh>
    </>
  );
}

/** drei's default top for name tags; a selected tag is kept at it. */
const LABEL_TOP_Z = 16777271;

function Obb({
  box, selected, dimmed, locked, mode, space, lightBackground, showLabel, snapTargets, onChange, onAccept, onDragStart, onDragEnd,
}: ObbProps) {
  const objectRef = useRef<Group>(null!);
  // drei rebuilds its controls when the camera or event target changes after
  // mount, so track the live instance rather than reading a ref once.
  const [controls, setControls] = useState<ComponentRef<typeof TransformControls> | null>(null);
  const lightBackgroundRef = useRef(lightBackground);
  lightBackgroundRef.current = lightBackground;

  useLayoutEffect(() => {
    if (!controls) return;
    pointMoveArrowsOutward(controls);
    return installHandleHighlight(controls, () => lightBackgroundRef.current);
  }, [controls]);
  const dragging = useRef(false);
  const globalScaleRef = useRef<Group>(null!);
  const scaleStart = useRef(box);
  const globalScaling = mode === "scale" && space === "world";

  // Snapping. The gizmo sets the object from where the drag started on every
  // move, so a snap applied to the object never accumulates; the unsnapped pose
  // is kept so that pressing or releasing Shift mid-drag can redo the snap.
  const camera = useThree((state) => state.camera);
  const viewHeight = useThree((state) => state.size.height);
  const shiftHeld = useRef(false);
  const unsnapped = useRef<{ position: Vector3; scale: Vector3 } | null>(null);
  const [snapMark, setSnapMark] = useState<{ point: Vec3; size: number } | null>(null);
  const pixelsAt = (center: Vec3) => worldPerPixel(
    camera.position.distanceTo(new Vector3(...center)), (camera as PerspectiveCamera).fov ?? 42, viewHeight,
  );

  /** The handle being dragged ("X", "XY", "XYZ", ...); three types it as private. */
  const dragAxis = () => (controls as unknown as { axis: string | null } | null)?.axis ?? null;

  const syncTransform = () => {
    if (!dragging.current) return;
    const targets = shiftHeld.current || !snapTargets?.length ? null : snapTargets;
    const pixel = pixelsAt(box.center);
    let mark: { point: Vec3; size: number } | null = null;
    if (globalScaling) {
      let dimensions = globallyScaledDimensions(
        scaleStart.current.dimensions, scaleStart.current.rotationDeg,
        globalScaleRef.current.scale.toArray() as Vec3,
      );
      if (targets) {
        // Snap the box axes this world-axis stretch actually changed.
        const changed = [0, 1, 2].filter((index) => Math.abs(dimensions[index] - scaleStart.current.dimensions[index]) > 1e-9);
        const snap = snapScale({ ...scaleStart.current, dimensions }, targets, changed, SNAP_PX * pixel);
        if (snap) {
          dimensions = snap.dimensions;
          mark = { point: snap.point, size: SNAP_MARK_PX * pixel };
        }
      }
      setSnapMark(mark);
      onChange({ dimensions });
      return;
    }
    const object = objectRef.current;
    if (!object) return;
    unsnapped.current = { position: object.position.clone(), scale: object.scale.clone() };
    // Keep dimensions positive even when a scale handle crosses the origin.
    object.scale.set(...object.scale.toArray().map((value) => Math.max(0.05, Math.abs(value))) as Vec3);
    const rotation = new Euler().setFromQuaternion(object.quaternion, "XYZ");
    const rotationDeg = toDegrees(rotation.toArray().slice(0, 3) as Vec3);
    if (targets && mode !== "rotate") {
      const moving = { center: object.position.toArray() as Vec3, dimensions: object.scale.toArray() as Vec3, rotationDeg };
      if (mode === "translate") {
        const snap = snapTranslate(moving, targets, dragBasis(dragAxis(), space, rotationDeg), SNAP_PX * pixel);
        if (snap) {
          object.position.set(...snap.center);
          mark = { point: snap.point, size: SNAP_MARK_PX * pixel };
        }
      } else {
        const snap = snapScale(moving, targets, scaleAxes(dragAxis()), SNAP_PX * pixel);
        if (snap) {
          object.scale.set(...snap.dimensions);
          mark = { point: snap.point, size: SNAP_MARK_PX * pixel };
        }
      }
    }
    setSnapMark(mark);
    onChange({
      center: object.position.toArray() as Vec3,
      dimensions: object.scale.toArray() as Vec3,
      rotationDeg,
    });
  };
  const syncRef = useRef(syncTransform);
  syncRef.current = syncTransform;

  // Shift suspends snapping for as long as it is held, mid-drag included.
  useEffect(() => {
    if (!selected || locked) return;
    const resnap = (held: boolean) => {
      if (held === shiftHeld.current) return;
      shiftHeld.current = held;
      if (!dragging.current) return;
      const object = objectRef.current;
      if (unsnapped.current && object) {
        object.position.copy(unsnapped.current.position);
        object.scale.copy(unsnapped.current.scale);
      }
      syncRef.current();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Shift") resnap(event.type === "keydown"); };
    // Pointer events carry the modifier too, which covers a Shift pressed while the page lacked focus.
    const onPointer = (event: PointerEvent) => { shiftHeld.current = event.shiftKey; };
    const onBlur = () => resnap(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("pointermove", onPointer, true);
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("pointermove", onPointer, true);
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [selected, locked]);

  const geometry = (
    <group
      ref={objectRef}
      name={box.label}
      position={box.center}
      rotation={toRadians(box.rotationDeg)}
      scale={box.dimensions}
    >
      {/* Translucent proxies throw no shadow: a model's lamp sits inside its own box. */}
      <mesh receiveShadow>
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial
          color={box.color}
          transparent
          opacity={selected ? 0.3 : box.draft || dimmed ? 0.06 : 0.1}
          roughness={0.64}
          metalness={0.08}
          side={DoubleSide}
          depthWrite={false}
        />
        {selected ? <SelectionOutline color={box.color} lightBackground={lightBackground} /> : box.draft ? null : (
          <Edges
            scale={1.002}
            threshold={15}
            color={box.color}
            transparent
            opacity={dimmed ? 0.5 : 1}
            renderOrder={2}
          />
        )}
      </mesh>
    </group>
  );

  return (
    <>
      {geometry}
      {box.draft ? <DraftOutline box={box} /> : null}
      <group ref={globalScaleRef} position={box.center} />
      {selected && !locked && (
        <TransformControls
          ref={setControls}
          object={globalScaling ? globalScaleRef : objectRef}
          mode={mode}
          space={space}
          size={1.35}
          onMouseDown={() => {
            dragging.current = true;
            scaleStart.current = box;
            onDragStart();
          }}
          onObjectChange={syncTransform}
          onMouseUp={() => {
            syncTransform();
            dragging.current = false;
            unsnapped.current = null;
            setSnapMark(null);
            globalScaleRef.current.scale.set(1, 1, 1);
            onDragEnd();
          }}
        />
      )}
      {snapMark ? (
        <mesh position={snapMark.point} raycast={noRaycast} renderOrder={13}>
          <sphereGeometry args={[snapMark.size, 16, 12]} />
          <meshBasicMaterial color={SNAP_MARK_COLOR} depthTest={false} transparent />
        </mesh>
      ) : null}

      {showLabel ? (
        <Html
          position={[box.center[0], box.center[1], box.center[2] + box.dimensions[2] / 2 + 0.2]}
          center
          // drei stacks tags by depth within this range; the selected one sits above them all.
          zIndexRange={selected ? [LABEL_TOP_Z, LABEL_TOP_Z] : [LABEL_TOP_Z - 1, 0]}
          style={{ pointerEvents: "none" }}
        >
          <div className={`scene-label ${selected ? "is-selected" : ""} ${box.draft ? "is-draft" : ""}`}>
            <span style={{ backgroundColor: box.color }} />
            {box.label || "unlabeled part"}
            {box.draft && !locked ? (
              <button type="button" className="scene-label-accept" title="Accept this draft" aria-label={`Accept draft box ${box.label}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => { event.stopPropagation(); onAccept(); }}>
                <Check size={11} strokeWidth={3} />
              </button>
            ) : null}
          </div>
        </Html>
      ) : null}
    </>
  );
}

const NO_BOXES: SemanticBox[] = [];

/**
 * Selection by click, for the whole viewport at once rather than per box. R3F
 * hands a click to the nearest face, which for a box nested in another is
 * always the outer one; `state/boxPicking.ts` decides instead. A press that
 * moves — an orbit or a pan — or that ends a gizmo drag selects nothing, and a
 * click on nothing reports null.
 */
function ClickPicker({ boxes, dragging, onPick }: {
  boxes: SemanticBox[];
  dragging: RefObject<boolean>;
  onPick: (id: string | null) => void;
}) {
  const gl = useThree((state) => state.gl);
  const camera = useThree((state) => state.camera);
  // Read at click time, so the listeners stay put across renders.
  const latest = useRef({ boxes, camera, onPick });
  latest.current = { boxes, camera, onPick };
  const last = useRef<LastPick | null>(null);

  useEffect(() => {
    const element = gl.domElement;
    let down: ScreenPoint | null = null;
    const onDown = (event: PointerEvent) => {
      down = event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
    };
    const onClick = (event: MouseEvent) => {
      if (!down || dragging.current) return;
      if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > SAME_SPOT_PX) return;
      const rect = element.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const { boxes, camera, onPick } = latest.current;
      const id = choosePick(pickCandidates(boxes, camera, rect, at), at, last.current);
      last.current = id ? { at, id } : null;
      onPick(id);
    };
    element.addEventListener("pointerdown", onDown);
    element.addEventListener("click", onClick);
    return () => {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("click", onClick);
    };
  }, [gl, dragging]);

  return null;
}

/**
 * Load the model outside the render tree. A suspending loader inside `Canvas`
 * pauses R3F's render loop, which blanks the whole viewport — boxes, grid and
 * all — until the file arrives; here the scene keeps drawing and the model
 * simply appears when it is ready.
 */
function useProducedModel(url: string | null) {
  const [model, setModel] = useState<{ scene: Object3D; lights: Light[] } | null>(null);

  useEffect(() => {
    if (!url) {
      setModel(null);
      return;
    }
    let current = true;
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (!current) return;
        setModel({ scene: gltf.scene, lights: adaptModelLights(gltf.scene, gltf.asset?.generator) });
      },
      undefined,
      (error) => {
        if (current) setModel(null);
        console.error(`Could not load ${url}`, error);
      },
    );
    return () => { current = false; };
  }, [url]);

  return model;
}

/**
 * Apply the chosen tone curve to the renderer.
 *
 * The trap is that three bakes the tone mapping into each material's compiled
 * shader, so assigning `gl.toneMapping` alone changes nothing already on screen
 * — the scene keeps drawing with the curve it was compiled against. Every
 * material has to be marked for recompilation, the produced model's included,
 * which is why this traverses rather than relying on the renderer alone.
 */
function ToneCurve({ transform }: { transform: ViewTransform }) {
  const gl = useThree((state) => state.gl);
  const scene = useThree((state) => state.scene);

  useEffect(() => {
    gl.toneMapping = toneMappingFor(transform);
    scene.traverse((object) => {
      const material = (object as Mesh).material;
      if (!material) return;
      for (const entry of Array.isArray(material) ? material : [material]) entry.needsUpdate = true;
    });
  }, [gl, scene, transform]);

  return null;
}

/** The view the camera starts in, and returns to whenever the scene is framed. */
const DEFAULT_TARGET: Vec3 = [0.65, 0, 1.3];
const DEFAULT_CAMERA: Vec3 = [7.5, -8.5, 6.5];
const DEFAULT_DIRECTION = new Vector3(...DEFAULT_CAMERA).sub(new Vector3(...DEFAULT_TARGET));
const DEFAULT_SCALE = viewScaleFor(DEFAULT_DIRECTION.length());

/** How close OrbitControls lets the camera come; zooming out has no limit. */
const MIN_DISTANCE = 1.2;

/** What `controls` is, structurally, once OrbitControls has claimed the default. */
interface CameraControls {
  target: Vector3;
  update: () => void;
}

/** The grid's uniforms that `ScaleWithDistance` drives; drei passes them straight through. */
interface GridUniforms {
  fadeDistance: { value: number };
  cellSize: { value: number };
  sectionSize: { value: number };
}

/**
 * Keep the clip planes, fog and grid in proportion to how far out the camera is,
 * whether it got there by framing or by scrolling. Written straight into three
 * each frame rather than through React state, so zooming re-renders nothing.
 */
function ScaleWithDistance({ grid }: { grid: RefObject<Mesh | null> }) {
  const last = useRef(-1);
  useFrame(({ camera, controls, scene }) => {
    const target = (controls as CameraControls | null)?.target;
    const distance = target ? camera.position.distanceTo(target) : camera.position.length();
    if (Math.abs(distance - last.current) < distance * 1e-4) return;
    last.current = distance;

    const scale = viewScaleFor(distance);
    const perspective = camera as PerspectiveCamera;
    perspective.near = scale.near;
    perspective.far = scale.far;
    perspective.updateProjectionMatrix();
    const fog = scene.fog as Fog | null;
    if (fog) {
      fog.near = scale.fogNear;
      fog.far = scale.fogFar;
    }
    const uniforms = (grid.current?.material as unknown as { uniforms?: GridUniforms } | undefined)?.uniforms;
    if (uniforms) {
      uniforms.fadeDistance.value = scale.gridFade;
      uniforms.sectionSize.value = scale.gridSection;
      uniforms.cellSize.value = scale.gridSection / 4;
    }
  });
  return null;
}

/**
 * Frames everything the viewport is showing each time `revision` changes, which
 * is what the toolbar's Frame all button bumps. The camera returns to its
 * canonical orientation and backs off far enough to fit the content — the boxes
 * wherever they have been moved to, and the produced model at whatever size it
 * came out. Revision 0 is the initial mount, which keeps the starting view.
 */
function FrameOnDemand({ revision, boxes, display, model }: {
  revision: number;
  boxes: SemanticBox[];
  display: SceneDisplay;
  model: Object3D | null;
}) {
  const camera = useThree((state) => state.camera) as PerspectiveCamera;
  const controls = useThree((state) => state.controls) as CameraControls | null;
  const size = useThree((state) => state.size);

  // Only a new revision frames; the scene changing under a settled camera does not.
  const framed = useRef(revision);
  useEffect(() => {
    if (revision === framed.current) return;
    framed.current = revision;

    const bounds = display === "model" ? null : boundsOfBoxes(boxes);
    const whole = bounds ?? new Box3();
    if (model && display !== "boxes") whole.union(new Box3().setFromObject(model));
    if (whole.isEmpty()) return;

    const framing = framingFor(whole, {
      fovDeg: camera.fov,
      aspect: size.width / Math.max(size.height, 1),
      direction: DEFAULT_DIRECTION.toArray() as Vec3,
      minDistance: MIN_DISTANCE,
    });

    camera.position.set(...framing.position);
    camera.updateProjectionMatrix();
    if (controls) {
      controls.target.set(...framing.target);
      controls.update();
    } else {
      camera.lookAt(new Vector3(...framing.target));
    }
  }, [revision, boxes, display, model, camera, controls, size]);

  return null;
}

export function SceneEditor({
  boxes,
  display,
  showLabels,
  modelUrl,
  selectedId,
  mode,
  space,
  locked,
  snapping,
  viewRevision,
  mirrorPreview,
  mirrorPivotId,
  backgroundColor,
  viewTransform,
  lighting,
  onModelLit,
  onDragStart,
  onDragEnd,
  onSelect,
  onChange,
  onAccept,
  onCameraEnd,
}: SceneEditorProps) {
  const dragging = useRef(false);
  const orbit = useRef<ComponentRef<typeof OrbitControls>>(null);
  const orbitStart = useRef("");
  const cameraPose = (): CameraPose | null => {
    const controls = orbit.current;
    return controls ? { position: roundVec(controls.object.position), target: roundVec(controls.target) } : null;
  };
  const model = useProducedModel(display === "boxes" ? null : modelUrl);
  const modelLit = !!model?.lights.length;
  // Under Model the studio rig drops to fill and its sun goes out: the model says where light comes from.
  const modelLighting = modelLit && lighting === "model";
  const fill = modelLighting ? MODEL_LIGHTING_FILL : 1;
  useEffect(() => { onModelLit(modelLit); }, [modelLit, onModelLit]);
  useEffect(() => {
    model?.lights.forEach((light) => { light.visible = modelLighting; });
  }, [model, modelLighting]);
  const grid = useRef<Mesh>(null);
  const background = new Color(backgroundColor);
  const lightBackground = background.r * 0.2126 + background.g * 0.7152 + background.b * 0.0722 > 0.35;
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      // The input strip below can be resized, which changes this panel's
      // height; measuring from offsetSize without debounce keeps the canvas from
      // latching onto a stale size and rendering nothing.
      resize={{ offsetSize: true, debounce: 0, scroll: false }}
      camera={{ position: DEFAULT_CAMERA, fov: 42, near: DEFAULT_SCALE.near, far: DEFAULT_SCALE.far }}
      onCreated={({ camera }) => camera.up.set(0, 0, 1)}
    >
      <ToneCurve transform={viewTransform} />
      <color attach="background" args={[backgroundColor]} />
      <fog
        attach="fog"
        args={[backgroundColor, DEFAULT_SCALE.fogNear, DEFAULT_SCALE.fogFar]}
      />
      <ambientLight intensity={0.95 * fill} />
      <hemisphereLight args={["#cbd7d8", "#2d2921", 1.15 * fill]} />
      <directionalLight
        visible={!modelLighting}
        castShadow
        position={[7, -5, 11]}
        intensity={2.1}
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
      />
      {/* Sizes and fade here are the starting view's; ScaleWithDistance owns them after. */}
      <Grid
        ref={grid}
        args={[40, 40]}
        rotation={[Math.PI / 2, 0, 0]}
        cellSize={DEFAULT_SCALE.gridSection / 4}
        cellThickness={0.55}
        cellColor={lightBackground ? "#b5bec3" : "#465255"}
        sectionSize={DEFAULT_SCALE.gridSection}
        sectionThickness={0.9}
        sectionColor={lightBackground ? "#88969e" : "#69787c"}
        fadeDistance={DEFAULT_SCALE.gridFade}
        fadeStrength={1.2}
        infiniteGrid
      />

      {/* glTF is Y-up and this scene is Blender's Z-up, hence the quarter turn. */}
      {model && display !== "boxes" ? (
        <primitive object={model.scene} rotation={[Math.PI / 2, 0, 0]} />
      ) : null}

      {display === "model" ? null : boxes.map((box) => (
        <Obb
          key={box.id}
          box={box}
          selected={box.id === selectedId}
          dimmed={selectedId !== null && box.id !== selectedId && box.id !== mirrorPivotId}
          locked={locked}
          mode={mode}
          space={space}
          lightBackground={lightBackground}
          showLabel={showLabels}
          snapTargets={snapping && box.id === selectedId ? boxes.filter((other) => other.id !== box.id) : null}
          onDragStart={() => { dragging.current = true; onDragStart(); }}
          onDragEnd={() => {
            onDragEnd();
            // Ignore the click generated by releasing a gizmo drag.
            requestAnimationFrame(() => { dragging.current = false; });
          }}
          onChange={(patch) => onChange(box.id, patch)}
          onAccept={() => onAccept(box.id)}
        />
      ))}

      {mirrorPreview && display !== "model" ? <MirrorGhost preview={mirrorPreview} /> : null}
      <ClickPicker boxes={display === "model" ? NO_BOXES : boxes} dragging={dragging} onPick={onSelect} />

      <OrbitControls
        ref={orbit}
        makeDefault
        onStart={() => { orbitStart.current = JSON.stringify(cameraPose()); }}
        onEnd={() => {
          const pose = cameraPose();
          if (pose && onCameraEnd && JSON.stringify(pose) !== orbitStart.current) onCameraEnd(pose);
        }}
        target={DEFAULT_TARGET}
        enableDamping
        dampingFactor={0.08}
        minDistance={MIN_DISTANCE}
        maxDistance={Infinity}
        screenSpacePanning
      />
      <ScaleWithDistance grid={grid} />
      <FrameOnDemand
        revision={viewRevision}
        boxes={boxes}
        display={display}
        model={model?.scene ?? null}
      />
      <GizmoHelper alignment="bottom-right" margin={[76, 74]}>
        <GizmoViewport
          axisColors={[...AXIS_COLORS]}
          labelColor="#e8eeee"
        />
      </GizmoHelper>
    </Canvas>
  );
}
