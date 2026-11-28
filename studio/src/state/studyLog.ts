// Interaction recording for user studies, switched on and off from Settings.
//
// While a recording runs, every press, scroll gesture and key press is captured
// at the window (before any component can stop it), alongside the app's own
// meaningful actions (`logEvent` calls in App). Events are numbered, buffered,
// and appended every couple of seconds to output/user_study/<name>.jsonl by the
// local server (server/study.ts). The recording survives a page reload: its
// name and counter are kept in localStorage, and the next page carries on.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { UI_AREAS, classifyKey, pressKind, recordingName, targetLabel } from "./studyEvents";

const STORAGE_KEY = "proxy-studio-recording";
const FLUSH_MS = 2000;
/** Wheel events closer together than this are one zoom gesture. */
const WHEEL_GAP_MS = 400;
/** A run of edits to one field is written once it has been quiet this long. */
const SETTLE_MS = 1500;
/** keepalive requests are capped at 64 KB, so a page closing sends small batches. */
const KEEPALIVE_BATCH = 100;

export interface Recording {
  name: string;
  participant: string;
  startedAt: number;
  /** Events numbered so far; the next one gets this number. */
  seq: number;
}

export interface RecordingStatus {
  recording: Recording | null;
  /** Set while batches are failing to reach the server; cleared by the next success. */
  error: string | null;
}

type Fields = Record<string, unknown>;
interface Pending { recording: string; event: Fields }

let active: Recording | null = readStored();
let buffer: Pending[] = [];
let error: string | null = null;
let status: RecordingStatus = { recording: active && { ...active }, error };
const subscribers = new Set<() => void>();
let flushTimer: number | null = null;
let sending = false;

function readStored(): Recording | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Recording | null;
    return parsed && typeof parsed.name === "string" && typeof parsed.seq === "number" ? parsed : null;
  } catch { return null; }
}

function store() {
  try {
    if (active) localStorage.setItem(STORAGE_KEY, JSON.stringify(active));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* A reload then starts unrecorded; the file so far is intact. */ }
}

function notify() {
  status = { recording: active && { ...active }, error };
  subscribers.forEach((callback) => callback());
}

function push(type: string, fields: Fields = {}, ts = Date.now()) {
  if (!active) return;
  buffer.push({ recording: active.name, event: { seq: active.seq++, ts, type, ...fields } });
}

/** Record one event, if a recording is running. */
export function logEvent(type: string, fields: Fields = {}) {
  push(type, fields);
}

let settling: { key: string; type: string; fields: Fields; since: number; edits: number; timer: number } | null = null;

function settle() {
  if (!settling) return;
  const { type, fields, since, edits, timer } = settling;
  window.clearTimeout(timer);
  settling = null;
  push(type, { ...fields, since, edits });
}

/**
 * Record a run of edits to one thing (typing in a field) as a single event once
 * it goes quiet, carrying its latest fields, when it began, and how many edits
 * it took. Edits to something else close the run.
 */
export function logSettled(key: string, type: string, fields: Fields) {
  if (!active) return;
  if (settling && settling.key !== key) settle();
  if (settling) {
    window.clearTimeout(settling.timer);
    settling.fields = fields;
    settling.edits += 1;
    settling.timer = window.setTimeout(settle, SETTLE_MS);
  } else {
    settling = { key, type, fields, since: Date.now(), edits: 1, timer: window.setTimeout(settle, SETTLE_MS) };
  }
}

async function post(recording: string, events: Fields[], keepalive: boolean) {
  const response = await fetch("/api/study/log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recording, events }),
    keepalive,
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    throw new Error(body.message ?? `${response.status} ${response.statusText}`);
  }
}

/** Send everything buffered, grouped by recording; a failed batch goes back to the front. */
async function flush(keepalive = false) {
  if (!buffer.length || (sending && !keepalive)) return;
  const batch = buffer;
  buffer = [];
  store();
  const groups = new Map<string, Fields[]>();
  batch.forEach(({ recording, event }) => groups.set(recording, [...(groups.get(recording) ?? []), event]));
  if (keepalive) {
    // The page is going away: fire and forget, in pieces small enough to be let through.
    for (const [recording, events] of groups) {
      for (let start = 0; start < events.length; start += KEEPALIVE_BATCH) {
        void post(recording, events.slice(start, start + KEEPALIVE_BATCH), true).catch(() => {});
      }
    }
    return;
  }
  sending = true;
  try {
    for (const [recording, events] of groups) await post(recording, events, false);
    if (error) { error = null; notify(); }
  } catch (failure) {
    buffer = [...batch, ...buffer];
    error = failure instanceof Error ? failure.message : "The server did not take the events";
    notify();
  } finally {
    sending = false;
  }
  notify();
}

// Raw input ----------------------------------------------------------------

const TEXT_INPUTS = new Set(["", "text", "search", "number", "email", "url", "tel", "password"]);

function isTextField(element: Element | null) {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) return TEXT_INPUTS.has(element.type);
  return element instanceof HTMLElement && element.isContentEditable;
}

const CONTROL = "button, a, [role=tab], [role=menuitem], [role=button], input, textarea, select, summary, label";

/** Text of `element` outside any form field in it, so a label's words without the value typed into it. */
function ownText(element: Element | null | undefined): string {
  if (!element) return "";
  return Array.from(element.childNodes, (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    return node instanceof Element && !node.matches("input, textarea, select") ? ownText(node) : "";
  }).join(" ");
}

/**
 * Name a field the way its surroundings do: the label around it, after the
 * legend of its fieldset — "Dimensions m X" for the inspector's number fields,
 * which carry no name of their own.
 */
function fieldLabel(field: Element) {
  const name = [ownText(field.closest("fieldset")?.querySelector("legend")), ownText(field.closest("label"))]
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
  return name || null;
}

/** Where an event happened: the UI area, and a short name for the control. */
function describe(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  if (!element) return { area: null, target: null };
  const area = UI_AREAS.find(([selector]) => element.closest(selector))?.[1] ?? "other";
  if (element instanceof HTMLCanvasElement) return { area, target: "canvas" };
  // Outside any control (a key pressed with nothing focused lands on the body)
  // the element's text would be everything inside it, so only its tag is kept.
  const control = element.closest(CONTROL);
  if (!control) return { area, target: element.tagName.toLowerCase() };
  const field = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement;
  return {
    area,
    target: targetLabel({
      tag: control.tagName.toLowerCase(),
      role: control.getAttribute("role"),
      ariaLabel: control.getAttribute("aria-label"),
      fieldLabel: field ? fieldLabel(control) : null,
      title: control.getAttribute("title"),
      placeholder: control.getAttribute("placeholder"),
      // A field's text is what was typed into it, which is never recorded here.
      text: field ? "" : (control.textContent ?? ""),
    }),
  };
}

const presses = new Map<number, { x: number; y: number; t: number; button: number; where: ReturnType<typeof describe> }>();
let wheel: { where: ReturnType<typeof describe>; since: number; ticks: number; dy: number; timer: number } | null = null;

function endWheel() {
  if (!wheel) return;
  const { where, since, ticks, dy, timer } = wheel;
  window.clearTimeout(timer);
  wheel = null;
  push("wheel", { ...where, ticks, dy: Math.round(dy), ms: Date.now() - since }, since);
}

const handlers: [string, EventListener, EventTarget][] = [
  ["pointerdown", (event) => {
    const pointer = event as PointerEvent;
    presses.set(pointer.pointerId, {
      x: pointer.clientX, y: pointer.clientY, t: Date.now(), button: pointer.button, where: describe(pointer.target),
    });
  }, window],
  ["pointerup", (event) => endPress(event as PointerEvent, false), window],
  ["pointercancel", (event) => endPress(event as PointerEvent, true), window],
  ["wheel", (event) => {
    const where = describe(event.target);
    if (wheel && wheel.where.area !== where.area) endWheel();
    if (!wheel) wheel = { where, since: Date.now(), ticks: 0, dy: 0, timer: 0 };
    window.clearTimeout(wheel.timer);
    wheel.ticks += 1;
    wheel.dy += (event as WheelEvent).deltaY;
    wheel.timer = window.setTimeout(endWheel, WHEEL_GAP_MS);
  }, window],
  ["keydown", (event) => {
    const key = event as KeyboardEvent;
    if (key.repeat || key.isComposing) return;
    const element = key.target instanceof Element ? key.target : null;
    const kind = classifyKey(key, isTextField(element));
    if (kind) push("key", { ...kind, ...describe(element) });
  }, window],
  ["paste", (event) => {
    const data = (event as ClipboardEvent).clipboardData;
    push("paste", { ...describe(event.target), chars: data?.getData("text").length ?? 0, files: data?.files.length ?? 0 });
  }, window],
  ["drop", (event) => {
    push("drop", { ...describe(event.target), files: (event as DragEvent).dataTransfer?.files.length ?? 0 });
  }, window],
  ["focusin", (event) => {
    const element = event.target instanceof Element ? event.target : null;
    if (isTextField(element) || element instanceof HTMLSelectElement) push("focus", describe(element));
  }, window],
  // Captured at the window, these also see every element's focus; only the window's own count.
  ["focus", (event) => { if (event.target === window) push("window", { focused: true }); }, window],
  ["blur", (event) => { if (event.target === window) push("window", { focused: false }); }, window],
  ["visibilitychange", () => {
    push("visibility", { state: document.visibilityState });
    if (document.visibilityState === "hidden") { settle(); endWheel(); void flush(true); }
  }, document],
  ["pagehide", () => {
    push("page_hide");
    settle();
    endWheel();
    store();
    void flush(true);
  }, window],
];

function endPress(event: PointerEvent, cancelled: boolean) {
  const press = presses.get(event.pointerId);
  if (!press) return;
  presses.delete(event.pointerId);
  const distance = Math.hypot(event.clientX - press.x, event.clientY - press.y);
  push("press", {
    kind: cancelled ? "cancel" : pressKind(distance),
    button: press.button,
    pointer: event.pointerType,
    ...press.where,
    dist: Math.round(distance),
    ms: Date.now() - press.t,
  }, press.t);
}

let listening = false;

function listen(on: boolean) {
  if (on === listening) return;
  listening = on;
  for (const [type, handler, target] of handlers) {
    if (on) target.addEventListener(type, handler, { capture: true, passive: true });
    else target.removeEventListener(type, handler, { capture: true });
  }
  if (on) flushTimer = window.setInterval(() => void flush(), FLUSH_MS);
  else if (flushTimer !== null) { window.clearInterval(flushTimer); flushTimer = null; }
}

function environment() {
  return {
    userAgent: navigator.userAgent,
    viewport: [window.innerWidth, window.innerHeight],
    screen: [window.screen.width, window.screen.height],
    pixelRatio: window.devicePixelRatio,
  };
}

// Control --------------------------------------------------------------------

export function startRecording(participant: string) {
  if (active) return;
  const now = new Date();
  active = { name: recordingName(participant, now), participant: participant.trim(), startedAt: now.getTime(), seq: 0 };
  error = null;
  push("recording_start", { participant: active.participant, ...environment() });
  store();
  listen(true);
  notify();
  void flush();
}

export function stopRecording() {
  if (!active) return;
  settle();
  endWheel();
  push("recording_stop", { durationMs: Date.now() - active.startedAt });
  active = null;
  store();
  listen(false);
  notify();
  void flush();
}

// A reload in the middle of a recording carries on with the same file.
if (active) {
  push("page_load", environment());
  listen(true);
}

function subscribe(callback: () => void) {
  subscribers.add(callback);
  return () => { subscribers.delete(callback); };
}

/** The recording and its progress; re-renders as batches go out. */
export function useRecording(): RecordingStatus {
  return useSyncExternalStore(subscribe, () => status);
}

/** Only whether a recording runs, for components that need no more than that. */
export function useRecordingOn() {
  return useSyncExternalStore(subscribe, () => status.recording !== null);
}

/**
 * Record each change of a value — a tool, a tab, a display setting — as
 * `{ from, to }`, whatever made it. The first value is not a change.
 */
export function useLoggedChange(type: string, value: unknown) {
  const previous = useRef(value);
  useEffect(() => {
    if (JSON.stringify(previous.current) === JSON.stringify(value)) return;
    logEvent(type, { from: previous.current, to: value });
    previous.current = value;
  }, [type, value]);
}
