// Share links: the pattern is packed into the URL hash, never sent to a server.
//
//   #r=1&d=<payload>&n=<name>
//
// payload: bytes, base64url without padding.
//   byte 0: segment count (1–200)
//   per segment: varint duration (20–5000), then four lanes in the order
//   strong, weak, left trigger, right trigger. Each lane: one byte
//   b = ramp flag (bit 7) | start (bits 0–6, 0–100). If the ramp flag is set,
//   one more byte with the end value (0–100).
import { copySegments, patternIssues, type Lane, type Segment } from "./model.ts";
import { NAME_MAX, cleanName } from "./storage.ts";

export const HASH_MAX = 4000;
export const SHARE_VERSION = "1";

export type ShareError = "broken" | "tooLarge" | "version" | "segment" | "duration" | "lane" | "total" | "tooMany";
export type ShareResult = { ok: true; segments: Segment[]; name: string } | { ok: false; error: ShareError };

const LANES = ["strong", "weak", "leftTrigger", "rightTrigger"] as const;

function toBase64Url(bytes: number[]): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): number[] | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) return null;
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((text.length + 3) % 4);
  try {
    const bin = atob(b64);
    return Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function encodePattern(segments: readonly Segment[], name = ""): string {
  const bytes: number[] = [segments.length];
  for (const seg of segments) {
    let d = seg.duration;
    while (d >= 0x80) {
      bytes.push((d & 0x7f) | 0x80);
      d >>= 7;
    }
    bytes.push(d);
    for (const lane of LANES) {
      const l: Lane | undefined = seg[lane];
      const start = Math.round((l?.start ?? 0) * 100);
      if (l?.end !== undefined) bytes.push(0x80 | start, Math.round(l.end * 100));
      else bytes.push(start);
    }
  }
  const clean = cleanName(name);
  return "#r=" + SHARE_VERSION + "&d=" + toBase64Url(bytes) + (clean ? "&n=" + encodeURIComponent(clean) : "");
}

export function hasShare(hash: string): boolean {
  return /(^#|&)r=/.test(hash);
}

export function decodePattern(hash: string): ShareResult {
  const raw = hash.replace(/^#/, "");
  if (raw.length > HASH_MAX) return { ok: false, error: "tooLarge" };
  const params = new Map<string, string>();
  for (const part of raw.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const key = eq < 0 ? part : part.slice(0, eq);
    if (params.has(key)) return { ok: false, error: "broken" };
    params.set(key, eq < 0 ? "" : part.slice(eq + 1));
  }
  if (!params.has("r")) return { ok: false, error: "broken" };
  if (params.get("r") !== SHARE_VERSION) return { ok: false, error: "version" };
  for (const key of params.keys()) if (!["r", "d", "n"].includes(key)) return { ok: false, error: "broken" };
  const bytes = fromBase64Url(params.get("d") ?? "");
  if (!bytes || !bytes.length) return { ok: false, error: "broken" };
  let i = 0;
  const count = bytes[i++];
  if (count < 1) return { ok: false, error: "broken" };
  if (count > 200) return { ok: false, error: "tooMany" };
  const segments: Segment[] = [];
  for (let s = 0; s < count; s++) {
    let duration = 0;
    let shift = 0;
    for (;;) {
      if (i >= bytes.length || shift > 14) return { ok: false, error: "broken" };
      const b = bytes[i++];
      duration |= (b & 0x7f) << shift;
      if (!(b & 0x80)) break;
      shift += 7;
    }
    const seg: Partial<Segment> & { duration: number } = { duration } as Partial<Segment> & { duration: number };
    for (const lane of LANES) {
      if (i >= bytes.length) return { ok: false, error: "broken" };
      const b = bytes[i++];
      const start = (b & 0x7f) / 100;
      if (start > 1) return { ok: false, error: "lane" };
      const l: Lane = { start: Math.round(start * 100) / 100 };
      if (b & 0x80) {
        if (i >= bytes.length) return { ok: false, error: "broken" };
        const e = bytes[i++];
        if (e > 100) return { ok: false, error: "lane" };
        l.end = e / 100;
      }
      if (lane === "strong" || lane === "weak") seg[lane] = l;
      else if (l.start > 0 || (l.end ?? 0) > 0) seg[lane] = l;
    }
    segments.push(seg as Segment);
  }
  if (i !== bytes.length) return { ok: false, error: "broken" };
  const issues = patternIssues(segments);
  if (issues.length) {
    const code = issues[0].code;
    const map: Record<string, ShareError> = { list: "broken", segment: "segment", duration: "duration", lane: "lane", total: "total", tooMany: "tooMany" };
    return { ok: false, error: map[code] ?? "broken" };
  }
  let name = "";
  if (params.has("n")) {
    try {
      name = cleanName(decodeURIComponent(params.get("n")!)).slice(0, NAME_MAX);
    } catch {
      return { ok: false, error: "broken" };
    }
  }
  return { ok: true, segments: copySegments(segments), name };
}
