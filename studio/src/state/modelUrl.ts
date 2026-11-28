import type { OutputFile } from "../types";

/**
 * Where the viewport fetches a produced model from.
 *
 * The query string is a cache-buster, and *what it is keyed on is the whole
 * point*. It used to carry the run id, on the reasoning that a rerun overwrites
 * its outputs in place — which is true, but the run id changes when a run
 * *starts*, not when it finishes. Watching a resumed run overwrite
 * `excavator.glb` therefore refetched the file at launch, before the agent had
 * touched it, and then never again: the url was byte-identical from launch to
 * completion, so the loader's effect never re-ran and the viewport kept showing
 * the previous geometry until the display toggle forced a reload.
 *
 * The file's own `modifiedAt` has exactly the property the run id was reached
 * for: it changes if and only if the bytes changed. It also covers the cases the
 * run id never did — a file rewritten by something other than the run being
 * followed, and two workspaces whose models share a name.
 */
export function modelUrl(workspaceId: string, file: OutputFile | null | undefined) {
  if (!file) return null;
  const path = file.path.split("/").map(encodeURIComponent).join("/");
  const version = Date.parse(file.modifiedAt);
  const stamp = Number.isFinite(version) ? version : file.modifiedAt;
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/outputs/${path}?v=${stamp}`;
}

/**
 * Which produced model the viewport shows: the one picked in the toolbar while it
 * still exists, otherwise the most recently written.
 *
 * It used to be "keep whatever is showing, else the first by name". That handled
 * a rerun overwriting its model in place (the url above sees the new mtime) but
 * not an agent that writes its improvement to a *new* file — a follow-up turn
 * wrote `excavator_detailed.glb` beside `excavator.glb`, and the viewport kept
 * showing the old one, which also sorts first. Newest-written is what the agent
 * most recently meant as its answer.
 */
export function chooseModel(files: OutputFile[], picked: string | null) {
  if (picked && files.some((file) => file.path === picked)) return picked;
  let newest: OutputFile | null = null;
  for (const file of files) {
    const time = Date.parse(file.modifiedAt);
    const best = newest ? Date.parse(newest.modifiedAt) : Number.NEGATIVE_INFINITY;
    if (!newest || time > best || (time === best && file.path < newest.path)) newest = file;
  }
  return newest?.path ?? null;
}
