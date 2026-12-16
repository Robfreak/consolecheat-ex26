import type { Segment } from "./model.ts";

export type PresetId = "heartbeat" | "explosion" | "engine" | "rain" | "hit" | "countdown" | "sos";
export const PRESET_IDS: readonly PresetId[] = ["heartbeat", "explosion", "engine", "rain", "hit", "countdown", "sos"];

const s = (duration: number, strong: number, weak: number, extra: Partial<Segment> = {}): Segment => ({ duration, strong: { start: strong }, weak: { start: weak }, ...extra });

/** Deterministic pseudo-random values (mulberry32) so "Regen" is always the same pattern. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rain(): Segment[] {
  const r = rng(20261216);
  const out: Segment[] = [];
  for (let i = 0; i < 24; i++) {
    const drop = 0.15 + Math.round(r() * 45) / 100;
    const side = i % 3;
    out.push(s(40 + Math.floor(r() * 40), 0, Math.round(drop * 100) / 100, side === 0 ? { leftTrigger: { start: 0.2 } } : side === 1 ? { rightTrigger: { start: 0.2 } } : {}));
    out.push(s(40 + Math.floor(r() * 60), 0, 0.05));
  }
  return out;
}

function sos(): Segment[] {
  const out: Segment[] = [];
  const dot = 120, dash = 360;
  const letters = [[dot, dot, dot], [dash, dash, dash], [dot, dot, dot]];
  letters.forEach((letter, li) => {
    letter.forEach((len, i) => {
      out.push(s(len, 1, 0.3));
      if (i < letter.length - 1) out.push(s(dot, 0, 0));
    });
    out.push(s(li < letters.length - 1 ? dash : 600, 0, 0));
  });
  return out;
}

export const PRESETS: Record<PresetId, Segment[]> = {
  heartbeat: [s(120, 0.9, 0.2), s(120, 0, 0), s(100, 0.6, 0.3), s(660, 0, 0)],
  explosion: [
    { duration: 150, strong: { start: 0.6, end: 1 }, weak: { start: 0.4, end: 1 }, leftTrigger: { start: 0.5, end: 1 }, rightTrigger: { start: 0.5, end: 1 } },
    { duration: 1200, strong: { start: 1, end: 0 }, weak: { start: 0.8, end: 0.2 } },
    { duration: 600, strong: { start: 0.3, end: 0 }, weak: { start: 0.4, end: 0 } },
  ],
  engine: [
    { duration: 1500, strong: { start: 0.2, end: 0.8 }, weak: { start: 0.4, end: 1 } },
    s(1500, 0.6, 0.8),
    { duration: 1000, strong: { start: 0.8, end: 0.2 }, weak: { start: 0.8, end: 0.3 } },
  ],
  rain: rain(),
  hit: [s(80, 1, 1, { leftTrigger: { start: 0.6 }, rightTrigger: { start: 0.6 } }), s(120, 0.4, 0), s(200, 0, 0.1)],
  countdown: [s(200, 0.5, 0.3), s(800, 0, 0), s(200, 0.5, 0.3), s(800, 0, 0), s(200, 0.5, 0.3), s(800, 0, 0), s(800, 1, 0.8)],
  sos: sos(),
};

export type MotorTest = "strong" | "weak" | "left" | "right";
export const MOTOR_TESTS: readonly MotorTest[] = ["strong", "weak", "left", "right"];

/** One motor alone, gently rising so the check is easy to feel without being harsh. */
export function motorTestPattern(motor: MotorTest): Segment[] {
  const off: Lane0 = { start: 0 };
  const rise = { start: 0.3, end: 1 };
  const seg: Segment = {
    duration: 1500,
    strong: motor === "strong" ? rise : off,
    weak: motor === "weak" ? rise : off,
  };
  if (motor === "left") seg.leftTrigger = rise;
  if (motor === "right") seg.rightTrigger = rise;
  return [seg, { duration: 500, strong: { start: 0 }, weak: { start: 0 } }];
}
type Lane0 = { start: number };
