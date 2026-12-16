import assert from "node:assert/strict";
import test from "node:test";
import { detect, motorOutput, type PadLike } from "./haptics.ts";
import { Player, installStopTriggers, type Clock, type StopReason } from "./player.ts";
import type { Segment } from "./model.ts";

class FakeClock implements Clock {
  t = 0;
  private next = 1;
  timers = new Map<number, { at: number; fn: () => void }>();
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.timers.delete(id as number);
  };
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      let pick: [number, { at: number; fn: () => void }] | null = null;
      for (const entry of this.timers) if (entry[1].at <= end && (!pick || entry[1].at < pick[1].at)) pick = entry;
      if (!pick) break;
      this.timers.delete(pick[0]);
      this.t = pick[1].at;
      pick[1].fn();
    }
    this.t = end;
  }
}

type Call = { kind: "playEffect"; at: number; type: string; params: Record<string, number> } | { kind: "reset"; at: number } | { kind: "pulse"; at: number; value: number; duration: number };

function mockPad(clock: FakeClock, kind: "dual" | "trigger" | "pulse" | "none" | "throws" = "dual") {
  const log: Call[] = [];
  const pad: PadLike & { index: number; id: string; connected: boolean } = { index: 0, id: "Mock Pad", connected: true };
  if (kind === "dual" || kind === "trigger") {
    pad.vibrationActuator = {
      type: "dual-rumble",
      effects: kind === "trigger" ? ["dual-rumble", "trigger-rumble"] : ["dual-rumble"],
      playEffect: (type, params) => {
        log.push({ kind: "playEffect", at: clock.t, type, params: { ...(params ?? {}) } });
        return Promise.resolve("complete");
      },
      reset: () => {
        log.push({ kind: "reset", at: clock.t });
        return Promise.resolve("complete");
      },
    };
  } else if (kind === "pulse") {
    pad.hapticActuators = [
      {
        pulse: (value, duration) => {
          log.push({ kind: "pulse", at: clock.t, value, duration });
          return Promise.resolve(true);
        },
      },
    ];
  } else if (kind === "throws") {
    Object.defineProperty(pad, "vibrationActuator", {
      get() {
        throw new Error("blocked");
      },
    });
  }
  return { pad, log };
}

const flat = (duration: number, strong: number, weak: number): Segment => ({ duration, strong: { start: strong }, weak: { start: weak } });

function setup(kind: Parameters<typeof mockPad>[1] = "dual") {
  const clock = new FakeClock();
  const { pad, log } = mockPad(clock, kind);
  const stops: StopReason[] = [];
  const player = new Player({ clock, getOutput: () => motorOutput(pad), onStop: (r) => stops.push(r) });
  return { clock, pad, log, player, stops };
}

test("segments play in order with the right playEffect parameters and timing", () => {
  const { clock, log, player, stops } = setup();
  assert.equal(player.start([flat(200, 1, 0), flat(300, 0, 0.5), flat(100, 0.25, 0.25)], false), true);
  clock.advance(1000);
  assert.deepEqual(
    log.map((c) => (c.kind === "playEffect" ? [c.at, c.type, c.params.duration, c.params.strongMagnitude, c.params.weakMagnitude, c.params.startDelay] : [c.kind, c.at])),
    [
      [0, "dual-rumble", 200, 1, 0, 0],
      [200, "dual-rumble", 300, 0, 0.5, 0],
      [500, "dual-rumble", 100, 0.25, 0.25, 0],
      ["reset", 600],
    ],
  );
  assert.deepEqual(stops, ["end"]);
  assert.equal(player.isPlaying(), false);
});

test("ramps are played as 50 ms steps", () => {
  const { clock, log, player } = setup();
  player.start([{ duration: 200, strong: { start: 0, end: 1 }, weak: { start: 0 } }], false);
  clock.advance(500);
  const plays = log.filter((c) => c.kind === "playEffect");
  assert.deepEqual(plays.map((c) => c.kind === "playEffect" && [c.at, c.params.duration, c.params.strongMagnitude]), [[0, 50, 0.13], [50, 50, 0.38], [100, 50, 0.63], [150, 50, 0.88]]);
});

test("long segments are split into playEffect calls of at most 5000 ms", () => {
  const { clock, log, player } = setup();
  player.start([{ duration: 5000, strong: { start: 0, end: 1 }, weak: { start: 0.5 } }, flat(5000, 0.2, 0.2)], false);
  clock.advance(11000);
  const plays = log.filter((c) => c.kind === "playEffect") as Extract<Call, { kind: "playEffect" }>[];
  assert.ok(plays.length >= 90, String(plays.length));
  for (const p of plays) assert.ok(p.params.duration <= 5000 && p.params.duration > 0);
  assert.equal(plays.reduce((n, p) => n + p.params.duration, 0), 10000);
  assert.equal(log[log.length - 1].kind, "reset");
});

test("loop repeats until stopped, and stop calls reset", () => {
  const { clock, log, player } = setup();
  player.start([flat(100, 1, 1)], true);
  clock.advance(350);
  assert.equal(log.filter((c) => c.kind === "playEffect").length, 4);
  player.stop("stop");
  assert.equal(log[log.length - 1].kind, "reset");
  const n = log.length;
  clock.advance(1000);
  assert.equal(log.length, n, "no more effects after stop");
  player.stop("stop");
  assert.equal(log.length, n, "stopping twice does not reset again");
});

class Target {
  listeners = new Map<string, ((e: Event) => void)[]>();
  visibilityState = "visible";
  addEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: (e: Event) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  fire(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn({ type } as Event);
  }
}

test("stop triggers: hidden tab, window blur, pad disconnect and pagehide each stop and reset", () => {
  for (const [where, event, reason] of [["doc", "visibilitychange", "hidden"], ["win", "blur", "blur"], ["win", "gamepaddisconnected", "disconnect"], ["win", "pagehide", "pagehide"]] as const) {
    const { clock, log, player, stops } = setup();
    const win = new Target();
    const doc = new Target();
    const off = installStopTriggers(player, win, doc);
    player.start([flat(1000, 1, 1)], true);
    clock.advance(100);
    if (where === "doc") {
      doc.visibilityState = "hidden";
      doc.fire(event);
    } else win.fire(event);
    assert.equal(player.isPlaying(), false, event);
    assert.equal(log[log.length - 1].kind, "reset", event);
    assert.deepEqual(stops, [reason]);
    off();
  }
  // visibilitychange to visible does not stop.
  const { player } = setup();
  const win = new Target();
  const doc = new Target();
  installStopTriggers(player, win, doc);
  player.start([flat(1000, 1, 1)], false);
  doc.fire("visibilitychange");
  assert.equal(player.isPlaying(), true);
});

test("feature detection: dual-rumble, trigger-rumble, pulse fallback, none, throwing getters", () => {
  const clock = new FakeClock();
  assert.deepEqual(detect(mockPad(clock, "dual").pad), { support: "dual", trigger: false });
  assert.deepEqual(detect(mockPad(clock, "trigger").pad), { support: "dual", trigger: true });
  assert.deepEqual(detect(mockPad(clock, "pulse").pad), { support: "pulse", trigger: false });
  assert.deepEqual(detect(mockPad(clock, "none").pad), { support: "none", trigger: false });
  assert.deepEqual(detect(mockPad(clock, "throws").pad), { support: "none", trigger: false });
  assert.deepEqual(detect(null), { support: "none", trigger: false });
  assert.deepEqual(detect({ vibrationActuator: { playEffect: () => undefined } }), { support: "dual", trigger: false }, "no list: treated as dual-rumble");
  assert.deepEqual(detect({ vibrationActuator: { effects: ["something-else"], playEffect: () => undefined } }), { support: "none", trigger: false });
  assert.deepEqual(detect({ vibrationActuator: { effects: ["dual-rumble"] } }), { support: "none", trigger: false }, "no playEffect");
  assert.equal(motorOutput(mockPad(clock, "none").pad), null);
});

test("trigger-rumble pads get trigger values; pulse pads get max(strong, weak)", () => {
  const a = setup("trigger");
  a.player.start([{ duration: 100, strong: { start: 0.2 }, weak: { start: 0.3 }, leftTrigger: { start: 0.7 }, rightTrigger: { start: 0.4 } }], false);
  a.clock.advance(200);
  const first = a.log[0];
  assert.ok(first.kind === "playEffect");
  if (first.kind === "playEffect") {
    assert.equal(first.type, "trigger-rumble");
    assert.equal(first.params.leftTrigger, 0.7);
    assert.equal(first.params.rightTrigger, 0.4);
  }
  assert.equal(a.log[1].kind, "reset");
  const b = setup("pulse");
  b.player.start([flat(100, 0.2, 0.6)], false);
  b.clock.advance(200);
  assert.deepEqual(b.log, [{ kind: "pulse", at: 0, value: 0.6, duration: 100 }, { kind: "pulse", at: 100, value: 0, duration: 0 }]);
});

test("without an actuator the visual playback still runs and nothing throws", () => {
  const { clock, player, stops } = setup("none");
  assert.equal(player.start([flat(200, 1, 0), flat(200, 0, 1)], false), true);
  clock.advance(150);
  assert.equal(player.state().playing, true);
  assert.ok(Math.abs(player.state().position - 150) < 1);
  clock.advance(50);
  assert.equal(player.state().segment, 1);
  clock.advance(300);
  assert.deepEqual(stops, ["end"]);
  const c = setup("throws");
  assert.equal(c.player.start([flat(100, 1, 1)], false), true);
  c.clock.advance(200);
  assert.deepEqual(c.stops, ["end"]);
});

test("rejected playEffect promises are swallowed", async () => {
  const log: string[] = [];
  const pad: PadLike = {
    vibrationActuator: {
      effects: ["dual-rumble"],
      playEffect: () => Promise.reject(new Error("NotSupportedError")),
      reset: () => Promise.reject(new Error("InvalidStateError")),
    },
  };
  const out = motorOutput(pad)!;
  out.play({ start: 0, duration: 100, strong: 1, weak: 1, leftTrigger: 0, rightTrigger: 0, segment: 0 }, 100);
  out.reset();
  await new Promise((r) => setTimeout(r, 10));
  process.on("unhandledRejection", () => log.push("unhandled"));
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(log, []);
});
