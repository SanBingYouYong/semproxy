// Every filesystem location the local endpoints may touch, and the only way to
// turn a client-supplied id into a path.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** This package's root, `studio/`; everything the server reads or writes is under it. */
export const STUDIO_ROOT = fileURLToPath(new URL("..", import.meta.url));
/** Input templates, saved and loaded by hand; nothing writes here on its own. Tracked in git. */
export const TEMPLATE_ROOT = resolve(STUDIO_ROOT, "templates");
/** Sessions: one folder per launch (git-ignored). */
export const WORKSPACE_ROOT = resolve(STUDIO_ROOT, "output/workspaces");
/** Discarded templates and workspaces land here rather than being unlinked. */
export const TRASH_ROOT = resolve(STUDIO_ROOT, "output/trash");
/** Interaction recordings made with Settings → Study (study.ts; git-ignored). */
export const STUDY_ROOT = resolve(STUDIO_ROOT, "output/user_study");
/** The package's own venv (`uv sync` in studio/), for bpy and Pillow. */
export const PYTHON_EXECUTABLE = resolve(STUDIO_ROOT, ".venv/bin/python");
export const ASSET_SCRIPT = resolve(STUDIO_ROOT, "tools/build_package_assets.py");
/** Copied into every box-drafting workspace as `tools/render_bboxes.py`. */
export const BBOX_TOOL = resolve(STUDIO_ROOT, "tools/render_bboxes.py");

/** Timestamp folder names, as `timestampId()` writes them. */
export const ID_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

export function timestampId() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

export function isId(value: unknown): value is string {
  return typeof value === "string" && ID_PATTERN.test(value);
}

/**
 * Resolve `id` directly inside `root`. Ids are timestamps, so this rejects
 * traversal by shape rather than by inspecting the joined path.
 */
export function idPath(root: string, id: unknown, what: string) {
  if (!isId(id)) throw new Error(`Invalid ${what}: ${String(id)}`);
  return resolve(root, id);
}
