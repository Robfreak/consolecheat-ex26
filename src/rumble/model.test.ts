import assert from "node:assert/strict";
import test from "node:test";
import {
  CHUNK_MAX,
  RAMP_STEP,
  canAdd,
  clampDuration,
  clampMagnitude,
  clampSegment,
  expand,
  laneAt,
  moveSegment,
  patternIssues,
  sanitizeSegments,
  totalDuration,
  type Segment,
} from "./model.ts";
import { MOTOR_TESTS, PRESET_IDS, PRESETS, motorTestPattern } from "./presets.ts";

const flat = (duration: number, strong: number, weak: number): Segment => ({ duration, strong: { start: strong }, weak: { start: weak } });

test("durations and magnitudes are clamped to their limits", () => {
  assert.equal(clampDuration(1), 20);
  assert.equal(clampDuration(19.6), 20);
  assert.equal(clampDuration(5000.4), 5000);
  assert.equal(clampDuration(99999), 5000);
  assert.equal(clampDuration(Number.NaN), 20);
  assert.equal(clampDuration(123.4), 123);
  assert.equal(clampMagnitude(-1), 0);
  assert.equal(clampMagnitude(1.5), 1);
  assert.equal(clampMagnitude(0.333), 0.33);
  assert.equal(clampMagnitude(Number.POSITIVE_INFINITY), 0);
  const s = clampSegment({ duration: 3, strong: { start: 2, end: -1 }, weak: { start: 0.5, end: 0.5 }, leftTrigger: { start: 0 } });
  assert.deepEqual(s, { duration: 20, strong: { start: 1, end: 0 }, weak: { start: 0.5 } }, "ramp to the same value is flattened, silent triggers dropped");
});

test("strict validation of segment lists", () => {
  assert.deepEqual(patternIssues([flat(100, 0.5, 0.5)]), []);
  assert.deepEqual(patternIssues("x").map((i) => i.code), ["list"]);
  assert.deepEqual(patternIssues([]).map((i) => i.code), ["list"]);
  assert.deepEqual(patternIssues([flat(19, 0, 0)]).map((i) => i.code), ["duration"]);
  assert.deepEqual(patternIssues([flat(5001, 0, 0)]).map((i) => i.code), ["duration"]);
  assert.deepEqual(patternIssues([flat(100, 1.2, 0)]).map((i) => i.code), ["lane"]);
  assert.deepEqual(patternIssues([{ duration: 100, strong: { start: 0 } }]).map((i) => i.code), ["lane"]);
  assert.deepEqual(patternIssues([{ ...flat(100, 0, 0), extra: 1 }]).map((i) => i.code), ["segment"]);
  assert.deepEqual(patternIssues(Array.from({ length: 7 }, () => flat(5000, 0, 0))).map((i) => i.code), ["total"]);
  assert.deepEqual(patternIssues(Array.from({ length: 201 }, () => flat(20, 0, 0))).map((i) => i.code), ["tooMany"]);
  assert.equal(canAdd(Array.from({ length: 200 }, () => flat(20, 0, 0)), 20), "tooMany");
  assert.equal(canAdd([flat(5000, 0, 0), flat(5000, 0, 0), flat(5000, 0, 0), flat(5000, 0, 0), flat(5000, 0, 0), flat(5000, 0, 0)], 20), "tooLong");
  assert.equal(canAdd([], 200), "ok");
});

test("stored segments are sanitized instead of crashing", () => {
  const out = sanitizeSegments([flat(1, 5, -3), "bad", { duration: "x" }, { duration: 300, strong: { start: 0.2, end: 0.8 }, weak: { start: 0 } }]);
  assert.deepEqual(out, [{ duration: 20, strong: { start: 1 }, weak: { start: 0 } }, { duration: 300, strong: { start: 0.2, end: 0.8 }, weak: { start: 0 } }]);
  const long = sanitizeSegments(Array.from({ length: 10 }, () => flat(5000, 1, 1)));
  assert.equal(totalDuration(long), 30000);
});

test("ramps are expanded into 50 ms steps using the middle value", () => {
  const ramp: Segment = { duration: 200, strong: { start: 0, end: 1 }, weak: { start: 1, end: 0 } };
  const chunks = expand([ramp]);
  assert.equal(RAMP_STEP, 50);
  assert.equal(chunks.length, 4);
  assert.deepEqual(chunks.map((c) => c.strong), [0.13, 0.38, 0.63, 0.88]);
  assert.deepEqual(chunks.map((c) => c.weak), [0.88, 0.63, 0.38, 0.13]);
  assert.deepEqual(chunks.map((c) => c.start), [0, 50, 100, 150]);
  const odd = expand([{ duration: 120, strong: { start: 0, end: 1 }, weak: { start: 0 } }]);
  assert.deepEqual(odd.map((c) => c.duration), [50, 50, 20]);
  assert.equal(laneAt({ start: 0.2, end: 0.6 }, 100, 200), 0.4);
  assert.equal(laneAt({ start: 0.7 }, 100, 200), 0.7);
});

test("every playEffect chunk is at most 5000 ms and flat neighbours merge", () => {
  const chunks = expand([flat(200, 0.5, 0.5), flat(300, 0.5, 0.5), flat(100, 0.9, 0)]);
  assert.deepEqual(chunks.map((c) => [c.start, c.duration, c.strong]), [[0, 200, 0.5], [200, 300, 0.5], [500, 100, 0.9]]);
  const all = [...PRESET_IDS.flatMap((p) => expand(PRESETS[p])), ...expand([{ duration: 5000, strong: { start: 0, end: 1 }, weak: { start: 0 } }])];
  for (const c of all) assert.ok(c.duration <= CHUNK_MAX && c.duration > 0, String(c.duration));
  const forced = expand([flat(5000, 0.5, 0.5)], 50, 1000);
  assert.ok(forced.every((c) => c.duration <= 1000));
  assert.equal(forced.reduce((n, c) => n + c.duration, 0), 5000);
});

test("all presets and motor tests are valid patterns", () => {
  assert.equal(PRESET_IDS.length, 7);
  for (const id of PRESET_IDS) {
    assert.deepEqual(patternIssues(PRESETS[id]), [], id);
    assert.ok(totalDuration(PRESETS[id]) <= 30000, id);
  }
  for (const m of MOTOR_TESTS) assert.deepEqual(patternIssues(motorTestPattern(m)), [], m);
  const strong = motorTestPattern("strong")[0];
  assert.equal(strong.weak.start, 0);
  assert.ok(strong.strong.end === 1);
  const weak = motorTestPattern("weak")[0];
  assert.equal(weak.strong.start, 0);
  assert.ok((weak.weak.end ?? 0) === 1);
});

test("moveSegment reorders without losing items", () => {
  assert.deepEqual(moveSegment([1, 2, 3], 0, 2), [2, 3, 1]);
  assert.deepEqual(moveSegment([1, 2, 3], 2, 0), [3, 1, 2]);
  assert.deepEqual(moveSegment([1, 2, 3], 5, 0), [1, 2, 3]);
});
