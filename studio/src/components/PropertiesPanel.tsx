import {
  Bookmark, Check, ChevronDown, Copy, Cuboid, LoaderCircle, Lock, MessageSquare, Play, Plus, RefreshCw, Trash2, WandSparkles,
} from "lucide-react";
import { useState } from "react";
import {
  AGENT_CLIS,
  MAX_RUN_TIMEOUT_MINUTES,
  MIN_RUN_TIMEOUT_MINUTES,
  clampRunTimeout,
} from "../../ui.config";
import { clockTitle } from "../state/sessionTitle";
import type { AgentCliStatus, AgentModel, SemanticBox, Vec3 } from "../types";
import { IconButton } from "./IconButton";
import { NumberField } from "./NumberField";

function formatTokens(count: number | null) {
  if (!count) return null;
  return count >= 1000 ? `${Math.round(count / 1000)}K` : `${count}`;
}

/** The short capability line under the model selector. */
function modelFacts(model: AgentModel) {
  const context = formatTokens(model.contextTokens);
  return [
    context ? `${context} context` : null,
    model.toolcall ? "tools" : null,
    model.attachment ? "images" : null,
    model.reasoning ? "reasoning" : null,
  ].filter(Boolean).join(" · ");
}

interface PropertiesPanelProps {
  boxes: SemanticBox[];
  selectedId: string | null;
  locked: boolean;
  /** Which turn holds the lock, for the banner. */
  lockNote: string;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onUpdate: (id: string, patch: Partial<SemanticBox>) => void;
  onBeginEdit: () => void;
  onEndEdit: () => void;
  /** Accept one draft box. */
  onAccept: (id: string) => void;

  /** What is open: the unlaunched draft, a box-drafting session, or a modeling session. */
  stage: "compose" | "drafting" | "modeling";
  /** What the next launch runs with; shown before launch and in a drafting
   *  session, where it is what Start modeling launches. */
  launchConfig: AgentConfigEditor;
  /** The open session's own config: its CLI is fixed, the rest applies from
   *  its next turn. Null before launch. */
  sessionConfig: AgentConfigEditor | null;
  detecting: boolean;
  detectError: string | null;
  onDetect: () => void;

  /** Why each launch is unavailable, or null when it can go. */
  modelHint: string | null;
  draftHint: string | null;
  /** Unaccepted drafts, which Start modeling accepts. */
  pendingDrafts: number;
  launching: boolean;
  onStartModeling: () => void;
  onDraftBoxes: () => void;
  savingTemplate: boolean;
  /** An empty name leaves the template shown by its timestamp. */
  onSaveTemplate: (name: string) => void;
  onOpenChat: () => void;
}

/** One agent config as the panel edits it. */
export interface AgentConfigEditor {
  cliId: string;
  /** Null when the CLI cannot change — a session keeps the one it was launched with. */
  onCli: ((id: string) => void) | null;
  status: AgentCliStatus | null;
  model: string | null;
  onModel: (id: string) => void;
  variant: string | null;
  onVariant: (variant: string | null) => void;
  timeoutMinutes: number;
  onTimeout: (minutes: number) => void;
}

/** CLI, effort, limit and model for one config. */
function AgentConfigFields({ config, disabled }: { config: AgentConfigEditor; disabled: boolean }) {
  const { cliId, onCli, status, model, onModel, variant, onVariant, timeoutMinutes, onTimeout } = config;
  const models = status?.models ?? [];
  const selectedModel = models.find((candidate) => candidate.id === model) ?? null;
  return (
    <>
      <div className="config-grid">
        <label className="text-field">
          <span>CLI</span>
          <select value={cliId} disabled={!onCli} title={onCli ? undefined : "A session keeps the CLI it was launched with"}
            onChange={(event) => onCli?.(event.target.value)}>
            {AGENT_CLIS.map((cli) => <option key={cli.id} value={cli.id}>{cli.label}</option>)}
          </select>
        </label>
        <label className="text-field">
          <span>Effort</span>
          <select value={variant ?? ""} disabled={disabled || !selectedModel?.variants.length}
            title={selectedModel && !selectedModel.variants.length ? "This model has no effort levels" : undefined}
            onChange={(event) => onVariant(event.target.value || null)}>
            <option value="">CLI default</option>
            {selectedModel?.variants.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </label>
        <label className="text-field">
          <span>Limit (min)</span>
          <input
            type="number"
            min={MIN_RUN_TIMEOUT_MINUTES}
            max={MAX_RUN_TIMEOUT_MINUTES}
            step={10}
            value={timeoutMinutes}
            disabled={disabled}
            title="Each turn is stopped after this long; interrupting is always available sooner"
            // Half-typed and out-of-range values are held off until blur, so
            // the field never sits on a limit the launcher would reject.
            onChange={(event) => {
              const next = Number.parseInt(event.target.value, 10);
              if (Number.isFinite(next)) onTimeout(next);
            }}
            onBlur={(event) => onTimeout(clampRunTimeout(event.target.value))}
          />
        </label>
      </div>
      {models.length ? (
        <label className="text-field">
          <span>Model</span>
          <select aria-label="Agent model" value={model ?? ""} disabled={disabled} onChange={(event) => onModel(event.target.value)}>
            {model && !selectedModel ? <option value={model}>{model} — not offered now</option> : null}
            {[...new Set(models.map((candidate) => candidate.provider))].map((provider) => (
              <optgroup key={provider} label={provider}>
                {models.filter((candidate) => candidate.provider === provider).map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>{candidate.name} — {candidate.id}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      ) : null}
      {selectedModel ? <small className="field-hint">{modelFacts(selectedModel)}</small> : null}
      {status && !status.models.length ? <small className="field-hint">{status.note}</small> : null}
    </>
  );
}

/** One line standing in for a folded config: CLI, model, effort and limit. */
function configSummary({ cliId, model, variant, timeoutMinutes }: AgentConfigEditor) {
  const cli = AGENT_CLIS.find((candidate) => candidate.id === cliId)?.label ?? cliId;
  return [cli, model ?? "default model", variant ?? "default effort", `${timeoutMinutes} min`].join(" · ");
}

const FOLD_KEY = "proxy-studio-config-folded";

function readFolded() {
  try { return localStorage.getItem(FOLD_KEY) !== "0"; } catch { return true; }
}

/** A config section's title, which folds the section away and back. */
function FoldHeading({ title, folded, onToggle }: { title: string; folded: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="eyebrow fold-toggle" aria-expanded={!folded}
      title={folded ? "Show the config" : "Fold the config away"} onClick={onToggle}>
      <ChevronDown size={13} className={folded ? "is-folded" : ""} />
      {title}
    </button>
  );
}

interface VectorEditorProps {
  label: string;
  suffix: string;
  values: Vec3;
  min?: number;
  step?: number;
  disabled: boolean;
  onChange: (axis: number, value: number) => void;
}

function VectorEditor({ label, suffix, values, min, step, disabled, onChange }: VectorEditorProps) {
  return (
    <fieldset className="vector-fieldset" disabled={disabled}>
      <legend>{label} <span>{suffix}</span></legend>
      <div className="vector-grid">
        {(["X", "Y", "Z"] as const).map((axis, index) => (
          <NumberField key={axis} label={axis} value={values[index]} step={step} min={min}
            onChange={(value) => onChange(index, value)} />
        ))}
      </div>
    </fieldset>
  );
}

export function PropertiesPanel(props: PropertiesPanelProps) {
  const {
    boxes, selectedId, locked, lockNote, onSelect, onAdd, onDuplicate, onRemove, onUpdate, onBeginEdit, onEndEdit, onAccept,
    stage, launchConfig, sessionConfig, detecting, detectError, onDetect, modelHint, draftHint, pendingDrafts, launching,
    onStartModeling, onDraftBoxes, savingTemplate, onSaveTemplate, onOpenChat,
  } = props;
  const selectedBox = boxes.find((box) => box.id === selectedId) ?? null;
  const redetect = (
    <IconButton
      label="Re-detect models"
      icon={detecting ? <LoaderCircle className="spin" size={13} /> : <RefreshCw size={13} />}
      disabled={detecting}
      onClick={onDetect}
    />
  );
  /** Whether the launch and session configs are folded down to a summary line; remembered. */
  const [folded, setFolded] = useState(readFolded);
  function toggleFolded() {
    setFolded((value) => {
      try { localStorage.setItem(FOLD_KEY, value ? "0" : "1"); } catch { /* a convenience only */ }
      return !value;
    });
  }
  /** The template name being typed; null while the field is closed. */
  const [naming, setNaming] = useState<string | null>(null);

  function saveTemplate() {
    if (naming === null) return;
    onSaveTemplate(naming.trim());
    setNaming(null);
  }

  function updateVector(field: "center" | "dimensions" | "rotationDeg", axis: number, value: number) {
    if (!selectedBox) return;
    const vector = [...selectedBox[field]] as Vec3;
    vector[axis] = value;
    onUpdate(selectedBox.id, { [field]: vector });
  }

  return (
    <div className="properties">
      {locked ? (
        <div className="lock-banner">
          <Lock size={14} />
          <span>Inputs are locked while {lockNote} runs. They unlock when it ends or you interrupt it; edits then go out with your next message.</span>
        </div>
      ) : null}

      <section className="box-section">
        <div className="section-row">
          <span className="eyebrow">Boxes · {boxes.length}</span>
          <button type="button" className="button is-small" onClick={onAdd} disabled={locked}>
            <Plus size={13} /> Add box
          </button>
        </div>
        <div className="box-list" role="list" aria-label="Semantic boxes">
          {boxes.map((box, index) => (
            <div key={box.id} role="listitem"
              className={`box-row ${box.id === selectedId ? "is-selected" : ""} ${box.draft ? "is-draft" : ""}`}>
              <button type="button" className="box-row-main" onClick={() => onSelect(box.id)}>
                <span className="box-index">{String(index + 1).padStart(2, "0")}</span>
                <span className="box-color" style={{ backgroundColor: box.color }} />
                <span className="box-label">{box.label || "Unlabeled part"}</span>
                {box.draft ? <span className="draft-tag">draft</span> : null}
              </button>
              {box.draft && !locked ? (
                <button type="button" className="box-accept" aria-label={`Accept draft box ${box.label}`} title="Accept this draft"
                  onClick={() => onAccept(box.id)}>
                  <Check size={13} />
                </button>
              ) : null}
              {box.id === selectedId && !locked ? (
                <span className="box-row-actions">
                  <button type="button" aria-label="Duplicate box" title="Duplicate (⌘/Ctrl+D)" onClick={onDuplicate}><Copy size={13} /></button>
                  <button type="button" aria-label="Delete box" title="Delete" className="danger" onClick={onRemove}><Trash2 size={13} /></button>
                </span>
              ) : <Cuboid size={13} className="box-row-icon" />}
            </div>
          ))}
          {!boxes.length ? <p className="empty-note">Add a box to begin defining the scene.</p> : null}
        </div>
      </section>

      <section className="inspector">
        {selectedBox ? (
          <div
            className={`inspector-form ${locked ? "is-locked" : ""}`}
            onFocusCapture={(event) => { if (event.target instanceof HTMLInputElement) onBeginEdit(); }}
            onBlurCapture={(event) => { if (event.target instanceof HTMLInputElement) onEndEdit(); }}
          >
            <div className="inline-field-row">
              <label className="text-field grow">
                <span>Name</span>
                <input value={selectedBox.label} disabled={locked}
                  onChange={(event) => onUpdate(selectedBox.id, { label: event.target.value })} />
              </label>
              <label className="color-field">
                <span>Color</span>
                <input type="color" value={selectedBox.color} disabled={locked}
                  onChange={(event) => onUpdate(selectedBox.id, { color: event.target.value })} />
              </label>
            </div>
            <label className="text-field">
              <span>Description</span>
              <input value={selectedBox.description} disabled={locked} placeholder="Function, relation, or shape cue"
                onChange={(event) => onUpdate(selectedBox.id, { description: event.target.value })} />
            </label>
            <VectorEditor label="Position" suffix="m" values={selectedBox.center} disabled={locked}
              onChange={(axis, value) => updateVector("center", axis, value)} />
            <VectorEditor label="Dimensions" suffix="m" values={selectedBox.dimensions} min={0.05} disabled={locked}
              onChange={(axis, value) => updateVector("dimensions", axis, Math.max(0.05, value))} />
            <VectorEditor label="Rotation XYZ" suffix="°" step={1} values={selectedBox.rotationDeg} disabled={locked}
              onChange={(axis, value) => updateVector("rotationDeg", axis, value)} />
          </div>
        ) : boxes.length ? <p className="empty-note">Select a box to edit it.</p> : null}
      </section>

      {sessionConfig ? (
        <section className="launch-panel" aria-label="Session config">
          <div className="section-row">
            <FoldHeading title={stage === "drafting" ? "Drafting session config" : "Session config"}
              folded={folded} onToggle={toggleFolded} />
            {folded ? null : redetect}
          </div>
          {folded ? <small className="config-summary">{configSummary(sessionConfig)}</small> : (
            <>
              <AgentConfigFields config={sessionConfig} disabled={locked} />
              <small className="field-hint">The CLI is fixed once launched. Model, effort and limit apply from the next turn.</small>
            </>
          )}
          {detectError ? <p role="alert" className="field-error">{detectError}</p> : null}
          {stage === "modeling" ? (
            <button type="button" className="button" onClick={onOpenChat}>
              <MessageSquare size={14} /> Continue in chat
            </button>
          ) : null}
        </section>
      ) : null}

      <section className="launch-panel" aria-label="Launch config">
        {stage !== "modeling" ? (
          <>
            <div className="section-row">
              <FoldHeading title={stage === "drafting" ? "Launch config · for modeling" : "Launch config"}
                folded={folded} onToggle={toggleFolded} />
              {sessionConfig || folded ? null : redetect}
            </div>
            {folded ? <small className="config-summary">{configSummary(launchConfig)}</small> : (
              <>
                <AgentConfigFields config={launchConfig} disabled={false} />
                {stage === "drafting" ? (
                  <small className="field-hint">What Start modeling launches — any CLI. It does not change the drafting session.</small>
                ) : null}
              </>
            )}
            {!sessionConfig && detectError ? <p role="alert" className="field-error">{detectError}</p> : null}
          </>
        ) : null}

        {stage === "modeling" ? null : (
          <>
            <button type="button" className="primary-button" disabled={!!modelHint || launching} title={modelHint ?? undefined}
              onClick={onStartModeling}>
              {launching ? <LoaderCircle className="spin" size={15} /> : <Play size={15} />} Start modeling
            </button>
            {stage === "compose" ? (
              <button type="button" className="button" disabled={!!draftHint || launching} title={draftHint ?? undefined}
                onClick={onDraftBoxes}>
                <WandSparkles size={14} /> Draft boxes for me
              </button>
            ) : (
              <button type="button" className="button" onClick={onOpenChat}>
                <MessageSquare size={14} /> Continue drafting in chat
              </button>
            )}
            {pendingDrafts && !modelHint ? (
              <small className="field-hint">
                Start modeling accepts the {pendingDrafts} pending draft box{pendingDrafts === 1 ? "" : "es"} and launches a new session.
              </small>
            ) : null}
            {[...new Set([modelHint, stage === "compose" ? draftHint : null].filter(Boolean))].map((hint) => (
              <small key={hint} className="field-hint">{hint}</small>
            ))}
          </>
        )}
        {naming === null ? (
          <button type="button" className="button" disabled={savingTemplate} onClick={() => setNaming("")}
            title="Save the current inputs to templates/">
            {savingTemplate ? <LoaderCircle className="spin" size={14} /> : <Bookmark size={14} />} Save as template
          </button>
        ) : (
          <div className="template-name">
            <input
              autoFocus
              value={naming}
              aria-label="Template name"
              // The placeholder is the name it gets when left blank.
              placeholder={clockTitle(new Date())}
              onChange={(event) => setNaming(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") saveTemplate();
                if (event.key === "Escape") setNaming(null);
              }}
            />
            <button type="button" className="button is-warm" onClick={saveTemplate}>
              <Bookmark size={14} /> Save
            </button>
            <button type="button" className="button is-ghost" onClick={() => setNaming(null)}>Cancel</button>
          </div>
        )}
      </section>
    </div>
  );
}
