// Undo/redo for the segment list. Consecutive edits of the same field merge into one step.
import type { Segment } from "./model.ts";

export type Snapshot = { segments: Segment[]; name: string };
export type History = { past: Snapshot[]; present: Snapshot; future: Snapshot[]; lastKey: string | null };

export const HISTORY_MAX = 100;

export function createHistory(present: Snapshot): History {
  return { past: [], present, future: [], lastKey: null };
}

function clone(s: Snapshot): Snapshot {
  return JSON.parse(JSON.stringify(s)) as Snapshot;
}

export function commit(h: History, next: Snapshot, key: string | null = null): History {
  if (JSON.stringify(h.present) === JSON.stringify(next)) return h;
  if (key && h.lastKey === key && !h.future.length) return { ...h, present: clone(next) };
  return { past: [...h.past, h.present].slice(-HISTORY_MAX), present: clone(next), future: [], lastKey: key };
}

export function undo(h: History): History {
  if (!h.past.length) return h;
  const prev = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future], lastKey: null };
}

export function redo(h: History): History {
  if (!h.future.length) return h;
  const [next, ...rest] = h.future;
  return { past: [...h.past, h.present], present: next, future: rest, lastKey: null };
}
