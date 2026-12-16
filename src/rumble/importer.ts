// JSON export/import of patterns. Pure: no I/O.
import { copySegments, patternIssues, type Segment } from "./model.ts";
import { MAX_PATTERNS, STORE_SCHEMA, STORE_VERSION, cleanName } from "./storage.ts";

export const IMPORT_MAX_BYTES = 1024 * 1024;

export type ImportError = "size" | "json" | "format" | "empty" | "tooMany" | "segment" | "duration" | "lane" | "total";
export type ImportIssue = { pattern: number | null; segment: number | null; code: ImportError };
export type ImportedPattern = { name: string; segments: Segment[] };
export type ImportResult = { ok: true; patterns: ImportedPattern[] } | { ok: false; issues: ImportIssue[] };

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onePattern(value: unknown, index: number | null, fallbackName: string): { pattern?: ImportedPattern; issues: ImportIssue[] } {
  const segments = plain(value) ? value.segments : Array.isArray(value) ? value : undefined;
  if (segments === undefined) return { issues: [{ pattern: index, segment: null, code: "format" }] };
  const issues = patternIssues(segments);
  if (issues.length) return { issues: issues.map((i) => ({ pattern: index, segment: i.segment, code: (i.code === "list" ? "empty" : i.code) as ImportError })) };
  const name = plain(value) ? cleanName(value.name) : "";
  return { pattern: { name: name || fallbackName, segments: copySegments(segments) }, issues: [] };
}

/**
 * Accepts: the export of this tool ({ schema, version, patterns }), a single
 * pattern ({ name?, segments }), or a bare segment list.
 */
export function parseImport(text: string, bytes?: number): ImportResult {
  const size = bytes ?? new TextEncoder().encode(text).length;
  if (size > IMPORT_MAX_BYTES) return { ok: false, issues: [{ pattern: null, segment: null, code: "size" }] };
  const body = text.replace(/^\uFEFF/, "");
  if (!body.trim()) return { ok: false, issues: [{ pattern: null, segment: null, code: "empty" }] };
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return { ok: false, issues: [{ pattern: null, segment: null, code: "json" }] };
  }
  if (plain(data) && (data.schema !== undefined || data.patterns !== undefined)) {
    if (data.schema !== STORE_SCHEMA || data.version !== STORE_VERSION || !Array.isArray(data.patterns)) {
      return { ok: false, issues: [{ pattern: null, segment: null, code: "format" }] };
    }
    if (!data.patterns.length) return { ok: false, issues: [{ pattern: null, segment: null, code: "empty" }] };
    if (data.patterns.length > MAX_PATTERNS) return { ok: false, issues: [{ pattern: null, segment: null, code: "tooMany" }] };
    const patterns: ImportedPattern[] = [];
    const issues: ImportIssue[] = [];
    data.patterns.forEach((p, i) => {
      const r = onePattern(p, i, "Import " + (i + 1));
      if (r.pattern) patterns.push(r.pattern);
      issues.push(...r.issues);
    });
    return issues.length ? { ok: false, issues: issues.slice(0, 50) } : { ok: true, patterns };
  }
  if (plain(data) && data.version !== undefined && data.version !== STORE_VERSION) return { ok: false, issues: [{ pattern: null, segment: null, code: "format" }] };
  const r = onePattern(data, null, "Import");
  return r.pattern ? { ok: true, patterns: [r.pattern] } : { ok: false, issues: r.issues };
}

export function exportPattern(name: string, segments: readonly Segment[]): string {
  return JSON.stringify({ schema: STORE_SCHEMA, version: STORE_VERSION, patterns: [{ name: cleanName(name) || "Muster", segments }] }, null, 2) + "\n";
}

export function exportAll(patterns: readonly { name: string; segments: Segment[] }[]): string {
  return JSON.stringify({ schema: STORE_SCHEMA, version: STORE_VERSION, patterns: patterns.map(({ name, segments }) => ({ name, segments })) }, null, 2) + "\n";
}
