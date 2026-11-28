// Pure reducer over the JSON event stream of `opencode run --format json`.
import type { RunFeedItem, RunStats, RunStatus } from "../src/types";

/** Items kept per run; the chat shows a whole turn, so this is generous. */
export const FEED_LIMIT = 400;
/** Cap on one item's full text — a long tool output is not worth more. */
export const DETAIL_LIMIT = 20_000;

const feedCounters = new WeakMap<RunFeedItem[], number>();

/**
 * Append to a feed, numbering the item. The number counts every item ever pushed
 * to this feed, so it survives the oldest ones being dropped and is the same
 * whether a log is folded live or replayed from disk — which is what lets the
 * UI fetch one item's full detail by it later.
 */
export function pushFeed(feed: RunFeedItem[], item: Omit<RunFeedItem, "seq">) {
  const seq = feedCounters.get(feed) ?? 0;
  feedCounters.set(feed, seq + 1);
  const entry: RunFeedItem = { seq, ...item };
  if (!entry.detail) delete entry.detail;
  feed.push(entry);
  if (feed.length > FEED_LIMIT) feed.splice(0, feed.length - FEED_LIMIT);
}

/** Full text for an item's detail view: whitespace kept, length capped. */
export function detailText(value: unknown) {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  return trimmed.length > DETAIL_LIMIT ? `${trimmed.slice(0, DETAIL_LIMIT)}\n… (truncated)` : trimmed;
}

/** A tool call's input as readable text: the command itself when there is one. */
export function describeInput(input: unknown) {
  if (input === undefined || input === null) return "";
  if (typeof input === "string") return input;
  const record = input as Record<string, unknown>;
  if (typeof record.command === "string" && Object.keys(record).length <= 2) return record.command;
  try { return JSON.stringify(input, null, 2); } catch { return ""; }
}

/** Detail for a tool: what it was asked, then what came back. */
export function toolDetail(input: unknown, output: unknown) {
  const parts = [];
  const asked = describeInput(input);
  if (asked) parts.push(`Input:\n${asked}`);
  const answer = typeof output === "string" ? output : output == null ? "" : describeInput(output);
  if (answer.trim()) parts.push(`Output:\n${answer}`);
  return detailText(parts.join("\n\n"));
}

/** Streams and listings carry only whether an item has detail, not the detail. */
export function withoutDetail(feed: RunFeedItem[]): RunFeedItem[] {
  return feed.map(({ detail, ...item }) => ({ ...item, hasDetail: Boolean(detail) }));
}

export function emptyStats(): RunStats {
  return {
    steps: 0,
    tools: 0,
    errors: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cacheRead: 0, cacheWrite: 0 },
    cost: 0,
    sessionId: null,
    lastTool: null,
    lastError: null,
    lastEventAt: null,
    lastEventKind: null,
    toolMillis: 0,
  };
}

/**
 * Event type to the coarse kind the chat reasons about. `step_start` is the one
 * that matters: it means the model turn has begun and nothing has come back, so
 * silence after it is provider latency rather than a tool still working.
 */
const EVENT_KINDS: Record<string, RunStats["lastEventKind"]> = {
  step_start: "step_start",
  step_finish: "step_finish",
  tool_use: "tool",
  text: "text",
  error: "error",
};

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

/** Fold one parsed event into `stats`, appending to `feed` when it is worth showing. */
export function applyEvent(stats: RunStats, feed: RunFeedItem[], event: unknown) {
  if (!event || typeof event !== "object") return;
  const record = event as Record<string, unknown>;
  const part = (record.part ?? {}) as Record<string, unknown>;
  const at = number(record.timestamp) || Date.now();
  // Every line proves the run was alive at `at`; the chat measures silence from it.
  stats.lastEventAt = Math.max(stats.lastEventAt ?? 0, at);
  stats.lastEventKind = EVENT_KINDS[String(record.type)] ?? "other";
  if (typeof record.sessionID === "string" && !stats.sessionId) stats.sessionId = record.sessionID;

  switch (record.type) {
    case "step_start":
      stats.steps += 1;
      break;

    case "step_finish": {
      const tokens = (part.tokens ?? {}) as Record<string, unknown>;
      const cache = (tokens.cache ?? {}) as Record<string, unknown>;
      stats.tokens.input += number(tokens.input);
      stats.tokens.output += number(tokens.output);
      stats.tokens.reasoning += number(tokens.reasoning);
      stats.tokens.total += number(tokens.total);
      stats.tokens.cacheRead += number(cache.read);
      stats.tokens.cacheWrite += number(cache.write);
      stats.cost += number(part.cost);
      break;
    }

    case "tool_use": {
      const state = (part.state ?? {}) as Record<string, unknown>;
      const tool = text(part.tool, 40) || "?";
      const status = text(state.status, 20) || "?";
      // bash reports nothing useful as a title, so fall back to the command.
      const input = (state.input ?? {}) as Record<string, unknown>;
      const title = text(state.title, 120) || text(input.command, 120);
      // opencode reports a tool only once it is over, with the span it occupied;
      // summing those spans separates local work from waiting on the provider.
      const time = (state.time ?? {}) as Record<string, unknown>;
      const span = number(time.end) - number(time.start);
      if (number(time.start) > 0 && span > 0) stats.toolMillis += span;
      stats.tools += 1;
      stats.lastTool = `${tool} ${status}${title ? ` — ${title}` : ""}`;
      pushFeed(feed, { at, kind: "tool", text: stats.lastTool, detail: toolDetail(state.input, state.output ?? state.error) });
      break;
    }

    case "error": {
      const error = (record.error ?? {}) as Record<string, unknown>;
      const data = (error.data ?? {}) as Record<string, unknown>;
      stats.errors += 1;
      stats.lastError = text(data.message, 300) || text(error.name, 300) || "unknown error";
      pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(data.message) });
      break;
    }

    case "text":
    case "reasoning": {
      const body = text(part.text, 300);
      if (body) {
        pushFeed(feed, {
          at,
          kind: record.type === "reasoning" ? "reasoning" : "text",
          text: body,
          detail: detailText(part.text),
        });
      }
      break;
    }

    default:
      break;
  }
}

/**
 * Fold a chunk of newline-delimited events. `carry` is whatever trailed the last
 * chunk without a newline, so an event split across reads is not lost.
 */
export function applyChunk(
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
      applyEvent(stats, feed, JSON.parse(trimmed));
    } catch {
      // A truncated or non-JSON line is skipped rather than failing the run view.
    }
  }
  return rest;
}

/**
 * Fold a whole events file. Unlike `applyChunk`, nothing more is coming, so a
 * final line without its newline is folded rather than held back.
 */
export function reduceEvents(source: string) {
  const stats = emptyStats();
  const feed: RunFeedItem[] = [];
  const carry = applyChunk(stats, feed, source);
  if (carry.trim()) applyChunk(stats, feed, "\n", carry);
  return { stats, feed };
}

/**
 * How a run ended, from the exit code it recorded for itself before exiting.
 * `null` means the file was missing or unreadable, which is the only case where
 * the outcome is genuinely unknowable.
 */
export function outcomeFromExitCode(raw: string | null): {
  status: RunStatus;
  exitCode: number | null;
  note: string;
} {
  const code = raw === null ? Number.NaN : Number.parseInt(raw.trim(), 10);
  if (!Number.isInteger(code)) {
    return {
      status: "unknown",
      exitCode: null,
      note: "the process is gone and left no exit code, so the outcome was never observed",
    };
  }
  return {
    status: code === 0 ? "finished" : "failed",
    exitCode: code,
    note: "the run recorded its own exit code; the launching server was not watching",
  };
}
