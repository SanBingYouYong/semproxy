// Renaming and discarding sessions (workspaces) under output/workspaces/.
//
// Nothing here deletes: a discard moves the folder into output/trash/, so a
// misplaced click in a browser cannot destroy a night's modelling.
import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { TRASH_ROOT, WORKSPACE_ROOT, idPath, timestampId } from "./paths";
import { readWorkspace, workspaceDirs } from "./workspaces";

export async function renameWorkspace(workspaceId: string, title: string) {
  const record = await readWorkspace(workspaceId);
  const trimmed = title.trim().slice(0, 80);
  await writeFile(
    workspaceDirs(workspaceId).record,
    `${JSON.stringify({ ...record, title: trimmed || null }, null, 2)}\n`,
    "utf8",
  );
  return trimmed || null;
}

/** Move a workspace into output/trash/ instead of unlinking it. */
export async function discardWorkspace(id: string) {
  const source = idPath(WORKSPACE_ROOT, id, "workspace id");
  await stat(source);

  await mkdir(TRASH_ROOT, { recursive: true });
  const target = resolve(TRASH_ROOT, `${timestampId()}-workspace-${id}`);
  await rename(source, target);
  return target.slice(resolve(TRASH_ROOT, "..", "..").length + 1);
}
