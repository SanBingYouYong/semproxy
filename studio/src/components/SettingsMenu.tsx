import { Check, Moon, Settings, Sun } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useRecording } from "../state/studyLog";
import { VIEW_TRANSFORMS, findViewTransform, type ViewTransform } from "../state/viewTransform";
import { SCENE_LIGHTINGS, findSceneLighting, type SceneLighting } from "../state/sceneLighting";
import { IconButton } from "./IconButton";

interface SettingsMenuProps {
  theme: "dark" | "light";
  onTheme: (theme: "dark" | "light") => void;
  backgroundColor: string;
  customBackground: boolean;
  onBackground: (color: string | null) => void;
  viewTransform: ViewTransform;
  onViewTransform: (transform: ViewTransform) => void;
  lighting: SceneLighting;
  onLighting: (lighting: SceneLighting) => void;
  /** True while a shown model carries lights of its own, the only time the choice matters. */
  modelLit: boolean;
  onRecordingStart: (participant: string) => void;
  onRecordingStop: () => void;
}

/** The gear in the top left corner, the display settings it opens, and study recording. */
export function SettingsMenu({
  theme, onTheme, backgroundColor, customBackground, onBackground,
  viewTransform, onViewTransform, lighting, onLighting, modelLit,
  onRecordingStart, onRecordingStop,
}: SettingsMenuProps) {
  const [open, setOpen] = useState(false);
  const [participant, setParticipant] = useState("");
  const { recording, error: recordingError } = useRecording();
  const ref = useRef<HTMLDivElement>(null);
  const backgroundId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div className="settings-menu" ref={ref}>
      <IconButton label="Settings" icon={<Settings size={16} />} active={open}
        aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)} />
      {open ? (
        <div className="settings-panel" role="dialog" aria-label="Settings">
          <div className="eyebrow">Display</div>

          <div className="settings-row">
            <span>Appearance</span>
            <div className="segmented" role="group" aria-label="Appearance">
              {(["dark", "light"] as const).map((value) => (
                <button key={value} type="button" className={theme === value ? "is-active" : ""}
                  aria-pressed={theme === value} onClick={() => onTheme(value)}>
                  {value === "dark" ? <Moon size={12} /> : <Sun size={12} />}
                  {value === "dark" ? "Dark" : "Light"}
                </button>
              ))}
            </div>
          </div>

          <div className="settings-row" title="Viewport background">
            <label htmlFor={backgroundId}>Background</label>
            <span className="settings-control">
              {customBackground ? (
                <button type="button" className="link-button" onClick={() => onBackground(null)}>Reset</button>
              ) : null}
              <span className="swatch-control">
                <input id={backgroundId} type="color" aria-label="Viewport background color" value={backgroundColor}
                  onInput={(event) => onBackground(event.currentTarget.value)} />
              </span>
            </span>
          </div>

          <label className="settings-row" title={findViewTransform(viewTransform)?.hint}>
            <span>Color tone</span>
            <span className="select-control">
              <select aria-label="Viewport view transform" value={viewTransform}
                onChange={(event) => onViewTransform(event.target.value as ViewTransform)}>
                {VIEW_TRANSFORMS.map((option) => (
                  <option key={option.id} value={option.id} title={option.hint}>{option.label}</option>
                ))}
              </select>
            </span>
          </label>

          <label className="settings-row"
            title={modelLit ? findSceneLighting(lighting)?.hint : "The shown model carries no lights of its own"}>
            <span>Lighting</span>
            <span className="select-control">
              <select aria-label="Viewport lighting" value={modelLit ? lighting : "studio"} disabled={!modelLit}
                onChange={(event) => onLighting(event.target.value as SceneLighting)}>
                {SCENE_LIGHTINGS.map((option) => (
                  <option key={option.id} value={option.id} title={option.hint}>{option.label}</option>
                ))}
              </select>
            </span>
          </label>
          {!modelLit ? <p className="settings-note">Lighting applies to a shown model that carries its own lights.</p> : null}

          <div className="eyebrow settings-section">Study</div>
          <label className="settings-row" title="Goes into the recording's file name">
            <span>Participant</span>
            <input className="settings-input" value={recording?.participant ?? participant} disabled={!!recording}
              placeholder="e.g. P07" maxLength={40} aria-label="Participant label"
              onChange={(event) => setParticipant(event.target.value)} />
          </label>
          <div className="settings-row">
            <span>Record interactions</span>
            <button type="button" className={`toggle ${recording ? "is-on" : ""}`} aria-pressed={!!recording}
              onClick={() => (recording ? onRecordingStop() : onRecordingStart(participant))}>
              <span className="toggle-box">{recording ? <Check size={11} strokeWidth={3} /> : null}</span>
              {recording ? "Recording" : "Off"}
            </button>
          </div>
          <p className="settings-note">
            {recording
              ? `${recording.name}.jsonl in output/user_study/ · since ${new Date(recording.startedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${recording.seq} events`
              : "Records every click, drag, scroll and key press — not the characters typed — with each edit and launch, to output/user_study/."}
          </p>
          {recordingError ? <p className="settings-note is-error">Not saving yet: {recordingError}. Retrying.</p> : null}
        </div>
      ) : null}
      {recording ? <span className="recording-dot" title="Recording interactions" /> : null}
    </div>
  );
}
