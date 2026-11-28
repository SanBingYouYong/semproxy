import { Box, ImageIcon, ImagePlus, Lock, MoveHorizontal, X } from "lucide-react";
import { type DragEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ReferenceImage } from "../types";

export interface RenderImage {
  path: string;
  url: string;
  modifiedAt: string;
}

interface InputStripProps {
  prompt: string;
  onPrompt: (value: string) => void;
  images: ReferenceImage[];
  onAddImages: (files: FileList | File[]) => void;
  onRemoveImage: (id: string) => void;
  onImageNote: (id: string, description: string) => void;
  dropError: string;
  /** While a turn runs the inputs are read-only. */
  locked: boolean;
  mode: "inputs" | "renders";
  onMode: (mode: "inputs" | "renders") => void;
  renders: RenderImage[];
  height: number;
  onHeight: (height: number) => void;
  briefWidth: number;
  onBriefWidth: (width: number) => void;
}

/** Drag a handle and report the pointer's travel, clamped by the caller. */
function useDrag(onMove: (dx: number, dy: number) => void) {
  return (event: ReactPointerEvent<HTMLElement>) => {
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY };
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => onMove(next.clientX - start.x, next.clientY - start.y);
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };
}

export function InputStrip({
  prompt, onPrompt, images, onAddImages, onRemoveImage, onImageNote, dropError, locked,
  mode, onMode, renders, height, onHeight, briefWidth, onBriefWidth,
}: InputStripProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<RenderImage | null>(null);
  const heightAtDrag = useRef(height);
  const widthAtDrag = useRef(briefWidth);
  const startHeightDrag = useDrag((_, dy) => onHeight(heightAtDrag.current - dy));
  const startWidthDrag = useDrag((dx) => onBriefWidth(widthAtDrag.current + dx));

  // Pasting adds images only while the pointer is over the image cards, so a
  // paste anywhere else keeps its usual meaning.
  const cardsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!cardsRef.current?.matches(":hover") || locked || mode !== "inputs" || !event.clipboardData) return;
      const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
      if (!files.length) return;
      event.preventDefault();
      onAddImages(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  const onDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (!locked && mode === "inputs") onAddImages(event.dataTransfer.files);
  };

  return (
    <section className="input-strip" style={{ height }} aria-label="Brief and reference images">
      <div
        className="strip-resize"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the input strip"
        title="Drag to resize"
        onPointerDown={(event) => { heightAtDrag.current = height; startHeightDrag(event); }}
      />

      <div className="strip-brief" style={{ width: briefWidth }}>
        <div className="strip-heading">
          <label className="eyebrow" htmlFor="model-prompt">Modeling brief</label>
          {locked ? <span className="lock-note"><Lock size={11} /> locked</span> : null}
        </div>
        <textarea
          id="model-prompt"
          value={prompt}
          readOnly={locked}
          className={locked ? "is-locked" : ""}
          placeholder="Describe form, materials, proportions, and constraints…"
          onChange={(event) => onPrompt(event.target.value)}
        />
      </div>

      <div
        className="strip-divider"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the brief"
        title="Drag to resize"
        onPointerDown={(event) => { widthAtDrag.current = briefWidth; startWidthDrag(event); }}
      >
        <MoveHorizontal size={12} />
      </div>

      <div className="strip-cards" ref={cardsRef} onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
        <div className="strip-heading">
          {mode === "inputs" ? (
            <>
              <span className="eyebrow">Reference images</span>
              <span className="mono-note">{images.length} · PNG JPG WEBP</span>
            </>
          ) : (
            <>
              <span className="eyebrow is-accent">Agent renders</span>
              <span className="mono-note">{renders.length} · read only</span>
            </>
          )}
          {dropError && mode === "inputs" ? <span className="field-error">{dropError}</span> : null}
        </div>
        <div className="card-row">
          {mode === "inputs" ? (
            <>
              {images.map((image, index) => (
                <article className="image-card" key={image.id}>
                  <div className="image-thumb">
                    <img src={image.previewUrl} alt={`Reference ${index + 1}: ${image.file.name}`} />
                    {!locked ? (
                      <button type="button" className="image-remove" aria-label={`Remove ${image.file.name}`}
                        onClick={() => onRemoveImage(image.id)}>
                        <X size={13} />
                      </button>
                    ) : null}
                  </div>
                  <input
                    className="image-note"
                    value={image.description}
                    readOnly={locked}
                    placeholder="Add a note…"
                    title={image.file.name}
                    aria-label={`Note for ${image.file.name}`}
                    onChange={(event) => onImageNote(image.id, event.target.value)}
                  />
                </article>
              ))}
              {!locked ? (
                <button type="button" className="image-card add-card" onClick={() => fileInputRef.current?.click()}>
                  <span className="image-thumb"><ImagePlus size={20} /><span>Drop, paste, or browse</span></span>
                  <span className="image-note" />
                </button>
              ) : null}
              <input
                ref={fileInputRef}
                className="visually-hidden"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                onChange={(event) => {
                  if (event.target.files) onAddImages(event.target.files);
                  event.target.value = "";
                }}
              />
            </>
          ) : renders.length ? (
            renders.map((render) => (
              <button type="button" className="image-card render-card" key={render.path}
                title={render.path} onClick={() => setPreview(render)}>
                <span className="image-thumb"><img src={render.url} alt={render.path} /></span>
                <span className="render-name">{render.path}</span>
              </button>
            ))
          ) : (
            <p className="empty-note">The agent has not written any renders yet.</p>
          )}
        </div>
      </div>

      <div className="strip-switch" role="group" aria-label="Strip content">
        <button type="button" className={mode === "inputs" ? "is-active" : ""} aria-pressed={mode === "inputs"}
          onClick={() => onMode("inputs")}>
          <ImageIcon size={17} /> Inputs
        </button>
        <button type="button" className={mode === "renders" ? "is-active" : ""} aria-pressed={mode === "renders"}
          disabled={!renders.length} title={renders.length ? "Renders the agent wrote" : "Available once the agent writes renders"}
          onClick={() => onMode("renders")}>
          <Box size={17} /> Renders
        </button>
      </div>

      {preview ? createPortal(
        <div className="lightbox" role="dialog" aria-label={preview.path} onClick={() => setPreview(null)}>
          <figure onClick={(event) => event.stopPropagation()}>
            <img src={preview.url} alt={preview.path} />
            <figcaption>
              <span>{preview.path}</span>
              <button type="button" className="button" onClick={() => setPreview(null)}><X size={14} /> Close</button>
            </figcaption>
          </figure>
        </div>,
        document.body,
      ) : null}
    </section>
  );
}
