// Thin wrappers over the local API, so components read as what they do.

export class ApiError extends Error {}

async function parse<T>(response: Response): Promise<T> {
  const result = (await response.json().catch(() => ({}))) as T & { message?: string };
  if (!response.ok) throw new ApiError(result.message ?? `${response.status} ${response.statusText}`);
  return result;
}

export async function getJson<T>(path: string): Promise<T> {
  return parse<T>(await fetch(path));
}

export async function postJson<T = { message?: string }>(path: string, body: unknown = {}): Promise<T> {
  return parse<T>(await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

export async function postForm<T = { message?: string }>(path: string, body: FormData): Promise<T> {
  return parse<T>(await fetch(path, { method: "POST", body }));
}

export function errorText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** Fetch a package image back as a File, so it can be edited and re-sent like a fresh drop. */
export async function fetchImageFile(url: string, fileName: string) {
  const response = await fetch(url);
  if (!response.ok) throw new ApiError(`Could not load ${fileName}`);
  const blob = await response.blob();
  return new File([blob], fileName, { type: blob.type || "image/png" });
}
