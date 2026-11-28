// Local-only HTTP endpoints served by the Vite dev and preview servers.
import { createReadStream } from "node:fs";
import { execFile } from "node:child_process";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import { promisify } from "node:util";
import { clampRunTimeout, type SessionTask } from "../ui.config";
import { checkAgentSelection, discoverAgentClis } from "./agentDiscovery";
import { hostDesktop } from "./hostDesktop";
import { readBody, readInputForm } from "./inputPackage";
import { discardWorkspace, renameWorkspace } from "./library";
import { TEMPLATE_ROOT, WORKSPACE_ROOT, isId } from "./paths";
import { appendStudyEvents } from "./study";
import {
  activeRun,
  checkRunnable,
  launchRun,
  readFeedItem,
  readRun,
  readSessionRuns,
  stopRun,
  watchRun,
} from "./runs";
import {
  createTemplate,
  discardTemplate,
  duplicateTemplate,
  listTemplates,
  readTemplate,
  renameTemplate,
  templateImage,
} from "./templates";
import {
  createWorkspace,
  listOutputs,
  listWorkspaces,
  outputFilePath,
  readDraftFile,
  readSessionInputs,
  readWorkspace,
  replaceInputs,
  updateWorkspaceConfig,
  workspaceImage,
} from "./workspaces";
import type { AgentSelection, TurnInfo } from "../src/types";

const execFileAsync = promisify(execFile);

function sendJson(response: ServerResponse, status: number, value: unknown) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.end(JSON.stringify(value));
}

function describeAgent(agent: AgentSelection) {
  const model = agent.model ?? "configured default";
  return `${agent.cliId} · ${model}${agent.variant ? ` (${agent.variant})` : ""}`;
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

/** Save the composer's inputs as a template. */
async function saveTemplate(request: IncomingMessage, response: ServerResponse) {
  try {
    const form = await readInputForm(request);
    const { id, name } = await createTemplate(form);
    sendJson(response, 201, {
      id,
      name,
      message: `Saved template ${name ? `"${name}"` : id} · ${form.payload.semanticBoxes.length} boxes, ${form.images.length} images`,
    });
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, "Could not save the template") });
  }
}

/**
 * Launch a new session — modeling, or drafting boxes: check the agent, write a
 * fresh workspace from the composer's inputs, and start its first turn there.
 * Nothing else is written. The agent and the limit are fixed for the session.
 */
async function startSession(request: IncomingMessage, response: ServerResponse) {
  try {
    const form = await readInputForm(request);
    const agent = form.payload.agent;
    const task: SessionTask = form.fields.task === "draft" ? "draft" : "model";
    const problem = checkAgentSelection(agent, await discoverAgentClis()) ?? checkRunnable(agent);
    if (problem) throw new Error(problem);
    // Refused before anything is written, so a busy runner leaves no stray workspace.
    if (await activeRun()) throw new Error("A run is already in progress — stop it before starting another");

    const timeoutMinutes = clampRunTimeout(form.fields.timeoutMinutes);
    const fromDraft = task === "model" && isId(form.fields.fromDraft) ? form.fields.fromDraft : null;
    const workspace = await createWorkspace(form, { task, timeoutMinutes, fromDraft });
    const record = await launchRun({ workspaceId: workspace.id, timeoutMinutes });
    sendJson(response, 201, {
      runId: record.runId,
      workspaceId: record.workspaceId,
      message: `${task === "draft" ? "Drafting boxes with" : "Modeling with"} ${describeAgent(record.agent)} · ${timeoutMinutes}m limit`,
    });
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, "Could not launch the session") });
  }
}

/** Rewrite a session's inputs between turns; never while one of its turns runs. */
async function updateInputs(request: IncomingMessage, response: ServerResponse, workspaceId: string) {
  try {
    if ((await activeRun())?.workspaceId === workspaceId) {
      sendJson(response, 409, { message: "The inputs are locked while a turn runs" });
      return;
    }
    await readWorkspace(workspaceId);
    await replaceInputs(workspaceId, await readInputForm(request));
    sendJson(response, 200, { message: "Inputs updated" });
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, "Could not update the inputs") });
  }
}

async function readSession(response: ServerResponse, workspaceId: string) {
  const workspace = (await listWorkspaces()).find((entry) => entry.id === workspaceId);
  if (!workspace) {
    sendJson(response, 404, { message: `Session ${workspaceId} not found` });
    return;
  }
  sendJson(response, 200, {
    workspace,
    inputs: await readSessionInputs(workspaceId),
    runs: await readSessionRuns(workspaceId),
    draftFile: workspace.task === "draft" ? await readDraftFile(workspaceId) : null,
  });
}

/** Stream one small file (a package image) with no caching. */
async function sendFile(response: ServerResponse, path: string, type: string) {
  try {
    const content = await readFile(path);
    response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
    response.end(content);
  } catch {
    sendJson(response, 404, { message: "File not found" });
  }
}

async function listAgentClis(request: IncomingMessage, response: ServerResponse) {
  try {
    const refresh = new URL(request.url ?? "/", "http://localhost").searchParams.has("refresh");
    sendJson(response, 200, { clis: await discoverAgentClis(refresh) });
  } catch (error) {
    sendJson(response, 500, {
      message: `Could not detect agent CLIs: ${error instanceof Error ? error.message : "unknown error"}`,
    });
  }
}

/**
 * Open a folder in the system file manager: the templates folder, one template,
 * a session, or one of its runs. Every target resolves inside the templates or
 * workspaces folder, and the resolved path is re-checked after following symlinks.
 */
async function openFolder(request: IncomingMessage, response: ServerResponse) {
  try {
    // Refused up front: without a desktop, xdg-open fails slowly or, worse,
    // falls back to a text browser that never returns.
    const desktop = await hostDesktop();
    if (!desktop.canOpenFolders) {
      sendJson(response, 409, { message: desktop.reason });
      return;
    }
    const { templateId, workspaceId, runId, templates } = await readJsonBody(request);
    let directory: string;
    let what: string;
    if (isId(workspaceId) && isId(runId)) {
      directory = resolve(WORKSPACE_ROOT, workspaceId, "runs", runId);
      what = `run ${runId}`;
    } else if (isId(workspaceId)) {
      directory = resolve(WORKSPACE_ROOT, workspaceId);
      what = `session ${workspaceId}`;
    } else if (isId(templateId)) {
      directory = resolve(TEMPLATE_ROOT, templateId);
      what = `template ${templateId}`;
    } else if (templates === true) {
      await mkdir(TEMPLATE_ROOT, { recursive: true });
      directory = TEMPLATE_ROOT;
      what = "templates folder";
    } else {
      sendJson(response, 400, { message: "Invalid folder id" });
      return;
    }

    const real = await realpath(directory);
    const roots = await Promise.all([
      realpath(TEMPLATE_ROOT).catch(() => ""),
      realpath(WORKSPACE_ROOT).catch(() => ""),
    ]);
    if (!roots.some((root) => root && (real === root || real.startsWith(`${root}/`)))) {
      sendJson(response, 400, { message: "Folder must be a template or a session" });
      return;
    }
    if (!(await stat(real)).isDirectory()) {
      sendJson(response, 400, { message: "That folder does not exist" });
      return;
    }

    const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open";
    await execFileAsync(command, [real], { timeout: 10_000 });
    sendJson(response, 200, { message: `Opened ${what}` });
  } catch (error) {
    sendJson(response, 500, {
      message: `Could not open the folder: ${errorMessage(error, "file manager unavailable")}`,
    });
  }
}

async function readJsonBody(request: IncomingMessage) {
  const body = await readBody(request);
  const parsed: unknown = JSON.parse(body.toString("utf8") || "{}");
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function readTurn(value: unknown): TurnInfo {
  const turn = (value ?? {}) as Partial<TurnInfo>;
  return {
    kind: "message",
    text: typeof turn.text === "string" ? turn.text : "",
    inputsChanged: Array.isArray(turn.inputsChanged)
      ? turn.inputsChanged.filter((item): item is string => typeof item === "string")
      : [],
  };
}

/**
 * Start the next turn of a session. A model, effort or limit change rides along;
 * a model or effort change is checked against what the CLI offers, and both are
 * recorded as the session's config. The CLI itself never changes within a
 * session. Only one run may be in progress.
 */
async function startRun(request: IncomingMessage, response: ServerResponse) {
  try {
    const body = await readJsonBody(request);
    if (!isId(body.workspaceId)) throw new Error("Pass the workspaceId of a session");
    const workspaceId = body.workspaceId;
    const prompt = typeof body.prompt === "string" ? body.prompt : undefined;
    const workspace = (await listWorkspaces()).find((entry) => entry.id === workspaceId);
    if (!workspace) throw new Error(`Session ${workspaceId} not found`);
    // Absent means the session's own; out of range is clamped.
    const timeoutMinutes = body.timeoutMinutes === undefined ? workspace.timeoutMinutes : clampRunTimeout(body.timeoutMinutes);

    const change = (body.agent ?? null) as Partial<AgentSelection> | null;
    let agent: AgentSelection | undefined;
    if (change && (change.model !== workspace.agent.model || change.variant !== workspace.agent.variant)) {
      agent = {
        ...workspace.agent,
        model: typeof change.model === "string" ? change.model : null,
        variant: typeof change.variant === "string" ? change.variant : null,
      };
      const problem = checkAgentSelection(agent, await discoverAgentClis());
      if (problem) throw new Error(problem);
    }
    if (agent || timeoutMinutes !== workspace.timeoutMinutes) {
      if (await activeRun()) throw new Error("A run is already in progress — stop it before starting another");
      await updateWorkspaceConfig(workspaceId, { agent, timeoutMinutes });
    }

    const record = await launchRun({
      workspaceId,
      prompt,
      resume: body.resume !== false,
      timeoutMinutes,
      turn: readTurn(body.turn),
    });
    sendJson(response, 201, {
      runId: record.runId,
      workspaceId: record.workspaceId,
      message: `Sent to ${describeAgent(record.agent)} · ${timeoutMinutes}m limit`,
    });
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, "Could not start the turn") });
  }
}

/** Server-sent events: derived run state, pushed as the events file grows. */
function streamRun(
  response: ServerResponse,
  workspaceId: string,
  runId: string,
) {
  response.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
  });

  const send = (event: string, data: unknown) => {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const unwatch = watchRun(
    workspaceId,
    runId,
    (update) => send("update", { runId, workspaceId, ...update }),
    () => {
      send("end", { runId, workspaceId });
      response.end();
    },
  );
  response.on("close", unwatch);
}

const RUN_ROUTE = /^\/api\/runs\/([^/]+)\/([^/]+)(\/events|\/stop|\/feed\/\d+)?$/;

function handleRunRoute(
  request: IncomingMessage,
  response: ServerResponse,
  match: RegExpMatchArray,
) {
  const [, workspaceId, runId, suffix] = match;
  if (!isId(workspaceId) || !isId(runId)) {
    sendJson(response, 400, { message: "Invalid workspace or run id" });
    return;
  }

  if (suffix === "/events") {
    streamRun(response, workspaceId, runId);
    return;
  }
  if (suffix?.startsWith("/feed/")) {
    guard(readFeedItem(workspaceId, runId, Number(suffix.slice(6)))
      .then((item) => sendJson(response, 200, item))
      .catch((error: unknown) => sendJson(response, 404, {
        message: errorMessage(error, "Event not found"),
      })), response, "Reading the event");
    return;
  }
  if (suffix === "/stop") {
    if (request.method !== "POST") {
      sendJson(response, 405, { message: "Use POST to stop a run" });
      return;
    }
    guard(stopRun(workspaceId, runId)
      .then((record) => sendJson(response, 200, { message: `Run ${record.status}` }))
      .catch((error: unknown) => sendJson(response, 400, {
        message: errorMessage(error, "Could not stop the run"),
      })), response, "Stopping the run");
    return;
  }
  guard(readRun(workspaceId, runId)
    .then((summary) => sendJson(response, 200, summary))
    .catch((error: unknown) => sendJson(response, 404, {
      message: errorMessage(error, "Run not found"),
    })), response, "Reading the run");
}

const OUTPUT_TYPES: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".obj": "text/plain; charset=utf-8",
  ".mtl": "text/plain; charset=utf-8",
  ".ply": "application/octet-stream",
  ".stl": "model/stl",
  ".blend": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
};

/** Stream one file a run produced, so the viewport can load it. */
async function sendOutputFile(
  response: ServerResponse,
  workspaceId: string,
  relativePath: string,
) {
  try {
    const file = await outputFilePath(workspaceId, relativePath);
    const { size, mtime } = await stat(file);
    response.writeHead(200, {
      "Content-Type": OUTPUT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "Content-Length": size,
      "Last-Modified": mtime.toUTCString(),
      // Outputs are rewritten in place by later runs, so never cache them.
      "Cache-Control": "no-store",
    });
    await new Promise<void>((settle, fail) => {
      const stream = createReadStream(file);
      stream.on("error", fail);
      stream.on("end", () => settle());
      stream.pipe(response);
    });
  } catch (error) {
    if (response.headersSent) response.end();
    else sendJson(response, 404, {
      message: error instanceof Error ? error.message : "Output not found",
    });
  }
}

/**
 * Run a handler without ever letting it reject into the void: an unhandled
 * rejection ends the dev server process, taking any run in flight with it.
 */
function guard(work: Promise<unknown>, response: ServerResponse, what: string) {
  work.catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "unknown error";
    console.error(`[local-ui-api] ${what} failed:`, error);
    if (response.headersSent) response.end();
    else sendJson(response, 500, { message: `${what} failed: ${message}` });
  });
}

/** Install once per server process, so one missed `catch` cannot kill a live run. */
export function installCrashGuard() {
  const flag = "__localUiApiCrashGuard";
  const scope = globalThis as Record<string, unknown>;
  if (scope[flag]) return;
  scope[flag] = true;
  process.on("unhandledRejection", (reason) => {
    console.error("[local-ui-api] unhandled rejection (server kept alive):", reason);
  });
}

/** Renaming and discarding a session. Ids are validated by shape before any path is built. */
async function sessionAction(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
  action: string,
) {
  try {
    const body = await readJsonBody(request);
    if (action === "discard") {
      if ((await activeRun())?.workspaceId === id) {
        sendJson(response, 409, { message: "That session has a turn in progress" });
        return;
      }
      sendJson(response, 200, { message: `Moved to ${await discardWorkspace(id)}` });
      return;
    }
    const title = typeof body.title === "string" ? body.title : "";
    sendJson(response, 200, { title: await renameWorkspace(id, title) });
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, `Could not ${action} the session`) });
  }
}

/** Renaming, duplicating and discarding a template from the Load menu. */
async function templateAction(
  request: IncomingMessage,
  response: ServerResponse,
  id: string,
  action: string,
) {
  try {
    const body = await readJsonBody(request);
    if (action === "rename") {
      sendJson(response, 200, { name: await renameTemplate(id, typeof body.title === "string" ? body.title : "") });
    } else if (action === "duplicate") {
      const copy = await duplicateTemplate(id);
      sendJson(response, 201, { id: copy, message: `Copied template to ${copy}` });
    } else {
      sendJson(response, 200, { message: `Moved to ${await discardTemplate(id)}` });
    }
  } catch (error) {
    sendJson(response, 400, { message: errorMessage(error, `Could not ${action} the template`) });
  }
}

/** True when the request came from the page this server is serving. */
function isLocalUiRequest(request: IncomingMessage) {
  const origin = request.headers.origin;
  if (request.headers["sec-fetch-site"] === "cross-site") return false;
  if (origin && origin !== `http://${request.headers.host}` && origin !== `https://${request.headers.host}`) {
    return false;
  }
  return true;
}

function badId(response: ServerResponse) {
  sendJson(response, 400, { message: "Invalid id" });
}

export function handleApiRequest(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (!pathname.startsWith("/api/")) {
    next();
    return;
  }

  const mutating = request.method !== "GET";
  if (mutating && (!isLocalUiRequest(request) || request.headers["content-type"] === undefined)) {
    sendJson(response, 403, { message: "Use the local editor for this action" });
    return;
  }
  const get = request.method === "GET";
  const post = request.method === "POST";

  // What this server can do on its own machine, so the UI can disable what would
  // not work for a browser elsewhere (hostDesktop.ts). No paths: the UI never
  // needs to know where on the server anything lives.
  if (pathname === "/api/host" && get) {
    guard(hostDesktop().then((desktop) => sendJson(response, 200, desktop)), response, "Reading the host");
    return;
  }

  if (pathname === "/api/agent-clis" && get) {
    guard(listAgentClis(request, response), response, "Listing agent CLIs");
    return;
  }

  // Templates -------------------------------------------------------------
  if (pathname === "/api/templates") {
    if (get) guard(listTemplates().then((templates) => sendJson(response, 200, { templates })), response, "Listing templates");
    else if (post) guard(saveTemplate(request, response), response, "Saving the template");
    else sendJson(response, 405, { message: "Use GET or POST" });
    return;
  }
  const templateAct = pathname.match(/^\/api\/templates\/([^/]+)\/(rename|duplicate|discard)$/);
  if (templateAct) {
    const [, id, action] = templateAct;
    if (!isId(id)) return badId(response);
    if (!post) {
      sendJson(response, 405, { message: "Use POST for template actions" });
      return;
    }
    guard(templateAction(request, response, id, action), response, `The template ${action}`);
    return;
  }
  const templateMatch = pathname.match(/^\/api\/templates\/([^/]+)(?:\/files\/([^/]+))?$/);
  if (templateMatch && get) {
    const [, id, file] = templateMatch;
    if (!isId(id)) return badId(response);
    if (file) {
      guard(Promise.resolve().then(() => sendFile(response, templateImage(id, file), "image/png")), response, "Reading the template image");
      return;
    }
    guard(readTemplate(id)
      .then((template) => sendJson(response, 200, template))
      .catch(() => sendJson(response, 404, { message: `Template ${id} not found` })), response, "Reading the template");
    return;
  }

  // Sessions --------------------------------------------------------------
  if (pathname === "/api/sessions" && post) {
    guard(startSession(request, response), response, "Launching the session");
    return;
  }
  if (pathname === "/api/workspaces" && get) {
    guard(listWorkspaces().then((workspaces) => sendJson(response, 200, { workspaces })), response, "Listing sessions");
    return;
  }
  const sessionMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/(session|inputs|rename|discard)(?:\/([^/]+))?$/);
  if (sessionMatch) {
    const [, id, what, file] = sessionMatch;
    if (!isId(id)) return badId(response);
    if (what === "session" && get) {
      guard(readSession(response, id), response, "Reading the session");
    } else if (what === "inputs" && get && file) {
      guard(Promise.resolve().then(() => sendFile(response, workspaceImage(id, file), "image/png")), response, "Reading the input image");
    } else if (what === "inputs" && post && !file) {
      guard(updateInputs(request, response, id), response, "Updating the inputs");
    } else if ((what === "rename" || what === "discard") && post && !file) {
      guard(sessionAction(request, response, id, what), response, `The ${what} action`);
    } else {
      sendJson(response, 405, { message: "Unsupported method" });
    }
    return;
  }

  const outputMatch = pathname.match(/^\/api\/workspaces\/([^/]+)\/outputs(?:\/(.+))?$/);
  if (outputMatch && get) {
    const [, workspaceId, filePath] = outputMatch;
    if (!isId(workspaceId)) return badId(response);
    if (filePath) {
      guard(sendOutputFile(response, workspaceId, decodeURIComponent(filePath)), response, "Reading the output");
      return;
    }
    guard(listOutputs(workspaceId)
      .then((files) => sendJson(response, 200, { files })), response, "Listing outputs");
    return;
  }

  // Runs ------------------------------------------------------------------
  if (pathname === "/api/runs/active" && get) {
    guard(activeRun()
      .then((current) => (current ? readRun(current.workspaceId, current.runId) : null))
      .then((summary) => sendJson(response, 200, { run: summary }))
      .catch(() => sendJson(response, 200, { run: null })), response, "Reading the active run");
    return;
  }
  if (pathname === "/api/runs" && post) {
    guard(startRun(request, response), response, "Starting the turn");
    return;
  }
  const runMatch = pathname.match(RUN_ROUTE);
  if (runMatch) {
    handleRunRoute(request, response, runMatch);
    return;
  }

  // Study recordings ------------------------------------------------------
  if (pathname === "/api/study/log" && post) {
    guard(readJsonBody(request)
      .then((body) => appendStudyEvents(body.recording, body.events))
      .then((count) => sendJson(response, 200, { count }))
      .catch((error: unknown) => sendJson(response, 400, {
        message: errorMessage(error, "Could not record the events"),
      })), response, "Recording study events");
    return;
  }

  if (pathname === "/api/open-folder" && post) {
    // A file-manager action only ever comes from the editor's own fetch.
    if (request.headers["content-type"] !== "application/json") {
      sendJson(response, 403, { message: "Open the folder from the local editor" });
      return;
    }
    guard(openFolder(request, response), response, "Opening the folder");
    return;
  }

  next();
}
