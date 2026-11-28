import { Bookmark, ChevronDown, Copy, Download, FolderOpen, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { folderButton } from "../state/hostFolders";
import { UI_SUBTITLE, UI_TITLE } from "../../ui.config";
import { STATUS_LABEL } from "../state/runReadout";
import { sessionTitle, timestampTitle } from "../state/sessionTitle";
import type { TemplateSummary, WorkspaceSummary } from "../types";

interface SessionSidebarProps {
  sessions: WorkspaceSummary[];
  /** The open session, or null while the draft is open. */
  selectedId: string | null;
  /** The session with a turn in progress, if any. */
  runningId: string | null;
  templates: TemplateSummary[] | null;
  onNew: () => void;
  onSelectDraft: () => void;
  onSelect: (id: string) => void;
  onOpenLoadMenu: () => void;
  onLoadTemplate: (id: string) => void;
  onOpenTemplatesFolder: () => void;
  /** Why the server cannot open folders here, greying their buttons; null when it can. */
  foldersUnavailable: string | null;
  onRenameTemplate: (id: string, title: string) => void;
  onDuplicateTemplate: (id: string) => void;
  onDiscardTemplate: (id: string) => void;
  onOpenFolder: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDiscard: (id: string) => void;
  /** The settings menu, opened from the corner above the session list. */
  settings: ReactNode;
}

function agentLine(session: WorkspaceSummary) {
  const { cliId, model, variant } = session.agent;
  return [session.task === "draft" ? "box draft" : null, cliId, model ?? "CLI default", variant].filter(Boolean).join(" · ");
}

/** The brief of the session under the pointer, shown beside the list. */
function HoverCard({ session, top }: { session: WorkspaceSummary; top: number }) {
  const turns = session.runs.length;
  return (
    <div className="session-hover" role="tooltip" style={{ top }}>
      <div className="session-hover-head">
        <span className="eyebrow">Brief</span>
        <span className="mono-note">{timestampTitle(session.id)} · {turns} turn{turns === 1 ? "" : "s"}</span>
      </div>
      <p>{session.brief || "No brief."}</p>
      <div className="chip-row">
        <span className="chip">{session.boxCount} box{session.boxCount === 1 ? "" : "es"}</span>
        {session.imageCount ? <span className="chip">{session.imageCount} image{session.imageCount === 1 ? "" : "s"}</span> : null}
        <span className="chip">{agentLine(session)}</span>
      </div>
    </div>
  );
}

export function SessionSidebar({
  sessions, selectedId, runningId, templates,
  onNew, onSelectDraft, onSelect, onOpenLoadMenu, onLoadTemplate, onOpenTemplatesFolder, foldersUnavailable,
  onRenameTemplate, onDuplicateTemplate, onDiscardTemplate, onOpenFolder, onRename, onDiscard, settings,
}: SessionSidebarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [hover, setHover] = useState<{ id: string; top: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null);
  const [renamingTemplate, setRenamingTemplate] = useState<{ id: string; title: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const hovered = hover ? sessions.find((session) => session.id === hover.id) : null;

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  function commitTemplateRename() {
    if (!renamingTemplate) return;
    onRenameTemplate(renamingTemplate.id, renamingTemplate.title);
    setRenamingTemplate(null);
  }

  function commitRename() {
    if (!renaming) return;
    onRename(renaming.id, renaming.title);
    setRenaming(null);
  }

  return (
    <aside className="sidebar" aria-label="Sessions">
      <div className="brand">
        {settings}
        <span className="brand-name">{UI_TITLE}</span>
        {UI_SUBTITLE ? <span className="brand-subtitle">{UI_SUBTITLE}</span> : null}
      </div>

      <div className="sidebar-actions" ref={menuRef}>
        <button type="button" className="button" onClick={onNew} title="Start a fresh draft">
          <Plus size={14} /> New
        </button>
        <button
          type="button"
          className={`button ${menuOpen ? "is-open" : ""}`}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          title="Start a draft from an input template"
          onClick={() => {
            if (!menuOpen) onOpenLoadMenu();
            setMenuOpen((open) => !open);
          }}
        >
          <Download size={14} /> Load <ChevronDown size={12} />
        </button>
        {menuOpen ? (
          <div className="load-menu" role="menu">
            <div className="eyebrow">Input templates</div>
            <div className="load-menu-list">
              {templates === null ? (
                <p className="empty-note"><LoaderCircle className="spin" size={13} /> Reading templates…</p>
              ) : templates.length ? (
                templates.map((template) => (
                  <div key={template.id} className="load-menu-item" role="none">
                    <button
                      type="button"
                      role="menuitem"
                      className="load-menu-main"
                      title={template.promptExcerpt}
                      onClick={() => { setMenuOpen(false); onLoadTemplate(template.id); }}
                    >
                      <span className="item-icon"><Bookmark size={13} /></span>
                      <span className="load-menu-text">
                        {renamingTemplate?.id === template.id
                          ? <strong className="is-hidden">{template.name ?? timestampTitle(template.id)}</strong>
                          : <strong>{template.name ?? timestampTitle(template.id)}</strong>}
                        <span className="load-menu-brief">{template.promptExcerpt || "No brief"}</span>
                        <span>
                          {template.boxCount} box{template.boxCount === 1 ? "" : "es"}
                          {template.imageCount ? ` · ${template.imageCount} image${template.imageCount === 1 ? "" : "s"}` : ""}
                          {template.name ? ` · ${timestampTitle(template.id)}` : ""}
                        </span>
                      </span>
                    </button>
                    {renamingTemplate?.id === template.id ? (
                      <input
                        className="load-menu-rename"
                        autoFocus
                        value={renamingTemplate.title}
                        placeholder={timestampTitle(template.id)}
                        aria-label="Template name"
                        onChange={(event) => setRenamingTemplate({ id: template.id, title: event.target.value })}
                        onBlur={commitTemplateRename}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") commitTemplateRename();
                          if (event.key === "Escape") setRenamingTemplate(null);
                        }}
                      />
                    ) : null}
                    <span className="session-actions">
                      <button type="button" aria-label="Rename template" title="Rename"
                        onClick={() => setRenamingTemplate({ id: template.id, title: template.name ?? "" })}>
                        <Pencil size={13} />
                      </button>
                      <button type="button" aria-label="Duplicate template" title="Duplicate"
                        onClick={() => onDuplicateTemplate(template.id)}>
                        <Copy size={13} />
                      </button>
                      <button type="button" aria-label="Delete template" title="Delete (moves to output/trash/)"
                        className="danger" onClick={() => onDiscardTemplate(template.id)}>
                        <Trash2 size={13} />
                      </button>
                    </span>
                  </div>
                ))
              ) : (
                <p className="empty-note">No templates yet — use Save as template.</p>
              )}
            </div>
            <button type="button"
              {...folderButton(foldersUnavailable, "Open templates folder",
                () => { setMenuOpen(false); onOpenTemplatesFolder(); }, "load-menu-footer")}>
              <FolderOpen size={14} /> Open templates folder
            </button>
          </div>
        ) : null}
      </div>

      <div className="sidebar-heading">
        <span className="eyebrow">Sessions</span>
        <span className="mono-note">{sessions.length}</span>
      </div>

      <div className="session-list" onMouseLeave={() => setHover(null)}>
        <button
          type="button"
          className={`session-row ${selectedId === null ? "is-selected" : ""}`}
          onClick={onSelectDraft}
        >
          <span className="status-dot is-draft" />
          <span className="session-text">
            <span className="session-title">New session</span>
            <span className="session-meta">Unlaunched · written to disk on launch</span>
          </span>
        </button>

        {sessions.map((session) => {
          const running = session.id === runningId;
          const latest = session.runs[0];
          const status = running ? "running" : latest?.status;
          return (
            <div
              key={session.id}
              className={`session-row ${session.id === selectedId ? "is-selected" : ""}`}
              onMouseEnter={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                setHover({ id: session.id, top: rect.top });
              }}
            >
              <button type="button" className="session-main" onClick={() => onSelect(session.id)}>
                <span className={`status-dot is-${status ?? "idle"}`} title={status ? STATUS_LABEL[status] : "Never run"} />
                <span className="session-text">
                  {renaming?.id === session.id ? null : (
                    <span className="session-title">{sessionTitle(session)}</span>
                  )}
                  <span className="session-meta">{agentLine(session)}</span>
                  {running ? <span className="session-meta is-running">Turn running</span> : null}
                </span>
              </button>
              {renaming?.id === session.id ? (
                <input
                  className="session-rename"
                  autoFocus
                  value={renaming.title}
                  placeholder={timestampTitle(session.id)}
                  aria-label="Session name"
                  onChange={(event) => setRenaming({ id: session.id, title: event.target.value })}
                  onBlur={commitRename}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitRename();
                    if (event.key === "Escape") setRenaming(null);
                  }}
                />
              ) : null}
              <span className="session-actions">
                <button type="button" aria-label="Rename session" title="Rename"
                  onClick={() => setRenaming({ id: session.id, title: session.title ?? "" })}>
                  <Pencil size={13} />
                </button>
                <button type="button" aria-label="Open workspace folder"
                  {...folderButton(foldersUnavailable, "Open workspace folder", () => onOpenFolder(session.id))}>
                  <FolderOpen size={13} />
                </button>
                <button type="button" aria-label="Discard session" title="Move to output/trash/"
                  className="danger" disabled={running} onClick={() => onDiscard(session.id)}>
                  <Trash2 size={13} />
                </button>
              </span>
            </div>
          );
        })}
      </div>

      {hovered && hover && !renaming ? <HoverCard session={hovered} top={hover.top} /> : null}
    </aside>
  );
}
