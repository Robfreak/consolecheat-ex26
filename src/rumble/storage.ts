// Own localStorage key for saved rumble patterns.
import { sanitizeSegments, type Segment } from "./model.ts";

export const STORE_KEY = "consolecheat-rumble-v1";
export const STORE_SCHEMA = "consolecheat-rumble";
export const STORE_VERSION = 1;
export const LANG_KEY = "consolecheat-lang";
export const THEME_KEY = "consolecheat-theme";
export const MAX_PATTERNS = 50;
export const NAME_MAX = 60;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type SavedPattern = { id: string; name: string; segments: Segment[] };
export type StoreState = { patterns: SavedPattern[]; loop: boolean };

export type LoadStatus = "ok" | "empty" | "corrupt" | "blocked";

export function emptyState(): StoreState {
  return { patterns: [], loop: false };
}

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanName(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}

/** Parses a stored or exported state. Strict on schema and version; tolerant per pattern. */
export function parseState(raw: string): StoreState | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!plain(data) || data.schema !== STORE_SCHEMA || data.version !== STORE_VERSION || !Array.isArray(data.patterns)) return null;
  const ids = new Set<string>();
  const patterns: SavedPattern[] = [];
  for (const p of data.patterns) {
    if (patterns.length >= MAX_PATTERNS) break;
    if (!plain(p)) continue;
    const segments = sanitizeSegments(p.segments);
    if (!segments.length) continue;
    let id = typeof p.id === "string" && /^[A-Za-z0-9-]{1,40}$/.test(p.id) ? p.id : "p" + patterns.length;
    while (ids.has(id)) id += "x";
    ids.add(id);
    patterns.push({ id, name: cleanName(p.name) || "?", segments });
  }
  return { patterns, loop: data.loop === true };
}

export function serializeState(state: StoreState): string {
  return JSON.stringify({ schema: STORE_SCHEMA, version: STORE_VERSION, loop: state.loop, patterns: state.patterns });
}

export function loadState(storage: Pick<Storage, "getItem"> | null): { state: StoreState; status: LoadStatus } {
  if (!storage) return { state: emptyState(), status: "blocked" };
  let raw: string | null;
  try {
    raw = storage.getItem(STORE_KEY);
  } catch {
    return { state: emptyState(), status: "blocked" };
  }
  if (raw === null) return { state: emptyState(), status: "empty" };
  const state = parseState(raw);
  return state ? { state, status: "ok" } : { state: emptyState(), status: "corrupt" };
}

export function saveState(storage: Pick<Storage, "setItem"> | null, state: StoreState): boolean {
  if (!storage) return false;
  try {
    storage.setItem(STORE_KEY, serializeState(state));
    return true;
  } catch {
    return false;
  }
}

/** Removes only consolecheat-rumble-v1. */
export function resetStore(storage: Pick<Storage, "removeItem">): boolean {
  try {
    storage.removeItem(STORE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function newId(): string {
  return "p" + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
}
