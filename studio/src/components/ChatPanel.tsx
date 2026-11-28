import {
  ArrowDown, ArrowUp, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, Clock, FileText, FolderOpen,
  Info, Lightbulb, LoaderCircle, MessageSquareText, Paperclip, Play, PlugZap, Square, Terminal, WandSparkles, X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { folderButton } from "../state/hostFolders";
import type { SessionTask } from "../../ui.config";
import { getJson, errorText } from "../client";
import {
  STATUS_LABEL, clockTime, compactTokens, duration, elapsedMillis, quietSpell, turnPhase,
} from "../state/runReadout";
import type { ContainerRuntime, RunFeedItem, RunView } from "../types";

export interface QueuedMessage {
  id: string;
  text: string;
  createdAt: number;
}

/** What a drafting session offers once its agent has had its turn. */
export interface DraftReview {
  /** Draft boxes not accepted yet. */
  pending: number;
  /** Problems reading the agent's bbox.json. */
  problems: string[];
  /** Why modeling cannot start, or null. */
  modelHint: string | null;
  launching: boolean;
  onAccept: () => void;
  onStartModeling: () => void;
}

interface ChatPanelProps {
  workspaceId: string;
  task: SessionTask;
  /** Present for a drafting session. */
  draftReview: DraftReview | null;
  /** Every turn of the session, oldest first. */
  turns: RunView[];
  /** False while the event stream is down; readouts are then last-known. */
  live: boolean;
  /** This session has a turn in progress. */
  busy: boolean;
  /** Another session's turn is running, so nothing can start here. */
  blockedBy: string | null;
  queue: QueuedMessage[];
  /** Input edits that will be announced with the next message. */
  pendingChanges: string[];
  sending: boolean;
  stopping: boolean;
  error: string | null;
  /** The unsent message, kept by the parent so it survives a switch to Properties. */
  text: string;
  onText: (text: string) => void;
  onSend: (text: string) => void;
  onInterrupt: () => void;
  onSendQueued: (id: string) => void;
  onRemoveQueued: (id: string) => void;
  onOpenFolder: (runId?: string) => void;
  /** Why the server cannot open folders here, greying their buttons; null when it can. */
  foldersUnavailable: string | null;
}

interface DetailView {
  title: string;
  at: number | null;
  kind: RunFeedItem["kind"] | "message";
  body: string | null;
  error?: string;
}

const ICONS = {
  tool: Terminal,
  reasoning: Lightbulb,
  text: MessageSquareText,
  error: CircleAlert,
  notice: Info,
  message: FileText,
} as const;

/** The brief a launch prompt carried: everything after the preamble's "Brief:" line. */
function briefOf(prompt: string) {
  const marker = prompt.indexOf("\nBrief:\n");
  const body = marker >= 0 ? prompt.slice(marker + 8) : prompt;
  return body.split(/\n\n(?:Sandbox|Shell) note:/)[0].trim();
}

function toolName(item: RunFeedItem) {
  if (item.kind !== "tool") {
    return { reasoning: "Reasoning", error: "Error", notice: "Notice", text: "Message" }[item.kind];
  }
  return item.text.split(" ")[0] || "Tool";
}

function toolSubject(item: RunFeedItem) {
  const dash = item.text.indexOf(" — ");
  return dash >= 0 ? item.text.slice(dash + 3) : item.text.split(" ").slice(1).join(" ");
}

function toolOutcome(item: RunFeedItem) {
  if (item.kind !== "tool") return null;
  const word = item.text.split(" — ")[0].split(" ").slice(1).join(" ");
  return word || null;
}

function agentLabel(turn: RunView) {
  const { model, variant } = turn.agent;
  return [model ?? "CLI default", variant].filter(Boolean).join(" · ");
}

function FeedRow({ item, onOpen }: { item: RunFeedItem; onOpen: () => void }) {
  if (item.kind === "text") {
    return (
      <button type="button" className="chat-say" onClick={onOpen} title="Open in full">
        {item.text}
      </button>
    );
  }
  const Icon = ICONS[item.kind];
  const outcome = toolOutcome(item);
  return (
    <button type="button" className={`chat-event is-${item.kind}`} onClick={onOpen} title="Open in full">
      <span className="chat-event-icon"><Icon size={13} /></span>
      <span className="chat-event-body">
        <span className="chat-event-title">
          {toolName(item)}
          {outcome ? <span className={`outcome ${/error|exit [1-9]|failed/.test(outcome) ? "is-bad" : ""}`}>{outcome}</span> : null}
        </span>
        <span className="chat-event-detail">{item.kind === "tool" ? toolSubject(item) : item.text}</span>
      </span>
      <span className="chat-time">{clockTime(item.at)}</span>
    </button>
  );
}

const changeCount = (changes: string[]) => `${changes.length} change${changes.length === 1 ? "" : "s"}`;

/**
 * The input edits the next message will announce. Accepting a whole draft can
 * list dozens, so it folds to one line and opens into a scrolling list.
 */
function ChangesAttachment({ changes }: { changes: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`composer-attachment${open ? " is-open" : ""}`}>
      <button type="button" className="composer-attachment-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}
        title={open ? "Hide the changes" : "Show every change"}>
        <Paperclip size={13} />
        <strong>Inputs updated</strong>
        <span className="composer-attachment-count">{changeCount(changes)}</span>
        {open ? null : <span className="composer-attachment-preview">{changes.join("; ")}</span>}
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open ? (
        <ul className="composer-attachment-list">
          {changes.map((change, index) => <li key={index}>{change}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

function TurnBubble({ turn, index, task, onOpen }: { turn: RunView; index: number; task: SessionTask; onOpen: () => void }) {
  const at = Date.parse(turn.startedAt);
  if (turn.turn.kind === "launch") {
    return (
      <button type="button" className="bubble is-inputs" onClick={onOpen} title="Open the full prompt">
        <span className="bubble-head">
          <span className="eyebrow">{index > 0 ? "Brief re-sent" : task === "draft" ? "Box draft requested" : "Inputs sent"}</span>
          <span className="chat-time">{clockTime(at)}</span>
        </span>
        <span className="bubble-brief">{briefOf(turn.prompt) || "(no brief)"}</span>
        <span className="chip-row">
          {task === "draft" ? <span className="chip is-warm">drafting boxes</span> : null}
          <span className="chip is-warm">{turn.agent.cliId}</span>
          <span className="chip is-warm">{agentLabel(turn)}</span>
        </span>
      </button>
    );
  }
  return (
    <button type="button" className="bubble" onClick={onOpen} title="Open the full message">
      <span className="bubble-head">
        <span className="eyebrow">You</span>
        <span className="chat-time">{clockTime(at)}</span>
      </span>
      {turn.turn.inputsChanged.length ? (
        <span className="bubble-attachment">
          <Paperclip size={12} />
          <span>Inputs updated ({changeCount(turn.turn.inputsChanged)}) · {turn.turn.inputsChanged.join("; ")}</span>
        </span>
      ) : null}
      <span className="bubble-text">{turn.turn.text || "Please continue with these corrections."}</span>
    </button>
  );
}

function TurnFooter({ turn, index, live }: { turn: RunView; index: number; live: boolean }) {
  const now = live ? turn.now : turn.updatedAt;
  if (turn.status === "running") {
    const phase = turnPhase(turn, now);
    const warn = quietSpell(turn, now)?.warn ?? false;
    return (
      <div className="turn-live">
        {live ? <LoaderCircle className="spin" size={13} /> : <PlugZap size={13} />}
        <span>{live ? "Running" : "Reconnecting"} · {duration(elapsedMillis(turn, now))}</span>
        <span className={`quiet ${warn ? "is-warn" : ""}`} title={phase.title}>{phase.label}</span>
      </div>
    );
  }
  const exit = turn.exitCode !== null ? ` · exit ${turn.exitCode}` : "";
  return (
    <div className={`turn-divider is-${turn.status}`}>
      <span>turn {index + 1} · {duration(elapsedMillis(turn, now))} · {STATUS_LABEL[turn.status].toLowerCase()}{exit}</span>
    </div>
  );
}

function InfoPanel({ turns, onOpenFolder, foldersUnavailable }: {
  turns: RunView[];
  onOpenFolder: (runId?: string) => void;
  foldersUnavailable: string | null;
}) {
  const last = turns.at(-1);
  if (!last) return null;
  const { stats } = last;
  const cells: Array<[string, string]> = [
    ["Wall", duration(elapsedMillis(last, last.now))],
    ["Status", STATUS_LABEL[last.status]],
    ["Steps", String(stats.steps)],
    ["Tools", String(stats.tools)],
    ["Errors", String(stats.errors)],
    ["Tool time", duration(stats.toolMillis)],
    ["Tokens in", compactTokens(stats.tokens.input)],
    ["Tokens out", compactTokens(stats.tokens.output)],
    ["Reasoning", compactTokens(stats.tokens.reasoning)],
    ["Cache read", compactTokens(stats.tokens.cacheRead)],
    ["Cost", stats.cost ? `$${stats.cost.toFixed(2)}` : "—"],
    ["Limit", `${last.timeoutMinutes}m`],
  ];
  const totals = turns.reduce((sum, turn) => ({
    wall: sum.wall + elapsedMillis(turn, turn.now),
    tools: sum.tools + turn.stats.tools,
    output: sum.output + turn.stats.tokens.output,
    cost: sum.cost + turn.stats.cost,
  }), { wall: 0, tools: 0, output: 0, cost: 0 });

  return (
    <div className="info-panel">
      <div className="section-row">
        <span className="eyebrow">Turn {turns.length}</span>
        <span className="mono-note">{last.agent.cliId} · {agentLabel(last)}</span>
      </div>
      <dl className="stat-grid">
        {cells.map(([label, value]) => (
          <div key={label} className="stat"><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      {turns.length > 1 ? (
        <p className="mono-note">
          Session · {turns.length} turns · {duration(totals.wall)} · {totals.tools} tools · {compactTokens(totals.output)} out
          {totals.cost ? ` · $${totals.cost.toFixed(2)}` : ""}
        </p>
      ) : null}
      {stats.lastError ? <p className="field-error">{stats.lastError}</p> : null}
      {last.runtime ? <ContainerNote runtime={last.runtime} running={last.status === "running"} /> : null}
      <div className="button-row">
        <button type="button" {...folderButton(foldersUnavailable, "Open the workspace folder", () => onOpenFolder(), "button is-small")}>
          <FolderOpen size={13} /> Workspace
        </button>
        <button type="button" {...folderButton(foldersUnavailable, "Open this turn's run folder", () => onOpenFolder(last.runId), "button is-small")}>
          <Terminal size={13} /> Run folder
        </button>
      </div>
    </div>
  );
}

/**
 * Where a container turn ran: the image it was pinned to and, while it runs,
 * the command that opens a shell beside the agent — the same files, the same
 * toolchain — copied on click.
 */
function ContainerNote({ runtime, running }: { runtime: ContainerRuntime; running: boolean }) {
  const shell = `podman exec -it ${runtime.container} bash`;
  const [copied, setCopied] = useState(false);
  return (
    <p className="mono-note" title={`${runtime.image}\n${runtime.imageId}`}>
      Container · {runtime.image.replace(/^localhost\//, "")} @ {runtime.imageId.replace(/^sha256:/, "").slice(0, 12)}
      {runtime.gpus ? ` · ${runtime.gpus.length ? `GPU ${runtime.gpus.join(",")}` : "CPU only"}` : ""}
      {running ? (
        <>
          {" · "}
          <button type="button" className="link-button" title={shell}
            onClick={() => void navigator.clipboard?.writeText(shell).then(() => setCopied(true))}>
            {copied ? "shell command copied" : "copy shell command"}
          </button>
        </>
      ) : null}
    </p>
  );
}

/** Under a drafting agent's last message: accept the draft, or go on to modeling. */
function DraftReviewCard({ review }: { review: DraftReview }) {
  const { pending, problems, modelHint, launching, onAccept, onStartModeling } = review;
  return (
    <div className="draft-review">
      <div className="draft-review-head">
        <WandSparkles size={14} />
        <strong>{pending ? `${pending} draft box${pending === 1 ? "" : "es"} to review` : "No drafts pending"}</strong>
      </div>
      <small className="field-hint">
        {pending
          ? "Dashed boxes are the agent's. Edit or delete them, accept them with the check on their tags, or reply to ask for changes."
          : "Every box is accepted. Reply to ask for more, or start modeling."}
      </small>
      {problems.map((problem) => <p key={problem} className="field-error">{problem}</p>)}
      <div className="button-row">
        <button type="button" className="button" disabled={!pending} onClick={onAccept}>
          <CheckCheck size={14} /> Accept drafts
        </button>
        <button type="button" className="primary-button" disabled={!!modelHint || launching} title={modelHint ?? undefined}
          onClick={onStartModeling}>
          {launching ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />} Start modeling
        </button>
      </div>
      <small className="field-hint">
        {modelHint ?? `Start modeling ${pending ? "accepts the drafts and " : ""}launches a new session with the launch config.`}
      </small>
    </div>
  );
}

export function ChatPanel({
  workspaceId, task, draftReview, turns, live, busy, blockedBy, queue, pendingChanges, sending, stopping, error,
  text, onText: setText, onSend, onInterrupt, onSendQueued, onRemoveQueued, onOpenFolder, foldersUnavailable,
}: ChatPanelProps) {
  const [infoOpen, setInfoOpen] = useState(false);
  const [detail, setDetail] = useState<DetailView | null>(null);
  const [pinned, setPinned] = useState(true);
  const listRef = useRef<HTMLDivElement>(null);
  const detailToken = useRef(0);
  const last = turns.at(-1);
  const itemCount = turns.reduce((sum, turn) => sum + turn.feed.length, 0) + queue.length;

  // Follow the bottom while the reader is there; leave them be once they scroll up.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && pinned) list.scrollTop = list.scrollHeight;
    // `busy` too: a turn ending adds the turn divider and, when drafting, the review card.
  }, [itemCount, pinned, detail, infoOpen, busy]);

  useEffect(() => { setDetail(null); setInfoOpen(false); }, [workspaceId]);

  async function openItem(turn: RunView, item: RunFeedItem) {
    const token = ++detailToken.current;
    const title = item.kind === "tool" ? `${toolName(item)} · ${toolSubject(item)}` : toolName(item);
    setDetail({ title, at: item.at, kind: item.kind, body: item.hasDetail ? null : item.text });
    if (!item.hasDetail) return;
    try {
      const full = await getJson<RunFeedItem>(`/api/runs/${turn.workspaceId}/${turn.runId}/feed/${item.seq}`);
      if (token === detailToken.current) setDetail((view) => view && { ...view, body: full.detail || full.text });
    } catch (failure) {
      if (token === detailToken.current) {
        setDetail((view) => view && { ...view, body: item.text, error: errorText(failure, "Could not load the full event") });
      }
    }
  }

  function openTurn(turn: RunView) {
    setDetail({
      title: turn.turn.kind === "launch" ? "Prompt sent at launch" : "Message sent",
      at: Date.parse(turn.startedAt),
      kind: "message",
      body: turn.prompt,
    });
  }

  function submit() {
    const message = text.trim();
    if (!message && !pendingChanges.length) return;
    if (blockedBy && !busy) return;
    onSend(message);
    setText("");
    setPinned(true);
  }

  const interruptMode = busy && !text.trim();
  const status = last?.status;

  return (
    <div className="chat">
      <button type="button" className="info-bar" aria-expanded={infoOpen} onClick={() => setInfoOpen((open) => !open)}>
        <Info size={14} />
        {last ? (
          <>
            <span className={`info-status is-${status}`}>
              <span className={`status-dot is-${status}`} />
              {busy ? `Turn ${turns.length}` : STATUS_LABEL[last.status]}
            </span>
            <span className="info-numbers">
              {busy
                ? `${duration(elapsedMillis(last, live ? last.now : last.updatedAt))} / ${last.timeoutMinutes}m · ${last.stats.steps} steps · ${last.stats.tools} tools`
                : `${turns.length} turn${turns.length === 1 ? "" : "s"} · last ${duration(elapsedMillis(last, last.updatedAt))}, ${last.stats.tools} tools, ${compactTokens(last.stats.tokens.output)} out`}
            </span>
          </>
        ) : <span className="info-numbers">No turns yet</span>}
        {infoOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {infoOpen ? <InfoPanel turns={turns} onOpenFolder={onOpenFolder} foldersUnavailable={foldersUnavailable} /> : null}

      {detail ? (
        <div className="chat-detail">
          <div className="chat-detail-head">
            <button type="button" className="button is-ghost" onClick={() => setDetail(null)}>
              <ChevronLeft size={15} /> Events
            </button>
            <span className="chat-time">{clockTime(detail.at)}</span>
          </div>
          <div className="chat-detail-title">
            <span className="chat-event-icon">{(() => { const Icon = ICONS[detail.kind]; return <Icon size={13} />; })()}</span>
            <strong>{detail.title}</strong>
          </div>
          {detail.error ? <p className="field-error">{detail.error}</p> : null}
          {detail.body === null ? (
            <p className="empty-note"><LoaderCircle className="spin" size={13} /> Loading…</p>
          ) : (
            <pre className="chat-detail-body">{detail.body}</pre>
          )}
        </div>
      ) : (
        <div
          className="chat-feed"
          ref={listRef}
          role="log"
          aria-label="Session events"
          onScroll={(event) => {
            const list = event.currentTarget;
            setPinned(list.scrollHeight - list.scrollTop - list.clientHeight < 40);
          }}
        >
          {turns.map((turn, index) => (
            <div className="chat-turn" key={turn.runId}>
              <TurnBubble turn={turn} index={index} task={task} onOpen={() => openTurn(turn)} />
              {turn.feed.map((item) => (
                <FeedRow key={item.seq} item={item} onOpen={() => void openItem(turn, item)} />
              ))}
              <TurnFooter turn={turn} index={index} live={live} />
            </div>
          ))}
          {draftReview && turns.length && !busy ? <DraftReviewCard review={draftReview} /> : null}
          {queue.map((message) => (
            <div className="bubble is-queued" key={message.id}>
              <span className="bubble-head">
                <span className="eyebrow"><Clock size={12} /> {busy ? `Queued · after turn ${turns.length}` : "Not sent"}</span>
                <button type="button" className="icon-plain" aria-label="Remove queued message" onClick={() => onRemoveQueued(message.id)}>
                  <X size={13} />
                </button>
              </span>
              <span className="bubble-text">{message.text}</span>
              <span className="bubble-actions">
                <button type="button" className="button is-small is-warm" disabled={sending || stopping || Boolean(blockedBy && !busy)}
                  onClick={() => onSendQueued(message.id)}>
                  <ArrowUp size={12} /> {busy ? "Send now — interrupts" : "Send"}
                </button>
              </span>
            </div>
          ))}
        </div>
      )}
      {!pinned && !detail ? (
        <button type="button" className="latest-button" onClick={() => setPinned(true)}>
          <ArrowDown size={13} /> Latest
        </button>
      ) : null}

      <div className="composer">
        {pendingChanges.length ? <ChangesAttachment changes={pendingChanges} /> : null}
        {error ? <p role="alert" className="field-error">{error}</p> : null}
        <div className="composer-row">
          <textarea
            rows={2}
            value={text}
            aria-label="Message to the agent"
            placeholder={busy
              ? "Message the agent — waits for this turn to end"
              : task === "draft" ? "Ask for changes to the boxes — continues this session" : "Ask for a change — continues this session"}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                submit();
              }
            }}
          />
          {interruptMode ? (
            <button type="button" className="composer-button is-stop" aria-label="Interrupt the turn" title="Interrupt the turn"
              disabled={stopping} onClick={onInterrupt}>
              {stopping ? <LoaderCircle className="spin" size={15} /> : <Square size={13} fill="currentColor" />}
            </button>
          ) : (
            <button type="button" className="composer-button" aria-label={busy ? "Queue message" : "Send"}
              title={busy ? "Queue — sent when this turn ends" : "Send"}
              disabled={sending || (!text.trim() && !pendingChanges.length) || Boolean(blockedBy && !busy)}
              onClick={submit}>
              {sending ? <LoaderCircle className="spin" size={15} /> : <ArrowUp size={16} />}
            </button>
          )}
        </div>
        <small className="field-hint">
          {blockedBy && !busy
            ? `Another session (${blockedBy}) has a turn running — one at a time.`
            : busy
              ? "Empty: the button interrupts · With text: it queues"
              : `Enter sends · starts turn ${turns.length + 1} in this session`}
        </small>
      </div>
    </div>
  );
}
