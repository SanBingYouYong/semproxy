// Pure reducer over the event stream of `dsh --profile headless --json`, folding
// it into the same RunStats/RunFeedItem shapes the other reducers produce so the
// chat does not care which CLI ran.
//
// The stream (dsh-headless's json-stream projection) is:
//
//   session      {sessionId, cwd}                 first line, every run
//   status       {phase: turn_start | step_start | step_end | turn_end, turn, step?,
//                 usage? (step_end), reason? (turn_end: {kind, error?})}
//   thinking     {text}                           committed reasoning, per step
//   text         {text}                           committed reply text, per step
//   tool_call    {callId, tool, input}
//   tool_result  {callId, status: completed | error, result}
//   final        {text}                           the last reply again, uncapped
//   error        {message, ...}                   a failure outside any turn
//
// Like codex's, **these events carry no timestamps**, so the time is when the
// server read the line, or null for a backlog nobody timed (codexEvents.ts).
// Every string is capped at 8 KiB by dsh itself and flagged `truncated`.
//
// A turn that fails inside still ends with `turn_end` and `final`, not `error`:
// its `reason.kind` (anything but `completed`) is what says so.
import { detailText, emptyStats, pushFeed, toolDetail } from "./runEvents";
import type { RunFeedItem, RunStats } from "../src/types";

/** Tool calls still waiting for their result, keyed by the stats being folded into. */
const pendingTools = new WeakMap<RunStats, Map<string, { tool: string; input: unknown; at: number | null }>>();

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown, limit: number) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

/** What a tool call was asked to do, in a line: the command, or the file it touched. */
function describeCall(input: unknown) {
  if (!input || typeof input !== "object") return text(input, 120);
  const record = input as Record<string, unknown>;
  return text(record.command, 120) || text(record.file_path, 120) || text(record.path, 120)
    || text(record.pattern, 120) || text(record.description, 120);
}

/**
 * Fold one parsed dsh event into `stats`. `at` is when the server saw the line,
 * or null when it was read from a backlog and its time is unknowable.
 */
export function applyDshEvent(
  stats: RunStats,
  feed: RunFeedItem[],
  event: unknown,
  at: number | null,
) {
  if (!event || typeof event !== "object") return;
  const record = event as Record<string, unknown>;
  if (at !== null) stats.lastEventAt = Math.max(stats.lastEventAt ?? 0, at);

  switch (record.type) {
    case "session":
      // The id `--session-id` takes to continue this workspace later.
      if (typeof record.sessionId === "string") stats.sessionId = record.sessionId;
      stats.lastEventKind = "other";
      break;

    case "status":
      switch (record.phase) {
        case "step_start":
          // A request to the model is out and nothing has come back: silence
          // from here is the provider, as opencode's `step_start` means.
          stats.steps += 1;
          stats.lastEventKind = "step_start";
          break;

        case "step_end": {
          // DeepSeek's Messages usage: input excludes the cache reads, as
          // claude's does. dsh's own `totalTokens` includes them, so input +
          // output stands in instead, comparable with the other CLIs' totals
          // (claudeEvents.ts `setTokens`). dsh reports no cost.
          const usage = (record.usage ?? {}) as Record<string, unknown>;
          const input = number(usage.inputTokens);
          const output = number(usage.outputTokens);
          stats.tokens.input += input;
          stats.tokens.output += output;
          stats.tokens.reasoning += number(usage.reasoningTokens);
          stats.tokens.cacheRead += number(usage.cacheReadTokens);
          stats.tokens.cacheWrite += number(usage.cacheWriteTokens);
          stats.tokens.total += input + output;
          stats.lastEventKind = "step_finish";
          break;
        }

        case "turn_end": {
          const reason = (record.reason ?? {}) as Record<string, unknown>;
          const kind = text(reason.kind, 40);
          if (kind && kind !== "completed") {
            const error = (reason.error ?? {}) as Record<string, unknown>;
            const message = text(error.message, 300);
            stats.errors += 1;
            stats.lastError = `the turn ended: ${kind}${message ? ` — ${message}` : ""}`;
            pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(error.message) });
            stats.lastEventKind = "error";
          } else {
            stats.lastEventKind = "other";
          }
          break;
        }

        default:
          stats.lastEventKind = "other";
          break;
      }
      break;

    case "thinking":
    case "text": {
      const body = text(record.text, 300);
      if (body) {
        pushFeed(feed, {
          at,
          kind: record.type === "thinking" ? "reasoning" : "text",
          text: body,
          detail: detailText(record.text),
        });
      }
      stats.lastEventKind = "text";
      break;
    }

    case "tool_call": {
      const callId = text(record.callId, 120);
      if (callId) {
        const pending = pendingTools.get(stats) ?? new Map();
        pending.set(callId, { tool: text(record.tool, 40) || "?", input: record.input, at });
        pendingTools.set(stats, pending);
      }
      // The agent has control, so silence from here is probably local work.
      stats.lastEventKind = "tool";
      break;
    }

    case "tool_result": {
      const callId = text(record.callId, 120);
      const pending = pendingTools.get(stats);
      const call = callId ? pending?.get(callId) : undefined;
      if (callId && pending) pending.delete(callId);
      // Only a span with both ends observed is real (codexEvents.ts).
      if (call?.at != null && at !== null && at > call.at) stats.toolMillis += at - call.at;

      const status = text(record.status, 20) || "?";
      const asked = describeCall(call?.input);
      stats.tools += 1;
      stats.lastTool = `${call?.tool ?? "?"} ${status}${asked ? ` — ${asked}` : ""}`;
      pushFeed(feed, { at, kind: "tool", text: stats.lastTool, detail: toolDetail(call?.input, record.result) });
      stats.lastEventKind = "tool";
      break;
    }

    case "error":
      stats.errors += 1;
      stats.lastError = text(record.message, 300) || "unknown error";
      pushFeed(feed, { at, kind: "error", text: stats.lastError, detail: detailText(record.message) });
      stats.lastEventKind = "error";
      break;

    default:
      // `final` repeats the last `text`, which the feed already holds.
      stats.lastEventKind = "other";
      break;
  }
}

/**
 * Fold a chunk of newline-delimited dsh events. `nextTime` is called once per
 * complete line, in order, and returns when that line was seen or null when that
 * is unknown. `carry` is whatever trailed the last chunk without a newline.
 */
export function applyDshChunk(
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
      applyDshEvent(stats, feed, JSON.parse(trimmed), at);
    } catch {
      // A truncated or non-JSON line is skipped rather than failing the run view.
    }
  }
  return rest;
}

/**
 * Fold a whole dsh events file written before anyone was watching: every feed
 * item is stamped `null`, and `lastEventAt` is restored from the file's mtime
 * (runs.ts), as for codex.
 */
export function reduceDshEvents(source: string) {
  const stats = emptyStats();
  const feed: RunFeedItem[] = [];
  const carry = applyDshChunk(stats, feed, source);
  if (carry.trim()) applyDshChunk(stats, feed, "\n", carry);
  return { stats, feed };
}
