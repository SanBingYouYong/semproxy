import { Check, Lock, MessageSquare, SlidersHorizontal, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import {
  AGENT_CLIS,
  DEFAULT_AGENT_CLI_ID,
  RUN_TIMEOUT_MINUTES,
  UI_TAB_TITLE,
  clampRunTimeout,
  findAgentCli,
  startingEffort,
  type SessionTask,
} from "../ui.config";
import { errorText, fetchImageFile, getJson, postForm, postJson } from "./client";
import { foldersUnavailable } from "./state/hostFolders";
import { ChatPanel, type QueuedMessage } from "./components/ChatPanel";
import { InputStrip, type RenderImage } from "./components/InputStrip";
import { PropertiesPanel } from "./components/PropertiesPanel";
import { SceneEditor } from "./components/SceneEditor";
import { SessionSidebar } from "./components/SessionSidebar";
import { SettingsMenu } from "./components/SettingsMenu";
import { ViewportToolbar } from "./components/ViewportToolbar";
import { BOX_COLORS, DEFAULT_PROMPT, INITIAL_BOXES } from "./data";
import { boxHistoryReducer, createBoxHistory, type BoxAction } from "./state/boxHistory";
import { boxChanges } from "./state/studyEvents";
import { logEvent, logSettled, startRecording, stopRecording, useLoggedChange, useRecordingOn } from "./state/studyLog";
import { DRAFT_FILE, draftFileText, parseDraftFile, splitBoxes } from "./state/draftBoxes";
import { mirroredBox, type MirrorAxis } from "./state/mirrorBox";
import { chooseModel, modelUrl as outputUrl } from "./state/modelUrl";
import {
  composeTurnMessage,
  describeInputChanges,
  inputSignature,
  makePayload,
  type ComparableInputs,
  type InputState,
} from "./state/sessionInputs";
import { sessionTitle } from "./state/sessionTitle";
import { DEFAULT_VIEW_TRANSFORM, findViewTransform, type ViewTransform } from "./state/viewTransform";
import { DEFAULT_SCENE_LIGHTING, findSceneLighting, type SceneLighting } from "./state/sceneLighting";
import type {
  AgentCliStatus,
  AgentSelection,
  HostInfo,
  OutputFile,
  ReferenceImage,
  RunSummary,
  RunUpdatePayload,
  RunView,
  SceneDisplay,
  SemanticBox,
  SessionDetail,
  TemplateSummary,
  TransformMode,
  TransformSpace,
  Vec3,
  WorkspaceSummary,
} from "./types";

const SUPPORTED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MODEL_FILE = /\.(glb|gltf)$/i;
const RENDER_FILE = /\.(png|jpe?g|webp)$/i;

function makeId(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function readPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writePreference(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* Preferences are a convenience; storage may be unavailable. */ }
}

function readQueue(): Record<string, QueuedMessage[]> {
  try {
    const parsed: unknown = JSON.parse(readPreference("proxy-studio-queue") ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, QueuedMessage[]> : {};
  } catch { return {}; }
}

function asView(summary: RunSummary): RunView {
  return { ...summary, now: Date.now(), updatedAt: Date.now() };
}

/** What the draft was when a session was opened over it, to come back to. The
 *  launch config is not part of it: that belongs to the next launch, wherever it
 *  is made from. */
interface DraftStash {
  prompt: string;
  images: ReferenceImage[];
  boxes: SemanticBox[];
}

type Notice = { kind: "success" | "error"; text: string } | null;

function App() {
  // Appearance -------------------------------------------------------------
  const [theme, setTheme] = useState<"dark" | "light">(() => readPreference("proxy-studio-theme") === "dark" ? "dark" : "light");
  const [viewTransform, setViewTransform] = useState<ViewTransform>(
    () => findViewTransform(readPreference("proxy-studio-view-transform"))?.id ?? DEFAULT_VIEW_TRANSFORM,
  );
  const [lighting, setLighting] = useState<SceneLighting>(
    () => findSceneLighting(readPreference("proxy-studio-lighting"))?.id ?? DEFAULT_SCENE_LIGHTING,
  );
  const [customBackground, setCustomBackground] = useState<string | null>(() => {
    const saved = readPreference("proxy-studio-background");
    return saved && /^#[0-9a-f]{6}$/i.test(saved) ? saved : null;
  });
  const backgroundColor = customBackground ?? (theme === "dark" ? "#111516" : "#edf1f3");
  const [stripHeight, setStripHeight] = useState(() => Number(readPreference("proxy-studio-strip-height")) || 200);
  const [briefWidth, setBriefWidth] = useState(() => Number(readPreference("proxy-studio-brief-width")) || 300);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    writePreference("proxy-studio-theme", theme);
  }, [theme]);
  useEffect(() => writePreference("proxy-studio-background", customBackground), [customBackground]);
  useEffect(() => writePreference("proxy-studio-view-transform", viewTransform), [viewTransform]);
  useEffect(() => writePreference("proxy-studio-lighting", lighting), [lighting]);
  useEffect(() => writePreference("proxy-studio-strip-height", String(stripHeight)), [stripHeight]);
  useEffect(() => writePreference("proxy-studio-brief-width", String(briefWidth)), [briefWidth]);
  useEffect(() => { document.title = UI_TAB_TITLE; }, []);

  // Composer ---------------------------------------------------------------
  const [prompt, setPrompt] = useState(DEFAULT_PROMPT);
  const [images, setImages] = useState<ReferenceImage[]>([]);
  const [history, applyBoxAction] = useReducer(boxHistoryReducer, INITIAL_BOXES, createBoxHistory);
  const { boxes, selectedId } = history.present;
  const historyRef = useRef(history);
  historyRef.current = history;
  /** Open from a drag's `begin` to its `end`, when its per-frame updates are not recorded. */
  const editOpen = useRef(false);
  /** Who opened the edit: a gizmo drag in the viewport, or a field in the inspector. */
  const editVia = useRef<"gizmo" | "properties">("gizmo");
  /** Every box action goes through here, so a study recording sees each one. */
  const dispatch = useCallback((action: BoxAction) => {
    const { present } = historyRef.current;
    if (action.type === "begin") editOpen.current = true;
    else if (action.type === "end" || action.type === "undo" || action.type === "redo" || action.type === "load") editOpen.current = false;
    switch (action.type) {
      case "select": logEvent("box_select", { id: action.id }); break;
      case "add": logEvent("box_add", { box: action.box }); break;
      case "remove": logEvent("box_remove", { box: present.boxes.find((box) => box.id === present.selectedId) ?? null }); break;
      case "undo": case "redo": logEvent(`box_${action.type}`); break;
      case "accept": logEvent("drafts_accept", { ids: action.ids ?? null }); break;
      case "drafts": logEvent("drafts_sync", { count: action.boxes.length, tag: action.tag }); break;
      case "load": logEvent("boxes_load", { count: action.boxes.length }); break;
      // Typing a name or a number lands as one event once it settles.
      case "update":
        if (!editOpen.current) logSettled(`box:${action.id}:${Object.keys(action.patch).join(",")}`, "box_update", { id: action.id, patch: action.patch });
        break;
    }
    applyBoxAction(action);
  }, []);

  // A gizmo drag is recorded once as its net change (`box_drag`), and so is a
  // stay in an inspector field, from focusing it to leaving it (`property_edit`).
  const editStart = useRef<{ since: number; boxes: SemanticBox[]; via: "gizmo" | "properties" } | null>(null);
  useEffect(() => {
    if (history.transaction) {
      editStart.current ??= { since: Date.now(), boxes: history.transaction.boxes, via: editVia.current };
      return;
    }
    if (!editStart.current) return;
    const { since, boxes: before, via } = editStart.current;
    editStart.current = null;
    const changes = boxChanges(before, history.present.boxes);
    if (changes.length) logEvent(via === "gizmo" ? "box_drag" : "property_edit", { since, ms: Date.now() - since, changes });
  }, [history.transaction]);
  const { fixed: fixedBoxes, drafts: pendingDrafts } = useMemo(() => splitBoxes(boxes), [boxes]);
  const [dropError, setDropError] = useState("");
  const [mode, setMode] = useState<TransformMode>("translate");
  const [space, setSpace] = useState<TransformSpace>("local");
  const [snapping, setSnapping] = useState(() => readPreference("proxy-studio-snapping") !== "0");
  const [isDragging, setIsDragging] = useState(false);
  const [viewRevision, setViewRevision] = useState(0);
  /** The open Mirror tool: the axis being previewed and the box whose centre
   *  the plane goes through (null: the world origin). Null while closed. */
  const [mirror, setMirror] = useState<{ axis: MirrorAxis | null; pivotId: string | null } | null>(null);
  const [mirrorCopy, setMirrorCopy] = useState(true);
  const pendingEdit = !!history.transaction && JSON.stringify(history.transaction.boxes) !== JSON.stringify(boxes);

  // Launch config ----------------------------------------------------------
  // What the next launch — modeling or drafting — runs with, with any CLI.
  // Opening a session never changes it, so editing it during a drafting session
  // only affects what Start modeling launches.
  const [agentCliId, setAgentCliId] = useState(
    () => findAgentCli(readPreference("proxy-studio-agent-cli"))?.id ?? DEFAULT_AGENT_CLI_ID,
  );
  const [agentModel, setAgentModel] = useState<string | null>(null);
  const [agentVariant, setAgentVariant] = useState<string | null>(null);
  const [timeoutMinutes, setTimeoutMinutes] = useState(
    () => clampRunTimeout(readPreference("proxy-studio-run-timeout") ?? RUN_TIMEOUT_MINUTES),
  );
  const [cliStatuses, setCliStatuses] = useState<AgentCliStatus[] | null>(null);
  const [detecting, setDetecting] = useState(true);
  const [detectError, setDetectError] = useState<string | null>(null);
  const agentStatus = cliStatuses?.find((status) => status.id === agentCliId) ?? null;
  const selectedModel = agentStatus?.models.find((model) => model.id === agentModel) ?? null;
  useEffect(() => writePreference("proxy-studio-run-timeout", String(timeoutMinutes)), [timeoutMinutes]);

  // Session config ---------------------------------------------------------
  // The open session's own config. Its CLI is the one it was launched with and
  // never changes; model, effort and limit can, and apply from its next turn.
  const [sessionModel, setSessionModel] = useState<string | null>(null);
  const [sessionVariant, setSessionVariant] = useState<string | null>(null);
  const [sessionLimit, setSessionLimit] = useState(RUN_TIMEOUT_MINUTES);

  function adoptSessionConfig(agent: AgentSelection, limit: number) {
    setSessionModel(agent.model);
    setSessionVariant(agent.variant);
    setSessionLimit(limit);
  }

  // Sessions ---------------------------------------------------------------
  const [sessions, setSessions] = useState<WorkspaceSummary[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  /** The open session; null while the draft is open. */
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [session, setSession] = useState<SessionDetail | null>(null);
  /** The open session's inputs as last written — what the agent currently reads. */
  const [baseline, setBaseline] = useState<ComparableInputs | null>(null);
  const draftRef = useRef<DraftStash | null>(null);
  const loadToken = useRef(0);
  const [rightTab, setRightTab] = useState<"props" | "chat">("props");
  /** Problems reading the drafting agent's bbox.json, shown in the chat. */
  const [draftProblems, setDraftProblems] = useState<string[]>([]);
  const [stripMode, setStripMode] = useState<"inputs" | "renders">("inputs");
  const [notice, setNotice] = useState<Notice>(null);

  // The followed run: whichever turn is live, streamed over SSE.
  const [run, setRun] = useState<RunView | null>(null);
  const [runLive, setRunLive] = useState(true);
  const streamRef = useRef<EventSource | null>(null);
  const [launching, setLaunching] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [queue, setQueue] = useState<Record<string, QueuedMessage[]>>(readQueue);
  // Unsent chat text per session: the chat panel unmounts while Properties is open.
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>({});
  const interrupted = useRef(new Set<string>());
  useEffect(() => writePreference("proxy-studio-queue", JSON.stringify(queue)), [queue]);

  // Outputs ----------------------------------------------------------------
  const [outputs, setOutputs] = useState<OutputFile[]>([]);
  /** A model picked in the toolbar; unpicked, the newest one written is shown. */
  const [pickedModel, setPickedModel] = useState<string | null>(null);
  const [showBoxes, setShowBoxes] = useState(true);
  const [showModel, setShowModel] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [modelLit, setModelLit] = useState(false);
  const modelFiles = outputs.filter((file) => MODEL_FILE.test(file.path));
  const modelPath = chooseModel(modelFiles, pickedModel);
  const modelUrl = sessionId ? outputUrl(sessionId, modelFiles.find((file) => file.path === modelPath)) : null;
  const renders: RenderImage[] = sessionId
    ? outputs.filter((file) => RENDER_FILE.test(file.path))
      .map((file) => ({ path: file.path, url: outputUrl(sessionId, file) ?? "", modifiedAt: file.modifiedAt }))
    : [];
  const newestRender = renders.reduce((latest, render) => Math.max(latest, Date.parse(render.modifiedAt) || 0), 0);
  const display: SceneDisplay = !modelUrl ? "boxes" : showBoxes && showModel ? "both" : showModel ? "model" : "boxes";

  const openSummary = sessions.find((entry) => entry.id === sessionId) ?? null;
  const sessionTask: SessionTask | null = sessionId ? (session?.workspace.task ?? openSummary?.task ?? "model") : null;
  const isDraftSession = sessionTask === "draft";
  const sessionBusy = !!run && run.status === "running" && run.workspaceId === sessionId;
  const locked = sessionBusy;
  const otherBusy = run?.status === "running" && run.workspaceId !== sessionId ? run.workspaceId : null;

  /** `window.confirm`, recorded with its answer and how long it took. */
  function ask(question: string) {
    const since = Date.now();
    const answer = window.confirm(question);
    logEvent("confirm", { question: question.split("\n")[0], answer, since, ms: Date.now() - since });
    return answer;
  }

  function flash(kind: "success" | "error", text: string) {
    setNotice({ kind, text });
  }

  const [host, setHost] = useState<HostInfo | null>(null);
  useEffect(() => {
    // Until it answers, the buttons behave as they always did.
    getJson<HostInfo>("/api/host").then(setHost, () => {});
  }, []);
  useEffect(() => {
    if (notice?.kind !== "success") return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  // Detection --------------------------------------------------------------
  async function detectAgentClis(refresh = false) {
    setDetecting(true);
    try {
      const result = await getJson<{ clis: AgentCliStatus[] }>(`/api/agent-clis${refresh ? "?refresh=1" : ""}`);
      setCliStatuses(result.clis);
      setDetectError(null);
    } catch (error) {
      setCliStatuses(null);
      setDetectError(`Could not detect agent CLIs: ${errorText(error, "unknown error")}`);
    } finally {
      setDetecting(false);
    }
  }
  useEffect(() => { void detectAgentClis(); }, []);

  // Adopt the detected default whenever the current model is not on offer, which
  // covers the first detection, a CLI switch, and a refresh that dropped a model.
  useEffect(() => {
    if (!agentStatus) return;
    if (agentModel && agentStatus.models.some((model) => model.id === agentModel)) return;
    setAgentModel(agentStatus.defaultModel);
    const model = agentStatus.models.find((candidate) => candidate.id === agentStatus.defaultModel);
    setAgentVariant(startingEffort(model?.variants ?? [], agentStatus.defaultVariant));
  }, [agentStatus, agentModel]);

  function selectAgentModel(id: string) {
    setAgentModel(id);
    const model = agentStatus?.models.find((candidate) => candidate.id === id);
    setAgentVariant(startingEffort(
      model?.variants ?? [],
      id === agentStatus?.defaultModel ? agentStatus.defaultVariant : null,
    ));
  }

  function selectAgentCli(id: string) {
    setAgentCliId(id);
    setAgentModel(null);
    setAgentVariant(null);
    writePreference("proxy-studio-agent-cli", id);
  }

  const agent = useMemo<AgentSelection>(() => {
    const cli = findAgentCli(agentCliId) ?? AGENT_CLIS[0];
    return {
      cliId: cli.id,
      binary: cli.binary,
      model: selectedModel?.id ?? null,
      variant: selectedModel && agentVariant && selectedModel.variants.includes(agentVariant) ? agentVariant : null,
    };
  }, [agentCliId, selectedModel, agentVariant]);

  const sessionCliId = session?.workspace.agent.cliId ?? null;
  const sessionStatus = cliStatuses?.find((status) => status.id === sessionCliId) ?? null;
  function selectSessionModel(id: string) {
    setSessionModel(id);
    const model = sessionStatus?.models.find((candidate) => candidate.id === id);
    setSessionVariant((variant) => (variant && model?.variants.includes(variant) ? variant : null));
  }

  // Inputs as the agent sees them ------------------------------------------
  const current = useMemo<ComparableInputs>(() => ({
    prompt,
    boxes,
    images: images.map((image) => ({ key: image.id, fileName: image.file.name, description: image.description })),
  }), [prompt, boxes, images]);
  const dirty = !!sessionId && !!baseline && inputSignature(current) !== inputSignature(baseline);
  const pendingChanges = useMemo(
    () => (dirty && baseline ? describeInputChanges(baseline, current) : []),
    [dirty, baseline, current],
  );

  /**
   * The composer's inputs as the multipart form every package is written from.
   * Draft boxes are never part of the package; with `withDrafts` they ride along
   * separately, to be written to a drafting session's `outputs/bbox.json`.
   */
  function inputForm(extra: Record<string, string> = {}, boxList = boxes, withDrafts = false) {
    const { fixed, drafts } = splitBoxes(boxList);
    const payload = makePayload(
      prompt,
      agent,
      images.map(({ file, description }) => ({ fileName: file.name, mimeType: file.type, sizeBytes: file.size, description })),
      fixed,
    );
    const uiState: InputState = {
      version: 1,
      prompt,
      boxes: fixed,
      images: images.map(({ file, description }) => ({ fileName: file.name, description })),
    };
    const body = new FormData();
    body.append("payload", JSON.stringify(payload));
    body.append("uiState", JSON.stringify(uiState));
    images.forEach(({ file }) => body.append("images", file, file.name));
    if (withDrafts) body.append("drafts", draftFileText(drafts));
    Object.entries(extra).forEach(([key, value]) => body.append(key, value));
    return body;
  }

  /** Swap the composer's images, releasing the previews nothing else holds. */
  function replaceImages(next: ReferenceImage[], keep: ReferenceImage[] = []) {
    const kept = new Set([...next, ...keep].map((image) => image.previewUrl));
    images.forEach((image) => { if (!kept.has(image.previewUrl)) URL.revokeObjectURL(image.previewUrl); });
    setImages(next);
  }

  /** Put a saved package into the composer; images are fetched back as files. */
  async function loadInputs(state: InputState, imageUrl: (file: string) => string, token: number, drafts: SemanticBox[] = []) {
    const loaded: ReferenceImage[] = [];
    for (const [index, image] of state.images.entries()) {
      const file = await fetchImageFile(imageUrl(image.file ?? `image_${index + 1}.png`), image.fileName);
      loaded.push({ id: makeId("image"), file, previewUrl: URL.createObjectURL(file), description: image.description });
    }
    if (token !== loadToken.current) {
      loaded.forEach((image) => URL.revokeObjectURL(image.previewUrl));
      return null;
    }
    const boxList = [...state.boxes.map((box) => ({ ...box, draft: false })), ...drafts];
    setPrompt(state.prompt);
    replaceImages(loaded, draftRef.current?.images);
    dispatch({ type: "load", boxes: boxList });
    setDropError("");
    return {
      prompt: state.prompt,
      boxes: boxList,
      images: loaded.map((image) => ({ key: image.id, fileName: image.file.name, description: image.description })),
    } satisfies ComparableInputs;
  }

  // Loading ----------------------------------------------------------------
  const loadSessions = useCallback(async () => {
    try {
      setSessions((await getJson<{ workspaces: WorkspaceSummary[] }>("/api/workspaces")).workspaces);
    } catch { /* The list keeps its last reading. */ }
  }, []);
  useEffect(() => { void loadSessions(); }, [loadSessions]);

  async function loadTemplates(quiet = false) {
    if (!quiet) setTemplates(null);
    try {
      setTemplates((await getJson<{ templates: TemplateSummary[] }>("/api/templates")).templates);
    } catch (error) {
      setTemplates([]);
      flash("error", `Could not read the templates: ${errorText(error, "unknown error")}`);
    }
  }

  async function loadOutputs(workspaceId: string) {
    try {
      const { files } = await getJson<{ files: OutputFile[] }>(`/api/workspaces/${workspaceId}/outputs`);
      setOutputs((previous) => {
        const hadModel = previous.some((file) => MODEL_FILE.test(file.path));
        if (!hadModel && files.some((file) => MODEL_FILE.test(file.path))) setShowModel(true);
        return files;
      });
    } catch { /* The viewport simply keeps showing the boxes. */ }
  }

  async function refreshSession(workspaceId: string) {
    try {
      const detail = await getJson<SessionDetail>(`/api/workspaces/${workspaceId}/session`);
      // Only if it is still the open session by the time the answer arrives.
      if (sessionIdRef.current === workspaceId) setSession(detail);
    } catch { /* Keep what is shown. */ }
  }
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  function confirmLeaving() {
    if (!dirty) return true;
    return ask("This session has input edits that have not been sent. Discard them?");
  }

  function stashDraft() {
    if (sessionId !== null) return;
    draftRef.current = { prompt, images, boxes };
  }

  async function selectSession(id: string) {
    if (id === sessionId) return;
    if (!confirmLeaving()) return;
    logEvent("session_open", { id });
    stashDraft();
    const token = ++loadToken.current;
    setSessionId(id);
    setSession(null);
    setBaseline(null);
    setOutputs([]);
    setPickedModel(null);
    setChatError(null);
    setDraftProblems([]);
    setRightTab("chat");
    setStripMode("inputs");
    try {
      const detail = await getJson<SessionDetail>(`/api/workspaces/${id}/session`);
      if (token !== loadToken.current) return;
      setSession(detail);
      adoptSessionConfig(detail.workspace.agent, detail.workspace.timeoutMinutes);
      // A drafting session's drafts are its agent's bbox.json, read in beside the fixed boxes.
      let drafts: SemanticBox[] = [];
      if (detail.draftFile) {
        const parsed = parseDraftFile(detail.draftFile.text, detail.inputs.boxes.length, BOX_COLORS, [], () => makeId("box"));
        drafts = parsed.boxes ?? [];
        setDraftProblems(parsed.problems);
        draftSynced.current = `${id}:${detail.draftFile.modifiedAt}`;
      }
      const loaded = await loadInputs(detail.inputs, (file) => `/api/workspaces/${id}/inputs/${file}`, token, drafts);
      if (loaded) setBaseline(loaded);
      void loadOutputs(id);
      setViewRevision((value) => value + 1);
    } catch (error) {
      if (token === loadToken.current) flash("error", `Could not open the session: ${errorText(error, "unknown error")}`);
    }
  }

  function openDraft(stash: DraftStash | null) {
    logEvent("draft_open", { fresh: stash === null });
    ++loadToken.current;
    setSessionId(null);
    setSession(null);
    setBaseline(null);
    setOutputs([]);
    setPickedModel(null);
    setRightTab("props");
    setStripMode("inputs");
    setChatError(null);
    setDraftProblems([]);
    const next = stash ?? { prompt: "", images: [], boxes: [] };
    setPrompt(next.prompt);
    replaceImages(next.images);
    dispatch({ type: "load", boxes: next.boxes });
    draftRef.current = null;
  }

  function selectDraft() {
    if (sessionId === null) return;
    if (!confirmLeaving()) return;
    openDraft(draftRef.current);
  }

  function newDraft() {
    if (sessionId === null && (prompt.trim() || images.length || boxes.length)
      && !ask("Start a fresh draft? The current draft is not saved anywhere.")) return;
    if (sessionId !== null && !confirmLeaving()) return;
    openDraft(null);
  }

  async function loadTemplate(id: string) {
    if (sessionId !== null && !confirmLeaving()) return;
    if (sessionId === null && (prompt.trim() || images.length || boxes.length)
      && !ask("Replace the current draft with this template?")) return;
    openDraft(null);
    logEvent("template_load", { id });
    const token = loadToken.current;
    try {
      const template = await getJson<{ inputs: InputState; agent: AgentSelection | null }>(`/api/templates/${id}`);
      if (token !== loadToken.current) return;
      if (template.agent && findAgentCli(template.agent.cliId)) {
        setAgentCliId(template.agent.cliId);
        setAgentModel(template.agent.model);
        setAgentVariant(template.agent.variant);
      }
      await loadInputs(template.inputs, (file) => `/api/templates/${id}/files/${file}`, token);
      setViewRevision((value) => value + 1);
      flash("success", `Loaded template ${id}`);
    } catch (error) {
      flash("error", `Could not load the template: ${errorText(error, "unknown error")}`);
    }
  }

  // Runs -------------------------------------------------------------------
  // One stream per run; the server pushes derived state as events.jsonl grows.
  // Errors are left to EventSource's own reconnect — closing here is what once
  // left the old run readout frozen on "Running" after the server went away.
  function followRun(workspaceId: string, runId: string) {
    streamRef.current?.close();
    const stream = new EventSource(`/api/runs/${workspaceId}/${runId}/events`);
    streamRef.current = stream;
    stream.addEventListener("open", () => setRunLive(true));
    stream.addEventListener("update", (event) => {
      const update = JSON.parse((event as MessageEvent<string>).data) as RunUpdatePayload;
      setRunLive(true);
      setRun({ ...update, now: Date.now(), updatedAt: Date.now() });
    });
    stream.addEventListener("end", () => {
      setRunLive(true);
      stream.close();
      if (streamRef.current === stream) streamRef.current = null;
    });
    stream.onerror = () => setRunLive(false);
  }
  useEffect(() => () => streamRef.current?.close(), []);

  // A run outlives the page: pick up a live one after a reload and open its session.
  useEffect(() => {
    void (async () => {
      try {
        const { run: active } = await getJson<{ run: RunSummary | null }>("/api/runs/active");
        if (!active) return;
        setRun(asView(active));
        followRun(active.workspaceId, active.runId);
        void selectSession(active.workspaceId);
      } catch { /* No server, no run to resume. */ }
    })();
  }, []);

  // A floor under the stream: even with no connection at all, an unfinished run
  // is re-read often enough that the UI cannot sit on a stale "Running".
  useEffect(() => {
    if (!run || run.status !== "running") return;
    const poll = setInterval(() => {
      void (async () => {
        try {
          const summary = await getJson<RunSummary>(`/api/runs/${run.workspaceId}/${run.runId}`);
          setRunLive(true);
          setRun(asView(summary));
          if (summary.status === "running" && !streamRef.current) followRun(summary.workspaceId, summary.runId);
        } catch { /* Still down; the stream keeps retrying too. */ }
      })();
    }, 5000);
    return () => clearInterval(poll);
  }, [run?.status, run?.workspaceId, run?.runId]);

  // Keeps the elapsed readout moving while the agent is between events.
  useEffect(() => {
    if (run?.status !== "running") return;
    const timer = setInterval(() => setRun((value) => (value ? { ...value, now: Date.now() } : value)), 1000);
    return () => clearInterval(timer);
  }, [run?.status]);

  // Renders and models appear while a turn is still going, so look now and then.
  useEffect(() => {
    if (!sessionBusy || !sessionId) return;
    const poll = setInterval(() => void loadOutputs(sessionId), 10_000);
    return () => clearInterval(poll);
  }, [sessionBusy, sessionId]);

  // When a turn settles: refresh what it changed, and send whatever was queued
  // behind it — unless it was interrupted, when the queue waits to be sent by hand.
  const lastStatus = useRef<{ runId: string; status: string } | null>(null);
  useEffect(() => {
    if (!run) return;
    const previous = lastStatus.current;
    lastStatus.current = { runId: run.runId, status: run.status };
    if (!previous || previous.runId !== run.runId || previous.status !== "running" || run.status === "running") return;

    void loadSessions();
    if (run.workspaceId === sessionIdRef.current) {
      void loadOutputs(run.workspaceId);
      void refreshSession(run.workspaceId);
    }
    if (interrupted.current.has(run.runId)) return;
    const waiting = queue[run.workspaceId] ?? [];
    if (!waiting.length) return;
    setQueue((all) => ({ ...all, [run.workspaceId]: [] }));
    void sendMessage(run.workspaceId, waiting.map((message) => message.text).join("\n\n"));
    // Only the transition matters; the queue is read as it stands at that moment.
  }, [run?.runId, run?.status]);

  // The first time a turn's own renders show up, flip the strip to them — once per
  // turn, so switching back to the inputs is not undone by the next poll. A strip
  // already on the renders is left alone and the turn counts as shown.
  const rendersShownFor = useRef(new Set<string>());
  useEffect(() => {
    if (!run || run.workspaceId !== sessionId || rendersShownFor.current.has(run.runId)) return;
    if (newestRender < Date.parse(run.startedAt)) return;
    rendersShownFor.current.add(run.runId);
    setStripMode("renders");
  }, [run?.runId, run?.startedAt, run?.workspaceId, sessionId, newestRender]);

  // A drafting agent's bbox.json becomes the draft boxes whenever it changes on
  // disk — mid-turn too, since outputs are polled while a turn runs, so the
  // drafts appear as the agent works (inputs are locked meanwhile). Each turn's
  // syncs fold into one undo step. The composer's own write-back changes the file
  // too; that reads back identical and changes nothing.
  const draftSynced = useRef<string | null>(null);
  const draftFile = isDraftSession ? outputs.find((file) => file.path === DRAFT_FILE) : undefined;
  useEffect(() => {
    if (!sessionId || !draftFile || !baseline) return;
    const key = `${sessionId}:${draftFile.modifiedAt}`;
    if (draftSynced.current === key) return;
    draftSynced.current = key;
    const url = outputUrl(sessionId, draftFile);
    const tag = run?.workspaceId === sessionId ? run.runId : key;
    void (async () => {
      try {
        const response = await fetch(url ?? "");
        const text = await response.text();
        if (!response.ok || sessionIdRef.current !== sessionId) return;
        const parsed = parseDraftFile(text, fixedBoxes.length, BOX_COLORS, pendingDrafts, () => makeId("box"));
        setDraftProblems(parsed.problems);
        if (!parsed.boxes) return;
        const drafts = parsed.boxes;
        dispatch({ type: "drafts", boxes: drafts, tag });
        // What the agent wrote is what it now knows, so it is not an edit to announce.
        setBaseline((previous) => previous && { ...previous, boxes: [...previous.boxes.filter((box) => !box.draft), ...drafts] });
      } catch { /* The next change to the file tries again. */ }
    })();
  }, [sessionId, draftFile?.modifiedAt, !!baseline]);

  const turns = useMemo<RunView[]>(() => {
    if (!session || session.workspace.id !== sessionId) return [];
    const list = session.runs.map(asView);
    if (run && run.workspaceId === sessionId) {
      const index = list.findIndex((turn) => turn.runId === run.runId);
      if (index >= 0) list[index] = run;
      else list.push(run);
    }
    return list;
  }, [session, sessionId, run]);

  // Actions ----------------------------------------------------------------
  const commonProblem = boxes.some((box) => !box.label.trim())
    ? "Every box needs a name"
    : detecting
      ? "Detecting agent CLIs…"
      : run?.status === "running"
        ? run.workspaceId === sessionId ? "Wait for this turn to end" : "A turn is running in another session — one at a time"
        : null;
  // Pending drafts count toward modeling: starting it accepts them.
  const modelProblem = !prompt.trim() ? "Write a brief to start modeling" : commonProblem;
  const draftProblem = !prompt.trim() && !images.length ? "Write a brief or add an image to draft boxes from" : commonProblem;

  /**
   * Launch a session from the composer: modeling, or drafting boxes. Either way
   * it is a fresh workspace with a new agent session, run with the launch config.
   * Starting modeling from a drafting session accepts its pending drafts first,
   * and saves that session's inputs so it reopens as it was left.
   */
  async function launch(task: SessionTask) {
    if ((task === "model" ? modelProblem : draftProblem) || launching) return;
    const fromDraft = isDraftSession ? sessionId : null;
    const boxList = task === "model" && pendingDrafts.length ? boxes.map((box) => ({ ...box, draft: false })) : boxes;
    if (boxList !== boxes) dispatch({ type: "accept" });
    logEvent("launch", { task, fromDraft, acceptedDrafts: boxList !== boxes });
    studySnapshot("launch");
    setLaunching(true);
    try {
      const snapshot: ComparableInputs = { ...current, boxes: boxList };
      if (fromDraft && baseline && inputSignature(snapshot) !== inputSignature(baseline)) {
        await postForm(`/api/workspaces/${fromDraft}/inputs`, inputForm({}, boxList, true));
      }
      const result = await postForm<{ workspaceId: string; runId: string; message?: string }>(
        "/api/sessions",
        inputForm({ timeoutMinutes: String(timeoutMinutes), task, ...(fromDraft ? { fromDraft } : {}) }, boxList),
      );
      interrupted.current.delete(result.runId);
      adoptSessionConfig(agent, timeoutMinutes);
      if (!fromDraft) draftRef.current = null;
      ++loadToken.current;
      sessionIdRef.current = result.workspaceId;
      setSessionId(result.workspaceId);
      setSession(null);
      setBaseline(snapshot);
      setOutputs([]);
      setPickedModel(null);
      setDraftProblems([]);
      setStripMode("inputs");
      setRightTab("chat");
      logEvent("launch_done", { task, workspaceId: result.workspaceId, runId: result.runId });
      followRun(result.workspaceId, result.runId);
      await Promise.all([refreshSession(result.workspaceId), loadSessions()]);
      flash("success", result.message ?? "Launched");
    } catch (error) {
      logEvent("launch_failed", { task, message: errorText(error, "unknown error") });
      flash("error", `Could not launch: ${errorText(error, "unknown error")}`);
    } finally {
      setLaunching(false);
    }
  }

  /**
   * Start the next turn of a session. Input edits in the open session are
   * written first and announced at the top of the message.
   */
  async function sendMessage(workspaceId: string, text: string) {
    setSending(true);
    setChatError(null);
    try {
      let changes: string[] = [];
      const isOpen = workspaceId === sessionIdRef.current;
      const task = sessions.find((entry) => entry.id === workspaceId)?.task ?? "model";
      if (isOpen && dirty && baseline) {
        changes = describeInputChanges(baseline, current);
        const snapshot = current;
        await postForm(`/api/workspaces/${workspaceId}/inputs`, inputForm({}, boxes, task === "draft"));
        setBaseline(snapshot);
      }
      logEvent("message_send", { workspaceId, text, inputsChanged: changes, open: isOpen });
      if (isOpen) studySnapshot("message");
      // The session config rides along for the open session; the server checks a
      // model or effort change against what the CLI offers and records it. A queued
      // message for another session runs with that session's recorded config.
      const result = await postJson<{ workspaceId: string; runId: string; message?: string }>("/api/runs", {
        workspaceId,
        prompt: composeTurnMessage(text, changes, task, boxes.length > 0),
        turn: { text, inputsChanged: changes },
        timeoutMinutes: isOpen ? sessionLimit : undefined,
        agent: isOpen ? { model: sessionModel, variant: sessionVariant } : undefined,
      });
      logEvent("message_done", { workspaceId, runId: result.runId });
      followRun(result.workspaceId, result.runId);
      if (isOpen) void refreshSession(workspaceId);
      void loadSessions();
    } catch (error) {
      const message = errorText(error, "Could not send the message");
      logEvent("message_failed", { workspaceId, message });
      setChatError(message);
      // Keep the words: a failed send returns the message to the queue.
      setQueue((all) => ({
        ...all,
        [workspaceId]: [...(all[workspaceId] ?? []), { id: makeId("queued"), text, createdAt: Date.now() }],
      }));
    } finally {
      setSending(false);
    }
  }

  function onSend(text: string) {
    if (!sessionId) return;
    if (sessionBusy) {
      logEvent("message_queue", { workspaceId: sessionId, text });
      setQueue((all) => ({
        ...all,
        [sessionId]: [...(all[sessionId] ?? []), { id: makeId("queued"), text, createdAt: Date.now() }],
      }));
      return;
    }
    void sendMessage(sessionId, text);
  }

  async function interrupt() {
    if (!run || run.status !== "running" || stopping) return;
    setStopping(true);
    logEvent("turn_interrupt", { workspaceId: run.workspaceId, runId: run.runId });
    interrupted.current.add(run.runId);
    try {
      await postJson(`/api/runs/${run.workspaceId}/${run.runId}/stop`);
    } catch (error) {
      setChatError(errorText(error, "Could not interrupt the turn"));
    } finally {
      setStopping(false);
    }
  }

  async function sendQueued(id: string) {
    if (!sessionId) return;
    const message = (queue[sessionId] ?? []).find((item) => item.id === id);
    if (!message) return;
    logEvent("queued_send", { workspaceId: sessionId, text: message.text, interrupting: sessionBusy });
    setQueue((all) => ({ ...all, [sessionId]: (all[sessionId] ?? []).filter((item) => item.id !== id) }));
    if (sessionBusy) await interrupt();
    await sendMessage(sessionId, message.text);
  }

  async function saveTemplate(name: string) {
    logEvent("template_save", { name });
    setSavingTemplate(true);
    try {
      const result = await postForm<{ message?: string }>("/api/templates", inputForm({ name }));
      flash("success", result.message ?? "Template saved");
    } catch (error) {
      flash("error", `Could not save the template: ${errorText(error, "unknown error")}`);
    } finally {
      setSavingTemplate(false);
    }
  }

  async function templateAction(id: string, action: "rename" | "duplicate" | "discard", body: Record<string, unknown> = {}) {
    if (action === "discard") {
      const template = templates?.find((entry) => entry.id === id);
      const label = template?.name ? `"${template.name}"` : id;
      if (!ask(`Delete template ${label}?\n\nIt is moved to output/trash/, not erased — you can move it back.`)) return;
    }
    logEvent(`template_${action}`, { id, ...body });
    try {
      const result = await postJson<{ message?: string }>(`/api/templates/${id}/${action}`, body);
      await loadTemplates(true);
      if (action !== "rename" && result.message) flash("success", result.message);
    } catch (error) {
      flash("error", errorText(error, `Could not ${action} the template`));
    }
  }

  async function openFolder(body: Record<string, unknown>) {
    logEvent("open_folder", body);
    try {
      await postJson("/api/open-folder", body);
    } catch (error) {
      flash("error", errorText(error, "Could not open the folder"));
    }
  }

  async function renameSession(id: string, title: string) {
    logEvent("session_rename", { id, title });
    try {
      await postJson(`/api/workspaces/${id}/rename`, { title });
      await loadSessions();
    } catch (error) {
      flash("error", errorText(error, "Could not rename the session"));
    }
  }

  async function discardSession(id: string) {
    const target = sessions.find((entry) => entry.id === id);
    if (!ask(`Move session "${target ? sessionTitle(target) : id}" to output/trash/?\n\nNothing is deleted — you can move it back.`)) return;
    logEvent("session_discard", { id });
    try {
      const result = await postJson<{ message?: string }>(`/api/workspaces/${id}/discard`);
      if (id === sessionId) openDraft(null);
      setQueue((all) => { const { [id]: _dropped, ...rest } = all; return rest; });
      await loadSessions();
      flash("success", result.message ?? "Session discarded");
    } catch (error) {
      flash("error", errorText(error, "Could not discard the session"));
    }
  }

  // Composer edits ---------------------------------------------------------
  function addImages(files: FileList | File[]) {
    if (locked) return;
    setDropError("");
    const accepted: ReferenceImage[] = [];
    const errors: string[] = [];
    Array.from(files).forEach((file) => {
      if (!SUPPORTED_IMAGE_TYPES.has(file.type)) {
        errors.push(`${file.name} must be PNG, JPG, or WEBP`);
        return;
      }
      accepted.push({ id: makeId("image"), file, previewUrl: URL.createObjectURL(file), description: "" });
    });
    if (errors.length) setDropError(errors.join(" · "));
    logEvent("images_add", { files: accepted.map((image) => image.file.name), rejected: errors.length });
    setImages((existing) => [...existing, ...accepted]);
  }

  function removeImage(id: string) {
    if (locked) return;
    logEvent("image_remove", { fileName: images.find((image) => image.id === id)?.file.name ?? null });
    setImages((existing) => {
      const image = existing.find((item) => item.id === id);
      if (image) URL.revokeObjectURL(image.previewUrl);
      return existing.filter((item) => item.id !== id);
    });
  }

  function addBox() {
    if (locked) return;
    const index = boxes.length;
    dispatch({
      type: "add",
      box: {
        id: makeId("box"),
        label: `new part ${index + 1}`,
        description: "",
        color: BOX_COLORS[index % BOX_COLORS.length],
        center: [0, 0, 0.75 + index * 0.12],
        dimensions: [1.4, 1.1, 1.1],
        rotationDeg: [0, 0, 0],
      },
    });
    setMode("translate");
  }

  function duplicateSelected() {
    if (locked) return;
    const source = boxes.find((box) => box.id === selectedId);
    if (!source) return;
    dispatch({
      type: "add",
      box: {
        ...source,
        id: makeId("box"),
        label: `${source.label} copy`,
        center: [source.center[0] + 0.3, source.center[1] + 0.3, source.center[2]],
        dimensions: [...source.dimensions],
        rotationDeg: [...source.rotationDeg],
      },
    });
  }

  /** Reflect the selected box across a world plane: as a new box, or moving it there. */
  function mirrorSelected(axis: MirrorAxis, copy: boolean, pivot: Vec3) {
    if (locked || history.transaction) return;
    const source = boxes.find((box) => box.id === selectedId);
    if (!source) return;
    const mirrored = mirroredBox(source, axis, pivot);
    if (!copy) {
      dispatch({ type: "update", id: source.id, patch: mirrored });
      return;
    }
    dispatch({
      type: "add",
      box: { ...source, ...mirrored, id: makeId("box"), label: `${source.label} mirror`, dimensions: [...source.dimensions] },
    });
  }

  // The Mirror tool works on one selection; anything that changes it, or locks
  // the boxes, closes the tool rather than leaving it aimed at something else.
  useEffect(() => { setMirror(null); }, [selectedId, locked]);
  const mirrorPivot = (mirror?.pivotId && boxes.find((box) => box.id === mirror.pivotId)) || null;
  const mirrorSource = mirror && boxes.find((box) => box.id === selectedId);
  const mirrorPreview = mirror && mirror.axis !== null && mirrorSource ? {
    box: { ...mirrorSource, ...mirroredBox(mirrorSource, mirror.axis, mirrorPivot?.center) },
    source: mirrorSource,
    axis: mirror.axis,
    pivot: mirrorPivot?.center ?? [0, 0, 0] as Vec3,
  } : null;

  function toggleMirror() {
    if (mirror) setMirror(null);
    else if (!locked && !history.transaction && selectedId) setMirror({ axis: null, pivotId: null });
  }

  function applyMirror(axis: MirrorAxis) {
    mirrorSelected(axis, mirrorCopy, mirrorPivot?.center ?? [0, 0, 0]);
    setMirror(null);
  }

  /** A click on a box or on empty space in the viewport. While mirroring it
   *  picks the plane's pivot instead of the selection: a box's centre — the
   *  selected box's own flips it in place — or, clicking the pivot again or
   *  nothing, the world origin. */
  function pickInViewport(id: string | null) {
    if (!mirror) {
      dispatch({ type: "select", id });
      return;
    }
    const pivotId = id && id !== mirror.pivotId ? id : null;
    setMirror({ ...mirror, pivotId });
  }

  function updateBox(id: string, patch: Partial<SemanticBox>) {
    if (!locked) dispatch({ type: "update", id, patch });
  }

  /** Accept draft boxes — the given ones, or all of them. One undoable step. */
  function acceptDrafts(ids?: string[]) {
    if (!locked) dispatch({ type: "accept", ids });
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      ) return;
      if (locked) return;
      if (mirror && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const key = event.key.toLowerCase();
        const axis = key.length === 1 ? "xyz".indexOf(key) : -1;
        if (axis >= 0) { setMirror({ ...mirror, axis: axis as MirrorAxis }); return; }
        if (event.key === "Enter") {
          // Also keeps Enter from clicking whichever toolbar button has focus.
          event.preventDefault();
          if (mirror.axis !== null) applyMirror(mirror.axis);
          return;
        }
        if (key === "c") { setMirrorCopy((value) => !value); return; }
        if (key === "m" || event.key === "Escape") { setMirror(null); return; }
        if (key.length === 1 || event.key === "Delete" || event.key === "Backspace") setMirror(null);
      } else if (mirror && (event.metaKey || event.ctrlKey)) {
        setMirror(null);
      }
      if (event.metaKey || event.ctrlKey) {
        const key = event.key.toLowerCase();
        if (key === "z" || key === "y") {
          event.preventDefault();
          if (!isDragging) dispatch({ type: key === "y" || event.shiftKey ? "redo" : "undo" });
        } else if (key === "d" && !history.transaction) {
          event.preventDefault();
          duplicateSelected();
        }
        return;
      }
      if (history.transaction) return;
      const key = event.key.toLowerCase();
      if (key === "g") setMode("translate");
      if (key === "r") setMode("rotate");
      if (key === "s") setMode("scale");
      if (key === "m" && !mirror) toggleMirror();
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        dispatch({ type: "remove" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  // Study recording --------------------------------------------------------
  // Raw input is captured by studyLog itself; this is what the app knows: the
  // whole composer at the edges of a recording and at every launch and message,
  // each change of tool, tab or display setting, and how each turn went.
  function studySnapshot(reason: string) {
    logEvent("snapshot", {
      reason, sessionId, task: sessionTask, prompt, boxes, selectedId,
      images: images.map(({ file, description }) => ({ fileName: file.name, description })),
      mode, space, display, rightTab, stripMode,
    });
  }

  const recordingOn = useRecordingOn();
  const snapshotFor = useRef(false);
  useEffect(() => {
    // Also covers a reload mid-recording, which carries on with the same file.
    if (recordingOn && !snapshotFor.current) studySnapshot("recording");
    snapshotFor.current = recordingOn;
  }, [recordingOn]);

  const loggedRun = useRef<string | null>(null);
  useEffect(() => {
    if (!run || loggedRun.current === `${run.runId}:${run.status}`) return;
    loggedRun.current = `${run.runId}:${run.status}`;
    logEvent("turn_status", {
      workspaceId: run.workspaceId, runId: run.runId, status: run.status, kind: run.turn.kind,
      startedAt: run.startedAt, finishedAt: run.finishedAt,
    });
  }, [run?.runId, run?.status]);

  useLoggedChange("session_change", sessionId);
  useLoggedChange("transform_mode", mode);
  useLoggedChange("transform_space", space);
  useLoggedChange("snapping", snapping);
  useLoggedChange("right_tab", rightTab);
  useLoggedChange("strip_mode", stripMode);
  useLoggedChange("show_boxes", showBoxes);
  useLoggedChange("show_model", showModel);
  useLoggedChange("show_labels", showLabels);
  useLoggedChange("model_pick", pickedModel);
  useLoggedChange("mirror_tool", mirror);
  useLoggedChange("mirror_copy", mirrorCopy);
  useLoggedChange("theme", theme);
  useLoggedChange("background", customBackground);
  useLoggedChange("view_transform", viewTransform);
  useLoggedChange("lighting", lighting);
  useLoggedChange("launch_config", { agent, timeoutMinutes });
  useLoggedChange("session_config", { model: sessionModel, variant: sessionVariant, timeoutMinutes: sessionLimit });
  useLoggedChange("notice", notice);
  useLoggedChange("chat_error", chatError);
  useLoggedChange("drop_error", dropError);

  const lockNote = `turn ${turns.length || 1}`;
  const blockedBy = otherBusy ? sessionTitle(sessions.find((entry) => entry.id === otherBusy) ?? { id: otherBusy, title: null }) : null;

  return (
    <main className="app-shell">
      <SessionSidebar
        sessions={sessions}
        selectedId={sessionId}
        runningId={run?.status === "running" ? run.workspaceId : null}
        templates={templates}
        onNew={newDraft}
        onSelectDraft={selectDraft}
        onSelect={(id) => void selectSession(id)}
        onOpenLoadMenu={() => void loadTemplates()}
        onLoadTemplate={(id) => void loadTemplate(id)}
        onOpenTemplatesFolder={() => void openFolder({ templates: true })}
        foldersUnavailable={foldersUnavailable(host)}
        onRenameTemplate={(id, title) => void templateAction(id, "rename", { title })}
        onDuplicateTemplate={(id) => void templateAction(id, "duplicate")}
        onDiscardTemplate={(id) => void templateAction(id, "discard")}
        onOpenFolder={(id) => void openFolder({ workspaceId: id })}
        onRename={(id, title) => void renameSession(id, title)}
        onDiscard={(id) => void discardSession(id)}
        settings={(
          <SettingsMenu
            theme={theme}
            onTheme={setTheme}
            backgroundColor={backgroundColor}
            customBackground={!!customBackground}
            onBackground={setCustomBackground}
            viewTransform={viewTransform}
            onViewTransform={setViewTransform}
            lighting={lighting}
            onLighting={setLighting}
            modelLit={modelLit}
            onRecordingStart={startRecording}
            onRecordingStop={() => { studySnapshot("recording_stop"); stopRecording(); }}
          />
        )}
      />

      <section className="center" aria-label="3D bounding box editor">
        <ViewportToolbar
          onResetCamera={() => { logEvent("camera_reset"); setViewRevision((value) => value + 1); }}
          showBoxes={showBoxes}
          boxesShown={display !== "model"}
          showLabels={showLabels}
          onToggleLabels={() => setShowLabels(!showLabels)}
          showModel={showModel}
          modelAvailable={!!modelUrl}
          onToggleBoxes={() => { if (!showBoxes || (showModel && modelUrl)) setShowBoxes(!showBoxes); }}
          onToggleModel={() => { if (!showModel || showBoxes) setShowModel(!showModel); }}
          modelFiles={modelFiles}
          modelPath={modelPath}
          onModelPath={setPickedModel}
          mode={mode}
          onMode={setMode}
          space={space}
          onSpace={setSpace}
          snapping={snapping}
          onToggleSnapping={() => {
            writePreference("proxy-studio-snapping", snapping ? "0" : "1");
            setSnapping(!snapping);
          }}
          locked={locked}
          dragging={isDragging}
          canUndo={!!history.past.length || pendingEdit}
          canRedo={!!history.future.length && !pendingEdit}
          onUndo={() => dispatch({ type: "undo" })}
          onRedo={() => dispatch({ type: "redo" })}
          mirror={{
            open: !!mirror, axis: mirror?.axis ?? null, copy: mirrorCopy, pivotLabel: mirrorPivot?.label ?? null, pivotIsSelf: !!mirrorPivot && mirrorPivot.id === selectedId,
            hasSelection: !!selectedId,
            onToggle: toggleMirror,
            onProbe: (axis) => setMirror((current) => current && { ...current, axis }),
            onApply: applyMirror,
            onCopy: () => setMirrorCopy((value) => !value),
          }}
        />
        <div className="canvas-wrap">
          <SceneEditor
            boxes={boxes}
            display={display}
            showLabels={showLabels}
            modelUrl={modelUrl}
            selectedId={selectedId}
            mode={mode}
            space={space}
            locked={locked}
            snapping={snapping}
            viewRevision={viewRevision}
            mirrorPreview={mirrorPreview}
            mirrorPivotId={mirrorPivot?.id ?? null}
            onSelect={pickInViewport}
            onChange={updateBox}
            onAccept={(id) => acceptDrafts([id])}
            onDragStart={() => { editVia.current = "gizmo"; setIsDragging(true); dispatch({ type: "begin" }); }}
            onDragEnd={() => { dispatch({ type: "end" }); setIsDragging(false); }}
            backgroundColor={backgroundColor}
            viewTransform={viewTransform}
            lighting={lighting}
            onModelLit={setModelLit}
            onCameraEnd={(pose) => logSettled("camera", "camera", { ...pose })}
          />
          {locked ? <span className="viewport-lock"><Lock size={12} /> Boxes locked while {lockNote} runs</span> : null}
          {modelUrl && display !== "boxes" && modelPath ? <span className="viewport-model">{modelPath}</span> : null}
          <div className="viewport-help">
            <span>Left drag: orbit</span>
            <span>Right drag: pan</span>
            <span>Scroll: zoom</span>
          </div>
          {notice ? (
            <div className={`notice is-${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>
              {notice.kind === "success" ? <Check size={14} /> : <X size={14} />}
              <span>{notice.text}</span>
              <button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><X size={13} /></button>
            </div>
          ) : null}
        </div>
        <InputStrip
          prompt={prompt}
          onPrompt={(value) => {
            if (locked) return;
            logSettled("brief", "brief_edit", { length: value.length });
            setPrompt(value);
          }}
          images={images}
          onAddImages={addImages}
          onRemoveImage={removeImage}
          onImageNote={(id, description) => {
            if (locked) return;
            logSettled(`note:${id}`, "image_note_edit", { fileName: images.find((image) => image.id === id)?.file.name ?? null, length: description.length });
            setImages((existing) => existing.map((image) => (image.id === id ? { ...image, description } : image)));
          }}
          dropError={dropError}
          locked={locked}
          mode={renders.length ? stripMode : "inputs"}
          onMode={setStripMode}
          renders={renders}
          height={stripHeight}
          onHeight={(value) => setStripHeight(Math.round(Math.min(480, Math.max(140, value))))}
          briefWidth={briefWidth}
          onBriefWidth={(value) => setBriefWidth(Math.round(Math.min(640, Math.max(200, value))))}
        />
      </section>

      <aside className="right-panel" aria-label="Properties and chat">
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={rightTab === "props"} className={`tab ${rightTab === "props" ? "is-active" : ""}`}
            onClick={() => setRightTab("props")}>
            <SlidersHorizontal size={14} /> Properties
          </button>
          <button type="button" role="tab" aria-selected={rightTab === "chat"} className={`tab ${rightTab === "chat" ? "is-active" : ""}`}
            disabled={!sessionId} title={sessionId ? undefined : "Available after launch"}
            onClick={() => setRightTab("chat")}>
            {sessionId ? <MessageSquare size={14} /> : <Lock size={13} />} Chat
            {sessionBusy && rightTab !== "chat" ? <span className="status-dot is-running" /> : null}
          </button>
        </div>
        {rightTab === "chat" && sessionId ? (
          <ChatPanel
            workspaceId={sessionId}
            task={sessionTask ?? "model"}
            draftReview={isDraftSession ? {
              pending: pendingDrafts.length,
              problems: draftProblems,
              modelHint: modelProblem,
              launching,
              onAccept: () => acceptDrafts(),
              onStartModeling: () => void launch("model"),
            } : null}
            turns={turns}
            live={runLive}
            busy={sessionBusy}
            blockedBy={blockedBy}
            queue={queue[sessionId] ?? []}
            pendingChanges={pendingChanges}
            sending={sending}
            stopping={stopping}
            error={chatError}
            text={chatDrafts[sessionId] ?? ""}
            onText={(value) => setChatDrafts((all) => ({ ...all, [sessionId]: value }))}
            onSend={onSend}
            onInterrupt={() => void interrupt()}
            onSendQueued={(id) => void sendQueued(id)}
            onRemoveQueued={(id) => setQueue((all) => ({ ...all, [sessionId]: (all[sessionId] ?? []).filter((item) => item.id !== id) }))}
            onOpenFolder={(runId) => void openFolder(runId ? { workspaceId: sessionId, runId } : { workspaceId: sessionId })}
            foldersUnavailable={foldersUnavailable(host)}
          />
        ) : (
          <PropertiesPanel
            boxes={boxes}
            selectedId={selectedId}
            locked={locked}
            lockNote={lockNote}
            onSelect={(id) => dispatch({ type: "select", id })}
            onAdd={addBox}
            onDuplicate={duplicateSelected}
            onRemove={() => { if (!locked) dispatch({ type: "remove" }); }}
            onUpdate={updateBox}
            onBeginEdit={() => { editVia.current = "properties"; dispatch({ type: "begin" }); }}
            onEndEdit={() => dispatch({ type: "end" })}
            onAccept={(id) => acceptDrafts([id])}
            stage={!sessionId ? "compose" : isDraftSession ? "drafting" : "modeling"}
            launchConfig={{
              cliId: agentCliId, onCli: selectAgentCli, status: agentStatus,
              model: agentModel, onModel: selectAgentModel, variant: agentVariant, onVariant: setAgentVariant,
              timeoutMinutes, onTimeout: setTimeoutMinutes,
            }}
            sessionConfig={sessionId && sessionCliId ? {
              cliId: sessionCliId, onCli: null, status: sessionStatus,
              model: sessionModel, onModel: selectSessionModel, variant: sessionVariant, onVariant: setSessionVariant,
              timeoutMinutes: sessionLimit, onTimeout: setSessionLimit,
            } : null}
            detecting={detecting}
            detectError={detectError}
            onDetect={() => void detectAgentClis(true)}
            modelHint={modelProblem}
            draftHint={draftProblem}
            pendingDrafts={pendingDrafts.length}
            launching={launching}
            onStartModeling={() => void launch("model")}
            onDraftBoxes={() => void launch("draft")}
            savingTemplate={savingTemplate}
            onSaveTemplate={(name) => void saveTemplate(name)}
            onOpenChat={() => setRightTab("chat")}
          />
        )}
      </aside>
    </main>
  );
}

export default App;
