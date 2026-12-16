// Vibration support detection and a uniform motor interface. Nothing here throws.
import type { Chunk } from "./model.ts";

export type Support = "dual" | "pulse" | "none";

export type Capabilities = {
  support: Support;
  /** The pad lists "trigger-rumble" (e.g. Xbox), so trigger lanes can be played. */
  trigger: boolean;
};

type EffectParams = Record<string, number>;
export type ActuatorLike = {
  type?: string;
  effects?: readonly string[];
  playEffect?: (type: string, params?: EffectParams) => Promise<unknown> | unknown;
  reset?: () => Promise<unknown> | unknown;
};
export type PadLike = {
  index?: number;
  id?: string;
  connected?: boolean;
  vibrationActuator?: ActuatorLike | null;
  hapticActuators?: readonly ({ pulse?: (value: number, duration: number) => Promise<unknown> | unknown; type?: string } | null)[] | null;
};

function quiet<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** Reads an actuator property defensively (some browsers throw on access). */
function prop<T>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== "object") return undefined;
  return quiet(() => (obj as Record<string, T>)[key], undefined);
}

export function detect(pad: PadLike | null | undefined): Capabilities {
  if (!pad) return { support: "none", trigger: false };
  const actuator = prop<ActuatorLike | null>(pad, "vibrationActuator");
  if (actuator && typeof prop(actuator, "playEffect") === "function") {
    const effects = prop<readonly string[]>(actuator, "effects");
    const type = prop<string>(actuator, "type");
    const list = Array.isArray(effects) ? effects : typeof type === "string" ? [type] : [];
    if (list.includes("dual-rumble")) return { support: "dual", trigger: list.includes("trigger-rumble") };
    // An actuator without a list (older Chrome) is treated as dual-rumble.
    if (!list.length) return { support: "dual", trigger: false };
  }
  const haptic = prop<readonly ({ pulse?: unknown } | null)[]>(pad, "hapticActuators");
  if (Array.isArray(haptic) && haptic.some((h) => typeof prop(h, "pulse") === "function")) return { support: "pulse", trigger: false };
  return { support: "none", trigger: false };
}

function swallow(result: unknown) {
  if (result && typeof (result as Promise<unknown>).then === "function") (result as Promise<unknown>).then(undefined, () => {});
}

export type MotorOutput = {
  support: Support;
  trigger: boolean;
  /** Plays one chunk; duration is at most CHUNK_MAX. */
  play: (chunk: Chunk, duration: number) => void;
  /** Stops all motors. */
  reset: () => void;
};

function pulseOf(pad: PadLike) {
  const haptic = prop<readonly ({ pulse?: (v: number, d: number) => unknown } | null)[]>(pad, "hapticActuators") ?? [];
  return haptic.find((h) => typeof prop(h, "pulse") === "function") ?? null;
}

/** Builds the output for a pad. Returns null when the pad cannot vibrate. */
export function motorOutput(pad: PadLike | null | undefined): MotorOutput | null {
  if (!pad) return null;
  const caps = detect(pad);
  if (caps.support === "dual") {
    const actuator = prop<ActuatorLike>(pad, "vibrationActuator")!;
    const reset = () => {
      try {
        if (typeof actuator.reset === "function") swallow(actuator.reset());
        else swallow(actuator.playEffect!("dual-rumble", { duration: 0, strongMagnitude: 0, weakMagnitude: 0 }));
      } catch {
        // A pad that vanished mid-play cannot be reset; nothing to report.
      }
    };
    const play = (chunk: Chunk, duration: number) => {
      const params: EffectParams = { startDelay: 0, duration, strongMagnitude: chunk.strong, weakMagnitude: chunk.weak };
      if (caps.trigger) {
        params.leftTrigger = chunk.leftTrigger;
        params.rightTrigger = chunk.rightTrigger;
      }
      try {
        swallow(actuator.playEffect!(caps.trigger ? "trigger-rumble" : "dual-rumble", params));
      } catch {
        // Ignored: the visual preview keeps running.
      }
    };
    return { support: "dual", trigger: caps.trigger, play, reset };
  }
  if (caps.support === "pulse") {
    const h = pulseOf(pad)!;
    return {
      support: "pulse",
      trigger: false,
      play: (chunk, duration) => {
        try {
          swallow(h.pulse!(Math.max(chunk.strong, chunk.weak), duration));
        } catch {
          // Ignored.
        }
      },
      reset: () => {
        try {
          swallow(h.pulse!(0, 0));
        } catch {
          // Ignored.
        }
      },
    };
  }
  return null;
}
