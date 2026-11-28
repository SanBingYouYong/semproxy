// Pure reducer over the JSON event stream of `claude -p --output-format
// stream-json`, folding it into the same RunStats/RunFeedItem shapes the other
// two reducers produce so the chat does not care which CLI ran.
//
// Three things about this stream shape the code here:
//
//  1. **Claude stamps its own events**, with an ISO `timestamp` on every
//     `assistant` and `user` line. That is every line the feed is built from, so
//     unlike codex nothing is lost when a finished run is replayed from disk —
//     feed times and tool spans come back exactly as they happened.
//  2. **A tool reports both ends**: the `tool_use` block in an assistant message
//     and the matching `tool_result` in the next user message, joined by the
//     tool id. opencode reports a tool only once it is over, so for claude a
//     running tool is visible *while* it runs, which is what `lastEventKind`
//     uses to tell local work apart from provider latency.
//  3. **Usage repeats**. Every assistant line carries the usage of the request
//     it belongs to, and several lines share one `request_id`, so usage is kept
//     per request and re-summed rather than added up line by line. The closing
//     `result` carries the authoritative totals and replaces the running sum.
import { detailText, emptyStats, pushFeed, toolDetail } from "./runEvents";
import type { RunFeedItem, RunStats } from "../src/types";

interface PendingTool {
  name: string;
  title: string;
  at: number | null;
  input: unknown;
}

interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/**
 * Bookkeeping that does not belong in `RunStats`, which is serialized to the
 * browser: tools still in flight, usage per request, and whether the closing
 * `result` has already replaced the running token sum.
 */
interface Side {
  tools: Map<string, PendingTool>;
  usage: Map<string, TokenCounts>;
  settled: boolean;
}

const sides = new WeakMap<RunStats, Side>();

function sideOf(stats: RunStats): Side {
  const existing = sides.get(stats);
  if (existing) return existing;
  const fresh: Side = { tools: new Map(), usage: new Map(), settled: false };
  sides.set(stats, fresh);
  return fresh;
}

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function blocks(record: Record<string, unknown>) {
  const message = (record.message ?? {}) as Record<string, unknown>;
  const content = message.content;
  return Array.isArray(content) ? (content as Record<string, unknown>[]) : [];
}

/**
 * A one-line summary of what a tool was asked to do. Every tool names its
 * subject under a different key, and the first one that is there is the one
 * worth showing; `description` is the fallback because Bash carries both and the
 * command itself is more useful than the model's gloss on it.
 */
const TOOL_SUBJECT_KEYS = ["command", "file_path", "path", "pattern", "url", "prompt", "description"];

function describeToolInput(input: unknown) {
  if (!input || typeof input !== "object") return "";
  const record = input as Record<string, unknown>;
  for (const key of TOOL_SUBJECT_KEYS) {
    // File paths are absolute and run well past any sane limit, so take the tail
    // before trimming — trimming first leaves the middle of the path and throws
    // away the file name that was the point of showing it.
    const value = record[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const tail = key === "file_path" || key === "path" ? value.split("/").slice(-2).join("/") : value;
    return text(tail, 120);
  }
  return "";
}

/** A tool result's content, which is a string or a list of content blocks. */
function resultText(content: unknown) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      const block = (part ?? {}) as Record<string, unknown>;
      if (block.type === "text" && typeof block.text === "string") return block.text;
      return block.type ? `[${String(block.type)}]` : "";
    })
    .filter(Boolean)
    .join("\n");
}

/** A `result` usage block, or an assistant message's, in the shared shape. */
function readUsage(usage: unknown): TokenCounts {
  const record = (usage ?? {}) as Record<string, unknown>;
  return {
    input: number(record.input_tokens),
    output: number(record.output_tokens),
    cacheRead: number(record.cache_read_input_tokens),
    cacheWrite: number(record.cache_creation_input_tokens),
  };
}

/** Write token counts into `stats`, keeping the reasoning figure alone. */
function setTokens(stats: RunStats, counts: TokenCounts) {
  stats.tokens.input = counts.input;
  stats.tokens.output = counts.output;
  stats.tokens.cacheRead = counts.cacheRead;
  stats.tokens.cacheWrite = counts.cacheWrite;
  // Claude reports no total of its own, so input + output stands in, exactly as
  // it does for codex. Cached reads are deliberately not in it: they are counted
  // separately and adding them would make the total incomparable with opencode's.
  stats.tokens.total = counts.input + counts.output;
}

/** Re-sum the per-request usage. Called after any request's usage is revised. */
function resumTokens(stats: RunStats, side: Side) {
  if (side.settled) return; // The closing `result` is authoritative.
  const sum: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const counts of side.usage.values()) {
    sum.input += counts.input;
    sum.output += counts.output;
    sum.cacheRead += counts.cacheRead;
    sum.cacheWrite += counts.cacheWrite;
  }
  setTokens(stats, sum);
}

function pushError(stats: RunStats, feed: RunFeedItem[], at: number | null, message: string) {
  stats.errors += 1;
  stats.lastError = message;
  pushFeed(feed, { at, kind: "error", text: message });
  stats.lastEventKind = "error";
}

function foldAssistant(
  stats: RunStats,
  feed: RunFeedItem[],
  record: Record<string, unknown>,
  at: number | null,
) {
  const side = sideOf(stats);
  const message = (record.message ?? {}) as Record<string, unknown>;
  const requestId = text(record.request_id, 80);

  if (requestId) {
    // One API request is one model round trip, which is what opencode calls a
    // step. Several lines of the same request repeat its usage, each a little
    // more complete than the last, so the newest reading replaces the old one.
    if (!side.usage.has(requestId)) stats.steps += 1;
    side.usage.set(requestId, readUsage(message.usage));
    resumTokens(stats, side);
  }

  for (const block of blocks(record)) {
    if (block.type === "tool_use") {
      const id = text(block.id, 80);
      const name = text(block.name, 40) || "tool";
      const title = describeToolInput(block.input);
      if (id) side.tools.set(id, { name, title, at, input: block.input });
      // The tool has been issued and nothing has come back, so silence from here
      // is local work rather than the provider.
      stats.lastEventKind = "tool";
      stats.lastTool = `${name} running${title ? ` — ${title}` : ""}`;
      continue;
    }
    if (block.type === "text" || block.type === "thinking") {
      // A redacted thinking block is a signature with no text; there is nothing
      // to show and a blank feed line would only push real ones off the end.
      const full = block.type === "text" ? block.text : block.thinking;
      const body = text(full, 300);
      if (!body) continue;
      pushFeed(feed, {
        at,
        kind: block.type === "thinking" ? "reasoning" : "text",
        text: body,
        detail: detailText(full),
      });
      stats.lastEventKind = "text";
    }
  }
}

function foldUser(
  stats: RunStats,
  feed: RunFeedItem[],
  record: Record<string, unknown>,
  at: number | null,
) {
  const side = sideOf(stats);

  for (const block of blocks(record)) {
    if (block.type !== "tool_result") continue;
    const id = text(block.tool_use_id, 80);
    const pending = id ? side.tools.get(id) : undefined;
    if (id) side.tools.delete(id);

    // Only a span with both ends observed is real. Both ends are stamped by the
    // CLI, so this survives a replay — but a tool whose `tool_use` line was lost
    // stays uncounted rather than understating the total by guessing.
    if (pending && typeof pending.at === "number" && at !== null && at > pending.at) {
      stats.toolMillis += at - pending.at;
    }

    stats.tools += 1;
    const name = pending?.name ?? "tool";
    const title = pending?.title ?? "";
    // A failing command is ordinary agent work, not a run-level error, so it
    // reads as a tool outcome here and is counted in `errors` only when the run
    // itself fails. That matches how opencode's `status` and codex's `exit N`
    // are shown.
    const outcome = block.is_error === true ? "error" : "ok";
    stats.lastTool = `${name} ${outcome}${title ? ` — ${title}` : ""}`;
    pushFeed(feed, { at, kind: "tool", text: stats.lastTool, detail: toolDetail(pending?.input, resultText(block.content)) });
  }

  // The tool results have gone back to the model and nothing has returned yet,
  // so a silence starting here is provider latency — the same thing opencode's
  // `step_start` means, and what the chat labels *waiting on the model*.
  stats.lastEventKind = "step_start";
}

/**
 * Fold one parsed claude event into `stats`. `at` is the event's own timestamp
 * where it has one; lines that carry none inherit the last known time, since
 * they were written after it.
 */
export function applyClaudeEvent(stats: RunStats, feed: RunFeedItem[], event: unknown) {
  if (!event || typeof event !== "object") return;
  const record = event as Record<string, unknown>;

  const stamped = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
  const at = Number.isFinite(stamped) ? stamped : stats.lastEventAt;
  if (at !== null) stats.lastEventAt = Math.max(stats.lastEventAt ?? 0, at);

  // Every line carries the session, and it is the handle `--resume` needs to
  // continue this workspace later.
  if (typeof record.session_id === "string" && record.session_id) {
    stats.sessionId = record.session_id;
  }

  switch (record.type) {
    case "system":
      if (record.subtype === "thinking_tokens") {
        // `estimated_tokens` is a running total *for the current turn* and resets
        // to a fresh count on the next one, so taking it would leave the readout
        // showing only the last turn's thinking. The delta is what accumulates.
        stats.tokens.reasoning += number(record.estimated_tokens_delta);
      } else if (record.subtype === "init") {
        // The first request is already in flight, so the run is waiting on the
        // model before it has logged anything else.
        stats.lastEventKind = "step_start";
      } else {
        stats.lastEventKind = "other";
      }
      break;

    case "assistant":
      foldAssistant(stats, feed, record, at);
      break;

    case "user":
      foldUser(stats, feed, record, at);
      break;

    case "result": {
      const side = sideOf(stats);
      setTokens(stats, readUsage(record.usage));
      const details = ((record.usage ?? {}) as Record<string, unknown>).output_tokens_details;
      const thinking = number((details as Record<string, unknown> | undefined)?.thinking_tokens);
      if (thinking) stats.tokens.reasoning = thinking;
      stats.cost = number(record.total_cost_usd);
      side.settled = true;

      if (record.is_error === true || String(record.subtype ?? "").startsWith("error")) {
        pushError(stats, feed, at, text(record.result, 300) || text(record.subtype, 60) || "the run failed");
        break;
      }
      stats.lastEventKind = "step_finish";
      break;
    }

    case "error":
      // Not part of the documented stream, but a transport failure can still put
      // one on stdout, and a run that recovers from it is worth knowing about.
      pushError(stats, feed, at, text(record.message, 300) || "unknown error");
      break;

    default:
      stats.lastEventKind = "other";
      break;
  }
}

/**
 * Fold a chunk of newline-delimited claude events. `carry` is whatever trailed
 * the last chunk without a newline, so an event split across reads is not lost.
 */
export function applyClaudeChunk(
  stats: RunStats,
  feed: RunFeedItem[],
  chunk: string,
  carry = "",
): string {
  const lines = (carry + chunk).split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      applyClaudeEvent(stats, feed, JSON.parse(trimmed));
    } catch {
      // A truncated or non-JSON line is skipped rather than failing the run view.
    }
  }
  return rest;
}

/**
 * Fold a whole claude events file. Every line the feed is built from carries its
 * own timestamp, so a replayed run reads exactly as the live one did — there is
 * nothing here to recover from the file's mtime afterwards.
 */
export function reduceClaudeEvents(source: string) {
  const stats = emptyStats();
  const feed: RunFeedItem[] = [];
  const carry = applyClaudeChunk(stats, feed, source);
  if (carry.trim()) applyClaudeChunk(stats, feed, "\n", carry);
  return { stats, feed };
}
