// How a run's numbers read in the chat: durations, token counts, and what a
// silence since the last event means.
import type { RunStatus, RunView } from "../types";

export const STATUS_LABEL: Record<RunStatus, string> = {
  running: "Running",
  finished: "Finished",
  failed: "Failed",
  stopped: "Interrupted",
  timeout: "Timed out",
  unknown: "Ended (outcome unknown)",
};

export function duration(millis: number) {
  const seconds = Math.max(0, Math.round(millis / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${String(seconds % 60).padStart(2, "0")}s` : `${seconds}s`;
}

/** Wall time of a turn: to its end, or to now while it runs. */
export function elapsedMillis(run: Pick<RunView, "startedAt" | "finishedAt" | "updatedAt">, now: number) {
  const end = run.finishedAt ? Date.parse(run.finishedAt) : Math.max(now, run.updatedAt);
  return end - Date.parse(run.startedAt);
}

export function compactTokens(count: number) {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1000) return `${Math.round(count / 1000)}K`;
  return `${count}`;
}

/** Silence is normal on a slow provider; this is when it starts being worth saying. */
const QUIET_AFTER_MS = 60_000;
/** Past this, a run that is not obviously waiting on the model deserves a second look. */
const QUIET_WARN_MS = 10 * 60_000;

/**
 * What the gap since the last logged event means. opencode logs a tool only once
 * it has finished, so a silent stretch is either the provider composing a reply or
 * a tool still working — the last event is the only thing that tells them apart:
 * after `step_start` nothing has come back from the model yet, while after a
 * message or a finished tool the agent has already been handed control.
 */
export function quietSpell(run: RunView, now: number) {
  if (run.status !== "running") return null;
  const since = run.stats.lastEventAt ?? Date.parse(run.startedAt);
  const millis = Math.max(0, now - since);
  if (millis < QUIET_AFTER_MS) return null;

  const silent = !run.stats.lastEventAt;
  const awaitingModel = !silent && run.stats.lastEventKind === "step_start";
  return {
    label: duration(millis),
    // Provider latency is expected and stays plain; the other two are the shapes
    // a stuck run takes — a CLI that never logged, or a tool that never returned.
    warn: millis >= QUIET_WARN_MS && !awaitingModel,
    note: silent ? "no events yet" : awaitingModel ? "awaiting the model" : "quiet",
    title: silent
      ? `Launched ${duration(millis)} ago and the CLI has not logged an event yet.`
      : awaitingModel
        ? `The model turn started ${duration(millis)} ago and nothing has come back — provider latency, not a stuck tool.`
        : `Nothing logged for ${duration(millis)}. The agent has control, so a tool is most likely still running; opencode only logs one once it ends.`,
  };
}

/**
 * What a running turn is doing right now, said from its first second rather than
 * only once a silence has gone on long enough to be worth a warning. The feed
 * alone cannot say it: `step_start` makes no feed row, and opencode and codex log
 * a reply or a tool call only once it is complete — so a model writing a long file
 * in one reply shows nothing at all for minutes while being perfectly healthy.
 */
export function turnPhase(run: RunView, now: number) {
  const last = run.stats.lastEventAt;
  const since = duration(Math.max(0, now - (last ?? Date.parse(run.startedAt))));
  switch (last === null ? null : run.stats.lastEventKind) {
    case null:
      return { label: `starting · no events yet (${since})`, title: "The CLI has not logged anything since launch." };
    case "step_start":
      return {
        label: `waiting on the model · ${since}`,
        title: "The model turn has started and nothing has come back yet. A reply or tool call is logged only once it is complete, so a long one — a whole script written in one go — shows nothing until it is done.",
      };
    case "tool":
      return { label: `tool running · ${since}`, title: "The agent has control and a tool is running." };
    default:
      return { label: `working · last event ${since} ago`, title: "The agent has control." };
  }
}

/** A feed time, or a dash when the CLI stamped nothing and the time is unknowable. */
export function clockTime(at: number | null) {
  return at === null ? "--:--:--" : new Date(at).toLocaleTimeString([], { hour12: false });
}
