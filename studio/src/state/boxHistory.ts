import type { SemanticBox } from "../types";

export interface BoxSnapshot {
  boxes: SemanticBox[];
  selectedId: string | null;
}

export interface BoxHistory {
  past: BoxSnapshot[];
  present: BoxSnapshot;
  future: BoxSnapshot[];
  transaction: BoxSnapshot | null;
  /** Set while the present came from syncing a turn's drafts and nothing has
   *  been edited since; further syncs from the same turn fold into that step. */
  syncTag: string | null;
}

export type BoxAction =
  | { type: "select"; id: string | null }
  | { type: "add"; box: SemanticBox }
  | { type: "update"; id: string; patch: Partial<SemanticBox> }
  | { type: "remove" }
  | { type: "begin" | "end" | "undo" | "redo" }
  /** Accept draft boxes: the given ones, or every draft when no ids are given. */
  | { type: "accept"; ids?: string[] }
  /** Replace every draft box with a drafting agent's latest ones. One undo step
   *  per `tag` (a turn), however many times that turn rewrites its file. */
  | { type: "drafts"; boxes: SemanticBox[]; tag: string }
  /** Replace the boxes wholesale — opening a session or a template — with a fresh history. */
  | { type: "load"; boxes: SemanticBox[] };

const sameBoxes = (a: BoxSnapshot, b: BoxSnapshot) =>
  JSON.stringify(a.boxes) === JSON.stringify(b.boxes);
const remember = (past: BoxSnapshot[], snapshot: BoxSnapshot) =>
  [...past, snapshot].slice(-100);

export function createBoxHistory(boxes: SemanticBox[]): BoxHistory {
  return {
    past: [], present: { boxes, selectedId: boxes[0]?.id ?? null },
    future: [], transaction: null, syncTag: null,
  };
}

export function boxHistoryReducer(state: BoxHistory, action: BoxAction): BoxHistory {
  if ((action.type === "undo" || action.type === "redo") && state.transaction) {
    return boxHistoryReducer(boxHistoryReducer(state, { type: "end" }), action);
  }
  const { present, past, future, transaction } = state;
  switch (action.type) {
    case "load":
      return createBoxHistory(action.boxes);
    case "select":
      return { ...state, present: { ...present, selectedId: action.id } };
    case "begin":
      return transaction ? state : { ...state, transaction: present, syncTag: null };
    case "end":
      if (!transaction) return state;
      return {
        ...state, transaction: null,
        past: sameBoxes(transaction, present) ? past : remember(past, transaction),
        future: sameBoxes(transaction, present) ? future : [],
      };
    case "undo": {
      if (transaction || !past.length) return state;
      return { ...state, syncTag: null, past: past.slice(0, -1), present: past[past.length - 1], future: [present, ...future] };
    }
    case "redo": {
      if (transaction || !future.length) return state;
      return { ...state, syncTag: null, past: remember(past, present), present: future[0], future: future.slice(1) };
    }
  }

  let next: BoxSnapshot;
  if (action.type === "drafts") {
    const boxes = [...present.boxes.filter((box) => !box.draft), ...action.boxes];
    const selectedId = boxes.some((box) => box.id === present.selectedId) ? present.selectedId : null;
    next = { boxes, selectedId };
    if (sameBoxes(present, next)) return state;
    // A later sync from the same turn replaces its step rather than adding one.
    if (!transaction && state.syncTag === action.tag) return { ...state, present: next };
    return { ...state, present: next, past: remember(past, present), future: [], syncTag: action.tag };
  }
  if (action.type === "accept") {
    const ids = action.ids ? new Set(action.ids) : null;
    next = {
      ...present,
      boxes: present.boxes.map((box) => (box.draft && (!ids || ids.has(box.id)) ? { ...box, draft: false } : box)),
    };
  } else if (action.type === "add") {
    next = { boxes: [...present.boxes, action.box], selectedId: action.box.id };
  } else if (action.type === "update") {
    next = { ...present, boxes: present.boxes.map((box) => box.id === action.id ? { ...box, ...action.patch } : box) };
  } else {
    const index = present.boxes.findIndex((box) => box.id === present.selectedId);
    if (index < 0) return state;
    const boxes = present.boxes.filter((box) => box.id !== present.selectedId);
    next = { boxes, selectedId: boxes[Math.min(index, boxes.length - 1)]?.id ?? null };
  }
  if (sameBoxes(present, next)) return state;
  return {
    ...state, present: next, syncTag: null,
    past: transaction ? past : remember(past, present),
    future: transaction ? future : [],
  };
}
