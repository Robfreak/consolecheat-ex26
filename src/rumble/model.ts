// Pattern model for the rumble studio: segments, validation, clamping, ramps.

export type Lane = { start: number; end?: number };
export type Segment = {
  duration: number;
  strong: Lane;
  weak: Lane;
  leftTrigger?: Lane;
  rightTrigger?: Lane;
};

export const DURATION_MIN = 20;
export const DURATION_MAX = 5000;
export const SEGMENT_MAX = 200;
export const TOTAL_MAX = 30000;
export const RAMP_STEP = 50;
export const CHUNK_MAX = 5000;
export const LANE_STEP = 0.01;
export const DURATION_STEP = 10;

export type LaneName = "strong" | "weak" | "leftTrigger" | "rightTrigger";
export const LANES: readonly LaneName[] = ["strong", "weak", "leftTrigger", "rightTrigger"];

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function clampMagnitude(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return round2(clamp(value, 0, 1));
}

export function clampDuration(value: number): number {
  if (!Number.isFinite(value)) return DURATION_MIN;
  return Math.round(clamp(value, DURATION_MIN, DURATION_MAX));
}

function cleanLane(lane: Lane): Lane {
  const start = clampMagnitude(lane.start);
  if (lane.end === undefined) return { start };
  const end = clampMagnitude(lane.end);
  return end === start ? { start } : { start, end };
}

/** Clamps a segment into its limits. Trigger lanes that are silent are dropped. */
export function clampSegment(seg: Segment): Segment {
  const out: Segment = { duration: clampDuration(seg.duration), strong: cleanLane(seg.strong), weak: cleanLane(seg.weak) };
  for (const name of ["leftTrigger", "rightTrigger"] as const) {
    const lane = seg[name];
    if (lane && (lane.start > 0 || (lane.end ?? 0) > 0)) out[name] = cleanLane(lane);
  }
  return out;
}

export function totalDuration(segments: readonly Segment[]): number {
  return segments.reduce((sum, s) => sum + s.duration, 0);
}

export function newSegment(partial: Partial<Segment> = {}): Segment {
  return clampSegment({ duration: 200, strong: { start: 0.5 }, weak: { start: 0 }, ...partial });
}

/** Magnitude of a lane at time t (ms) inside a segment of the given duration (linear ramp if end is set). */
export function laneAt(lane: Lane | undefined, t: number, duration: number): number {
  if (!lane) return 0;
  if (lane.end === undefined || duration <= 0) return lane.start;
  return lane.start + (lane.end - lane.start) * clamp(t / duration, 0, 1);
}

export type Chunk = {
  /** Offset from the start of the pattern, ms. */
  start: number;
  duration: number;
  strong: number;
  weak: number;
  leftTrigger: number;
  rightTrigger: number;
  segment: number;
};

/**
 * Turns segments into constant-magnitude chunks: ramp segments are split into
 * steps of RAMP_STEP ms (the middle value of each step), and every chunk is at
 * most CHUNK_MAX ms.
 */
export function expand(segments: readonly Segment[], rampStep = RAMP_STEP, chunkMax = CHUNK_MAX): Chunk[] {
  const out: Chunk[] = [];
  let offset = 0;
  segments.forEach((seg, index) => {
    const ramped = LANES.some((name) => seg[name]?.end !== undefined);
    const step = ramped ? rampStep : chunkMax;
    for (let t = 0; t < seg.duration; t += step) {
      const len = Math.min(step, seg.duration - t);
      const mid = t + len / 2;
      out.push({
        start: offset + t,
        duration: len,
        strong: round2(laneAt(seg.strong, mid, seg.duration)),
        weak: round2(laneAt(seg.weak, mid, seg.duration)),
        leftTrigger: round2(laneAt(seg.leftTrigger, mid, seg.duration)),
        rightTrigger: round2(laneAt(seg.rightTrigger, mid, seg.duration)),
        segment: index,
      });
    }
    offset += seg.duration;
  });
  // Merge neighbouring flat chunks of the same segment when the limit allows it.
  const merged: Chunk[] = [];
  for (const chunk of out) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.segment === chunk.segment &&
      last.duration + chunk.duration <= chunkMax &&
      last.strong === chunk.strong &&
      last.weak === chunk.weak &&
      last.leftTrigger === chunk.leftTrigger &&
      last.rightTrigger === chunk.rightTrigger
    ) {
      last.duration += chunk.duration;
    } else merged.push({ ...chunk });
  }
  return merged;
}

export type PatternIssue = { segment: number | null; code: "list" | "segment" | "duration" | "lane" | "total" | "tooMany" };

const LANE_KEYS = new Set<string>(LANES);

function plain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function laneIssue(value: unknown): boolean {
  if (!plain(value)) return true;
  if (Object.keys(value).some((k) => k !== "start" && k !== "end")) return true;
  if (typeof value.start !== "number" || !Number.isFinite(value.start) || value.start < 0 || value.start > 1) return true;
  if (value.end !== undefined && (typeof value.end !== "number" || !Number.isFinite(value.end) || value.end < 0 || value.end > 1)) return true;
  return false;
}

/** Strict check of a segment list (for imports and shared links). Empty list = valid. */
export function patternIssues(value: unknown): PatternIssue[] {
  if (!Array.isArray(value)) return [{ segment: null, code: "list" }];
  if (value.length > SEGMENT_MAX) return [{ segment: null, code: "tooMany" }];
  const issues: PatternIssue[] = [];
  let total = 0;
  value.forEach((seg, i) => {
    if (!plain(seg) || Object.keys(seg).some((k) => k !== "duration" && !LANE_KEYS.has(k))) {
      issues.push({ segment: i, code: "segment" });
      return;
    }
    if (typeof seg.duration !== "number" || !Number.isFinite(seg.duration) || seg.duration < DURATION_MIN || seg.duration > DURATION_MAX) {
      issues.push({ segment: i, code: "duration" });
    } else total += seg.duration;
    if (laneIssue(seg.strong) || laneIssue(seg.weak) || (seg.leftTrigger !== undefined && laneIssue(seg.leftTrigger)) || (seg.rightTrigger !== undefined && laneIssue(seg.rightTrigger))) {
      issues.push({ segment: i, code: "lane" });
    }
  });
  if (!issues.length && value.length === 0) issues.push({ segment: null, code: "list" });
  if (total > TOTAL_MAX) issues.push({ segment: null, code: "total" });
  return issues;
}

/** Copies a validated segment list, keeping only known fields. */
export function copySegments(value: unknown): Segment[] {
  return (value as Segment[]).map((s) => {
    const out: Segment = { duration: s.duration, strong: { ...s.strong }, weak: { ...s.weak } };
    if (s.leftTrigger) out.leftTrigger = { ...s.leftTrigger };
    if (s.rightTrigger) out.rightTrigger = { ...s.rightTrigger };
    return out;
  });
}

/** Tolerant clean-up for stored patterns: clamps numbers, drops broken segments. */
export function sanitizeSegments(value: unknown): Segment[] {
  if (!Array.isArray(value)) return [];
  const out: Segment[] = [];
  let total = 0;
  for (const raw of value) {
    if (out.length >= SEGMENT_MAX) break;
    if (!plain(raw)) continue;
    const lane = (v: unknown): Lane | null => {
      if (!plain(v) || typeof v.start !== "number") return null;
      const l: Lane = { start: clampMagnitude(v.start) };
      if (typeof v.end === "number") l.end = clampMagnitude(v.end);
      return l;
    };
    const strong = lane(raw.strong);
    const weak = lane(raw.weak);
    if (!strong || !weak || typeof raw.duration !== "number") continue;
    const seg = clampSegment({
      duration: raw.duration,
      strong,
      weak,
      leftTrigger: lane(raw.leftTrigger) ?? undefined,
      rightTrigger: lane(raw.rightTrigger) ?? undefined,
    });
    if (total + seg.duration > TOTAL_MAX) {
      const rest = TOTAL_MAX - total;
      if (rest < DURATION_MIN) break;
      seg.duration = rest;
    }
    out.push(seg);
    total += seg.duration;
  }
  return out;
}

export function moveSegment<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/** Can the list take a segment of this length without breaking the limits? */
export function canAdd(list: readonly Segment[], duration: number): "ok" | "tooMany" | "tooLong" {
  if (list.length >= SEGMENT_MAX) return "tooMany";
  if (totalDuration(list) + duration > TOTAL_MAX) return "tooLong";
  return "ok";
}

export function segmentsEqual(a: readonly Segment[], b: readonly Segment[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
