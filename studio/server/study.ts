// Interaction recordings for user studies: one JSONL file per recording under
// output/user_study/, appended to in the batches the page sends.
import { appendFile, mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { STUDY_ROOT } from "./paths";

/** `<timestampId>` with an optional `_<participant>`, as the page names it. */
const RECORDING_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(?:_[A-Za-z0-9-]{1,40})?$/;
/** A batch is a couple of seconds of input; anything far bigger is not the page. */
const MAX_BATCH = 5000;

export function isRecordingName(value: unknown): value is string {
  return typeof value === "string" && RECORDING_PATTERN.test(value);
}

/** Append one batch of events, a line each, to the recording's file. */
export async function appendStudyEvents(recording: unknown, events: unknown) {
  if (!isRecordingName(recording)) throw new Error("Invalid recording name");
  if (!Array.isArray(events) || events.length > MAX_BATCH) throw new Error(`Expected up to ${MAX_BATCH} events`);
  if (!events.every((event) => event && typeof event === "object" && !Array.isArray(event))) {
    throw new Error("Every event must be an object");
  }
  if (!events.length) return 0;
  await mkdir(STUDY_ROOT, { recursive: true });
  const lines = events.map((event) => `${JSON.stringify(event)}\n`).join("");
  await appendFile(resolve(STUDY_ROOT, `${recording}.jsonl`), lines, "utf8");
  return events.length;
}
