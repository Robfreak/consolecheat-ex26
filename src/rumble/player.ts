// Plays a pattern chunk by chunk: each chunk is scheduled when the previous one
// ends, and no single playEffect call is longer than CHUNK_MAX (5000 ms).
import { CHUNK_MAX, RAMP_STEP, expand, laneAt, type Chunk, type Segment } from "./model.ts";
import type { MotorOutput } from "./haptics.ts";

export type Clock = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
};

export const realClock: Clock = {
  now: () => (typeof performance !== "undefined" ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export type StopReason = "end" | "stop" | "hidden" | "blur" | "disconnect" | "pagehide" | "padchange" | "new";
export type Intensity = { strong: number; weak: number; leftTrigger: number; rightTrigger: number };

export type PlayerState = {
  playing: boolean;
  /** Position in the pattern, ms. */
  position: number;
  total: number;
  loop: boolean;
  segment: number;
  intensity: Intensity;
};

const ZERO: Intensity = { strong: 0, weak: 0, leftTrigger: 0, rightTrigger: 0 };

export type PlayerOptions = {
  clock?: Clock;
  getOutput: () => MotorOutput | null;
  onChange?: (state: PlayerState) => void;
  onStop?: (reason: StopReason) => void;
  /** Lookahead: how early (ms) the next chunk is queued. 0 = exactly at the boundary. */
};

export class Player {
  private clock: Clock;
  private opts: PlayerOptions;
  private chunks: Chunk[] = [];
  private segments: Segment[] = [];
  private total = 0;
  private index = 0;
  private loopStart = 0;
  private timer: unknown = null;
  private playing = false;
  private loop = false;
  private output: MotorOutput | null = null;

  constructor(opts: PlayerOptions) {
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
  }

  isPlaying(): boolean {
    return this.playing;
  }

  getTotal(): number {
    return this.total;
  }

  start(segments: readonly Segment[], loop: boolean): boolean {
    if (this.playing) this.stop("new");
    this.segments = segments.map((s) => ({ ...s }));
    this.chunks = expand(this.segments, RAMP_STEP, CHUNK_MAX);
    this.total = this.segments.reduce((sum, s) => sum + s.duration, 0);
    if (!this.chunks.length || this.total <= 0) return false;
    this.loop = loop;
    this.index = 0;
    this.playing = true;
    this.output = this.opts.getOutput();
    this.loopStart = this.clock.now();
    this.playChunk();
    return true;
  }

  /** Stops playback and resets the motors. Safe to call when not playing. */
  stop(reason: StopReason = "stop"): void {
    const was = this.playing;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.playing = false;
    const out = this.output ?? this.opts.getOutput();
    if (was && out) out.reset();
    this.output = null;
    if (was) {
      this.emit();
      this.opts.onStop?.(reason);
    }
  }

  private playChunk(): void {
    const chunk = this.chunks[this.index];
    const duration = Math.min(chunk.duration, CHUNK_MAX);
    if (this.output) this.output.play(chunk, duration);
    const due = this.loopStart + chunk.start + chunk.duration;
    const delay = Math.max(0, due - this.clock.now());
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.advance();
    }, delay);
    this.emit();
  }

  private advance(): void {
    if (!this.playing) return;
    this.index++;
    if (this.index >= this.chunks.length) {
      if (this.loop) {
        this.index = 0;
        this.loopStart = this.clock.now();
      } else {
        this.playing = false;
        if (this.output) this.output.reset();
        this.output = null;
        this.emit();
        this.opts.onStop?.("end");
        return;
      }
    }
    this.playChunk();
  }

  /** Current position and lane values (used for the playhead and the visual preview). */
  state(now = this.clock.now()): PlayerState {
    if (!this.playing) return { playing: false, position: 0, total: this.total, loop: this.loop, segment: -1, intensity: { ...ZERO } };
    const position = Math.min(this.total, Math.max(0, now - this.loopStart));
    let offset = 0;
    let segment = this.segments.length - 1;
    for (let i = 0; i < this.segments.length; i++) {
      if (position < offset + this.segments[i].duration) {
        segment = i;
        break;
      }
      offset += this.segments[i].duration;
    }
    const seg = this.segments[segment];
    const t = position - offset;
    return {
      playing: true,
      position,
      total: this.total,
      loop: this.loop,
      segment,
      intensity: {
        strong: seg ? laneAt(seg.strong, t, seg.duration) : 0,
        weak: seg ? laneAt(seg.weak, t, seg.duration) : 0,
        leftTrigger: seg ? laneAt(seg.leftTrigger, t, seg.duration) : 0,
        rightTrigger: seg ? laneAt(seg.rightTrigger, t, seg.duration) : 0,
      },
    };
  }

  private emit(): void {
    this.opts.onChange?.(this.state());
  }
}

export type StopTarget = {
  addEventListener: (type: string, fn: (event: Event) => void) => void;
  removeEventListener: (type: string, fn: (event: Event) => void) => void;
};

/**
 * Stops the player on every event that means "the user is no longer looking at
 * this page or the pad is gone": visibilitychange (hidden), window blur,
 * gamepaddisconnected and pagehide (unload / back-forward cache).
 */
export function installStopTriggers(player: Player, win: StopTarget, doc: StopTarget & { visibilityState?: string }): () => void {
  const onVisibility = () => {
    if (doc.visibilityState === "hidden") player.stop("hidden");
  };
  const onBlur = () => player.stop("blur");
  const onDisconnect = () => player.stop("disconnect");
  const onHide = () => player.stop("pagehide");
  doc.addEventListener("visibilitychange", onVisibility);
  win.addEventListener("blur", onBlur);
  win.addEventListener("gamepaddisconnected", onDisconnect);
  win.addEventListener("pagehide", onHide);
  return () => {
    doc.removeEventListener("visibilitychange", onVisibility);
    win.removeEventListener("blur", onBlur);
    win.removeEventListener("gamepaddisconnected", onDisconnect);
    win.removeEventListener("pagehide", onHide);
  };
}
