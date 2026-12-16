// Gamepad input, polled once per animation frame. Pure helpers so they can be tested with mocks.
// Standard mapping: 0 = Cross/A, 1 = Circle/B, 4 = L1, 5 = R1, 12–15 = D-pad up/down/left/right.
// Same pollPad pattern as consolecheat-ex15 (src/chiptune/gamepad.ts).

export const DEADZONE = 0.5;

export type PadAction = "up" | "down" | "left" | "right" | "playToggle" | "stop" | "prevPreset" | "nextPreset";

export const BUTTON_ACTIONS: Record<number, PadAction> = {
  0: "playToggle",
  1: "stop",
  4: "prevPreset",
  5: "nextPreset",
  12: "up",
  13: "down",
  14: "left",
  15: "right",
};

export type PadLike = {
  connected?: boolean;
  buttons: readonly { pressed: boolean; value?: number }[];
  axes: readonly number[];
};

/** Pressed state of buttons 0–15. The left stick counts as the D-pad beyond the dead zone. */
export function readButtons(pad: PadLike): boolean[] {
  const out = Array.from({ length: 16 }, (_, i) => {
    const button = pad.buttons[i];
    return !!button && (button.pressed || (button.value ?? 0) > 0.5);
  });
  const x = pad.axes[0] ?? 0;
  const y = pad.axes[1] ?? 0;
  if (y < -DEADZONE) out[12] = true;
  if (y > DEADZONE) out[13] = true;
  if (x < -DEADZONE) out[14] = true;
  if (x > DEADZONE) out[15] = true;
  return out;
}

/** Buttons that went from released to pressed since the last frame. */
export function risingEdges(prev: readonly boolean[], next: readonly boolean[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < next.length; i += 1) if (next[i] && !prev[i]) out.push(i);
  return out;
}

export function edgeActions(prev: readonly boolean[], next: readonly boolean[]): PadAction[] {
  return risingEdges(prev, next)
    .map((index) => BUTTON_ACTIONS[index])
    .filter((action): action is PadAction => action !== undefined);
}

/** The first connected pad from navigator.getGamepads(), or null. */
export function firstPad(pads: readonly (PadLike | null)[] | null | undefined): PadLike | null {
  if (!pads) return null;
  for (const pad of pads) if (pad && pad.connected !== false) return pad;
  return null;
}

/** What the previous poll saw: which pad, and which buttons were down. */
export type PadMemory = { key: string; buttons: boolean[] };

function padKey(pad: PadLike): string {
  const meta = pad as PadLike & { id?: string; index?: number };
  return (meta.index ?? 0) + ":" + (meta.id ?? "");
}

/**
 * One poll. The first poll of a pad (no memory, after a disconnect, or a different pad)
 * only records the button state and emits nothing, so a button that is already held
 * when the pad connects or the page loads does not fire. No pad clears the memory.
 */
export function pollPad(pad: PadLike | null, memory: PadMemory | null): { actions: PadAction[]; memory: PadMemory | null } {
  if (!pad) return { actions: [], memory: null };
  const next: PadMemory = { key: padKey(pad), buttons: readButtons(pad) };
  if (!memory || memory.key !== next.key) return { actions: [], memory: next };
  return { actions: edgeActions(memory.buttons, next.buttons), memory: next };
}

export type KeyTarget = { tagName?: string; isContentEditable?: boolean; type?: string } | null | undefined;

function tag(el: KeyTarget): string {
  return el?.tagName ? el.tagName.toUpperCase() : "";
}

export function isRange(el: KeyTarget): boolean {
  return tag(el) === "INPUT" && (el?.type ?? "").toLowerCase() === "range";
}

/** Text fields, textareas, selects, sliders and editable content: no pad actions and no letter/space shortcuts. */
export function isFormControl(el: KeyTarget): boolean {
  if (!el || !el.tagName) return false;
  const t = tag(el);
  if (el.isContentEditable) return true;
  if (t === "TEXTAREA" || t === "SELECT") return true;
  if (t !== "INPUT") return false;
  const type = (el.type ?? "text").toLowerCase();
  return !["checkbox", "radio", "button", "submit", "reset", "file", "color"].includes(type);
}

export type ShortcutKey = {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
};

export type Shortcut = "playToggle" | "delete" | "undo" | "redo" | "prev" | "next" | "first" | "last" | "moveLeft" | "moveRight" | null;

/**
 * Keyboard shortcuts. In text fields, selects and sliders nothing fires, except
 * undo/redo (Ctrl/Cmd+Z, Ctrl+Y, Ctrl+Shift+Z), which also work on sliders and selects.
 */
export function shortcutFor(e: ShortcutKey, target: KeyTarget): Shortcut {
  if (e.altKey) return null;
  const mod = !!(e.ctrlKey || e.metaKey);
  const k = e.key.toLowerCase();
  const inControl = isFormControl(target);
  const undoAllowed = !inControl || isRange(target) || tag(target) === "SELECT";
  if (mod && k === "z") return undoAllowed ? (e.shiftKey ? "redo" : "undo") : null;
  if (mod && k === "y") return undoAllowed ? "redo" : null;
  if (mod) return null;
  if (inControl) return null;
  if (e.key === " " || e.code === "Space") return tag(target) === "BUTTON" || tag(target) === "A" ? null : "playToggle";
  if (e.key === "Delete" || e.key === "Backspace") return "delete";
  if (e.key === "ArrowLeft" && !e.shiftKey) return "prev";
  if (e.key === "ArrowRight" && !e.shiftKey) return "next";
  if (e.key === "ArrowLeft" && e.shiftKey) return "moveLeft";
  if (e.key === "ArrowRight" && e.shiftKey) return "moveRight";
  if (e.key === "Home") return "first";
  if (e.key === "End") return "last";
  return null;
}

/** Next index in a list for up/down, clamped. -1 means nothing focused yet. */
export function moveIndex(current: number, length: number, delta: number): number {
  if (length <= 0) return -1;
  if (current < 0) return delta > 0 ? 0 : length - 1;
  return Math.min(length - 1, Math.max(0, current + delta));
}

/** Cycles a tab list for L1/R1. */
export function cycle<T>(list: readonly T[], current: T, delta: number): T {
  const i = Math.max(0, list.indexOf(current));
  return list[(i + delta + list.length) % list.length];
}
