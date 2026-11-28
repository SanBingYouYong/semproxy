import { Check, Focus, Magnet, Move3d, Redo2, Rotate3d, Scale3d, Undo2 } from "lucide-react";
import type { OutputFile, TransformMode, TransformSpace } from "../types";
import { IconButton } from "./IconButton";
import { MirrorMenu, type MirrorMenuProps } from "./MirrorMenu";

interface ViewportToolbarProps {
  onResetCamera: () => void;
  showBoxes: boolean;
  /** Whether the boxes are actually on screen; their name tags go with them. */
  boxesShown: boolean;
  showLabels: boolean;
  onToggleLabels: () => void;
  showModel: boolean;
  /** False until the open session has a produced model to show. */
  modelAvailable: boolean;
  onToggleBoxes: () => void;
  onToggleModel: () => void;
  modelFiles: OutputFile[];
  modelPath: string | null;
  onModelPath: (path: string) => void;
  mode: TransformMode;
  onMode: (mode: TransformMode) => void;
  space: TransformSpace;
  onSpace: (space: TransformSpace) => void;
  /** Whether dragged boxes snap onto the other boxes. */
  snapping: boolean;
  onToggleSnapping: () => void;
  /** Editing is off while a turn runs; viewing stays on. */
  locked: boolean;
  dragging: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** The Mirror tool's state and handlers, less what the toolbar decides itself. */
  mirror: Omit<MirrorMenuProps, "disabled" | "title"> & { hasSelection: boolean };
}

function Toggle({ label, on, disabled, title, onClick }: {
  label: string; on: boolean; disabled?: boolean; title?: string; onClick: () => void;
}) {
  return (
    <button type="button" className={`toggle ${on ? "is-on" : ""}`} aria-pressed={on}
      disabled={disabled} title={title} onClick={onClick}>
      <span className="toggle-box">{on ? <Check size={11} strokeWidth={3} /> : null}</span>
      {label}
    </button>
  );
}

export function ViewportToolbar(props: ViewportToolbarProps) {
  const {
    onResetCamera, showBoxes, boxesShown, showLabels, onToggleLabels, showModel, modelAvailable, onToggleBoxes, onToggleModel,
    modelFiles, modelPath, onModelPath, mode, onMode, space, onSpace, snapping, onToggleSnapping, locked, dragging,
    canUndo, canRedo, onUndo, onRedo, mirror,
  } = props;
  const { hasSelection, ...mirrorMenu } = mirror;
  const editTitle = locked ? "Locked while a turn runs" : undefined;

  return (
    <div className="viewport-toolbar" role="toolbar" aria-label="Viewport">
      <IconButton label="Reset camera (frame all)" icon={<Focus size={17} />} onClick={onResetCamera} />
      <span className="toolbar-sep" />

      <Toggle label="Boxes" on={showBoxes} onClick={onToggleBoxes}
        title={showBoxes && !showModel ? "At least one of boxes and model stays shown" : "Show the proxy boxes"} />
      <Toggle label="Labels" on={showLabels && boxesShown} disabled={!boxesShown} onClick={onToggleLabels}
        title={boxesShown ? "Show each box's name tag" : "Name tags show with the boxes"} />
      <Toggle label="Model" on={showModel && modelAvailable} disabled={!modelAvailable} onClick={onToggleModel}
        title={modelAvailable ? "Show the produced model" : "No model delivered yet"} />
      {modelAvailable && modelFiles.length > 1 ? (
        <label className="select-control">
          <span className="visually-hidden">Model file</span>
          <select aria-label="Model file" value={modelPath ?? ""} onChange={(event) => onModelPath(event.target.value)}>
            {modelFiles.map((file) => <option key={file.path} value={file.path}>{file.path}</option>)}
          </select>
        </label>
      ) : null}
      <span className="toolbar-sep" />

      <div className="tool-group" aria-label="Transform mode" title={editTitle}>
        <IconButton label="Move (G)" hotkey="G" icon={<Move3d size={17} />} active={!locked && mode === "translate"}
          disabled={locked} onClick={() => onMode("translate")} />
        <IconButton label="Rotate (R)" hotkey="R" icon={<Rotate3d size={17} />} active={!locked && mode === "rotate"}
          disabled={locked} onClick={() => onMode("rotate")} />
        <IconButton label="Scale (S)" hotkey="S" icon={<Scale3d size={17} />} active={!locked && mode === "scale"}
          disabled={locked} onClick={() => onMode("scale")} />
      </div>
      <div className="segmented" role="group" aria-label="Manipulation space">
        {(["local", "world"] as const).map((value) => (
          <button key={value} type="button" className={space === value ? "is-active" : ""}
            aria-pressed={space === value} disabled={locked || dragging} onClick={() => onSpace(value)}>
            {value === "local" ? "Local" : "Global"}
          </button>
        ))}
      </div>
      <IconButton label={snapping ? "Snapping on: boxes snap to each other's corners, edges and faces (hold Shift to suspend)"
        : "Snapping off: snap boxes to each other's corners, edges and faces"}
        icon={<Magnet size={17} />} active={!locked && snapping} aria-pressed={snapping}
        disabled={locked} onClick={onToggleSnapping} />
      <span className="toolbar-sep" />
      <MirrorMenu {...mirrorMenu} disabled={locked || dragging || !hasSelection}
        title={editTitle ?? (hasSelection ? "Mirror the selected box (M)" : "Select a box to mirror")} />

      <span className="toolbar-spacer" />
      <IconButton label="Undo (⌘/Ctrl+Z)" icon={<Undo2 size={17} />} disabled={locked || dragging || !canUndo} onClick={onUndo} />
      <IconButton label="Redo (⌘/Ctrl+Shift+Z)" icon={<Redo2 size={17} />} disabled={locked || dragging || !canRedo} onClick={onRedo} />
    </div>
  );
}
