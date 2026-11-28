// Pure reducer over the JSON event stream of `codex exec --json`, folding it into
// the same RunStats/RunFeedItem shapes the opencode reducer produces so the
// chat does not care which CLI ran.
//
// Two differences from opencode's stream drive the design here:
//
//  1. **Codex events carry no timestamps.** Nothing in a line says when it was
//     written, so the time has to come from the caller — the moment the server
//     read it. Lines folded from a backlog have no knowable time and are stamped
//     `null` rather than with a plausible-looking lie.
//  2. **Tools report no duration**, but they do report a start (`item.started`)
//     and an end (`item.completed`) under one item id. A span is therefore only
//     measurable when both ends were observed with a known time.
import { detailText, emptyStats, pushFeed, toolDetail } from "./runEvents";
import type { RunFeedItem, RunStats } from "../src/types";

/**
 * Start times of tool items still in flight, keyed by the stats object being
 * folded into. Held outside `RunStats` because that shape is serialized to the
 * browser and this is bookkeeping, not a readout.
 */
const pendingTools = new WeakMap<RunStats, Map<string, number>>();

/** Item types that represent the agent doing local work rather than talking. */
const TOOL_ITEM_TYPES = new Set([
  "command_execution",
  "file_change",
  "mcp_tool_call",
  "web_search",
  "patch_apply",
]);

/** Codex's warning when a thread is resumed with a different model than it was recorded with. */
const MODEL_SWITCH_WARNING = /^This session was recorded with model .* but is resuming with /;

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

/** `file_change` lists every touched path; the feed only has room for a summary. */
function describeFileChange(item: Record<string, unknown>) {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const first = (changes[0] ?? {}) as Record<string, unknown>;
  // Take the tail before trimming, not after: these paths are absolute and run
  // well past any sane limit, so trimming first leaves the middle of the path
  // and throws away the file name that was the point of showing it.
  const full = typeof first.path === "string" ? first.path : "";
  const path = text(full.split("/").slice(-2).join("/"), 120);
  const kind = text(first.kind, 20) || "change";
  const more = changes.length > 1 ? ` (+${changes.length - 1} more)` : "";
  return `${kind} ${path}${more}`;
}

/** Full detail for a finished tool item: the command and its output, or the changes. */
function codexToolDetail(item: Record<string, unknown>) {
  if (item.type === "command_execution") return toolDetail(item.command, item.aggregated_output);
  if (item.type === "file_change") {
    const changes = Array.isArray(item.changes) ? item.changes as Record<string, unknown>[] : [];
    return detailText(changes.map((change) => `${String(change.kind ?? "change")} ${String(change.path ?? "")}`).join("\n"));
  }
  const { id: _id, type: _type, ...rest } = item;
  return toolDetail(rest, null);
}

/**
 * Fold one parsed codex event into `stats`. `at` is when the server saw the line,
 * or null when it was read from a backlog and its time is unknowable.
 */
export function applyCodexEvent(
  stats: RunStats,
  feed: RunFeedItem[],
  event: unknown,
  at: number | null,
) {
  if (!event || typeof event !== "object") return;
  const record = event as Record<string, unknown>;
  const item = (record.item ?? {}) as Record<string, unknown>;
  const itemType = text(item.type, 40);

  // Only a known time proves the run was alive then; a backlog line proves only
  // that it was alive at some point, which `lastEventAt` already implies.
  if (at !== null) stats.lastEventAt = Math.max(stats.lastEventAt ?? 0, at);

  switch (record.type) {
    case "thread.started":
      // The handle `codex exec resume` needs to continue this workspace later.
      if (typeof record.thread_id === "string") stats.sessionId = record.thread_id;
      stats.lastEventKind = "other";
      break;

    case "turn.started":
      // A turn has begun and nothing has come back: silence from here is the
      // provider, which is exactly what opencode's `step_start` means.
      stats.steps += 1;
      stats.lastEventKind = "step_start";
      break;

    case "turn.completed": {
      const usage = (record.usage ?? {}) as Record<string, unknown>;
      const input = number(usage.input_tokens);
      const output = number(usage.output_tokens);
      stats.tokens.input += input;
      stats.tokens.output += output;
      stats.tokens.reasoning += number(usage.reasoning_output_tokens);
      stats.tokens.cacheRead += number(usage.cached_input_tokens);
      stats.tokens.cacheWrite += number(usage.cache_write_input_tokens);
      // Codex reports no total of its own, and no cost at all.
      stats.tokens.total += input + output;
      stats.lastEventKind = "step_finish";
      break;
    }

    case "turn.failed": {
      const error = (record.error ?? {}) as Record<string, unknown>;
      stats.errors += 1;
      stats.lastError = text(error.message, 300) || "the turn failed";
      pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(error.message) });
      stats.lastEventKind = "error";
      break;
    }

    case "error":
      // Transport retries arrive as bare `error` lines; each one is real, and a
      // run that recovers still has them worth seeing.
      stats.errors += 1;
      stats.lastError = text(record.message, 300) || "unknown error";
      pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(record.message) });
      stats.lastEventKind = "error";
      break;

    case "item.started":
      if (TOOL_ITEM_TYPES.has(itemType)) {
        const id = text(item.id, 80);
        if (id && at !== null) {
          const pending = pendingTools.get(stats) ?? new Map<string, number>();
          pending.set(id, at);
          pendingTools.set(stats, pending);
        }
        // The agent has control, so silence from here is probably local work.
        stats.lastEventKind = "tool";
      }
      break;

    case "item.completed": {
      if (itemType === "agent_message" || itemType === "reasoning") {
        const body = text(item.text, 300);
        if (body) {
          pushFeed(feed, {
            at,
            kind: itemType === "reasoning" ? "reasoning" : "text",
            text: body,
            detail: detailText(item.text),
          });
        }
        stats.lastEventKind = "text";
        break;
      }

      if (itemType === "error") {
        // Resuming a thread with another model — a model change between turns,
        // which the session config allows — is reported as an error item, though
        // the turn goes on normally. Shown, but not counted as a failure.
        if (MODEL_SWITCH_WARNING.test(text(item.message, 300))) {
          pushFeed(feed, { at, kind: "notice", text: text(item.message, 300), detail: detailText(item.message) });
          break;
        }
        stats.errors += 1;
        stats.lastError = text(item.message, 300) || "unknown error";
        pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(item.message) });
        stats.lastEventKind = "error";
        break;
      }

      if (!TOOL_ITEM_TYPES.has(itemType)) break;

      const id = text(item.id, 80);
      const pending = pendingTools.get(stats);
      const startedAt = id ? pending?.get(id) : undefined;
      if (id && pending) pending.delete(id);
      // Only a span with both ends observed is real; the rest stays uncounted
      // rather than understating by guessing.
      if (typeof startedAt === "number" && at !== null && at > startedAt) {
        stats.toolMillis += at - startedAt;
      }

      stats.tools += 1;
      if (itemType === "command_execution") {
        const exitCode = item.exit_code;
        const status = typeof exitCode === "number" ? `exit ${exitCode}` : text(item.status, 20) || "?";
        stats.lastTool = `command ${status} — ${text(item.command, 120)}`;
      } else if (itemType === "file_change") {
        stats.lastTool = `file_change — ${describeFileChange(item)}`;
      } else {
        stats.lastTool = `${itemType} ${text(item.status, 20) || "completed"}`;
      }
      pushFeed(feed, { at, kind: "tool", text: stats.lastTool, detail: codexToolDetail(item) });
      stats.lastEventKind = "tool";
      break;
    }

    default:
      stats.lastEventKind = "other";
      break;
  }
}

/**
 * Fold a chunk of newline-delimited codex events. `nextTime` is called once per
 * complete line, in order, and returns when that line was seen or null when that
 * is unknown. `carry` is whatever trailed the last chunk without a newline.
 */
export function applyCodexChunk(
  stats: RunStats,
  feed: RunFeedItem[],
  chunk: string,
  carry = "",
  nextTime: () => number | null = () => null,
): string {
  const lines = (carry + chunk).split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    const at = nextTime();
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      applyCodexEvent(stats, feed, JSON.parse(trimmed), at);
    } catch {
      // A truncated or non-JSON line is skipped rather than failing the run view.
    }
  }
  return rest;
}

/**
 * Fold a whole codex events file that was written before anyone was watching.
 * Nothing recorded when those lines arrived, so every feed item is stamped
 * `null` and no tool span is measurable; `lastEventAt` is restored separately
 * from the file's own mtime, which is when the last line was written.
 */
export function reduceCodexEvents(source: string) {
  const stats = emptyStats();
  const feed: RunFeedItem[] = [];
  const carry = applyCodexChunk(stats, feed, source);
  if (carry.trim()) applyCodexChunk(stats, feed, "\n", carry);
  return { stats, feed };
}
