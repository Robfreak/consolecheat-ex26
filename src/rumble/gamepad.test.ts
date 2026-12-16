import assert from "node:assert/strict";
import test from "node:test";
import { BUTTON_ACTIONS, edgeActions, isFormControl, pollPad, readButtons, shortcutFor, type PadLike, type PadMemory } from "./gamepad.ts";
import { commit, createHistory, redo, undo } from "./history.ts";

function pad(pressed: number[], extra: { id?: string; index?: number; axes?: number[] } = {}): PadLike {
  return {
    connected: true,
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
    axes: extra.axes ?? [0, 0, 0, 0],
    ...({ id: extra.id ?? "Pad A", index: extra.index ?? 0 } as object),
  } as PadLike;
}

test("the mapping: × plays/stops, ○ stops, D-pad selects, L1/R1 switch presets", () => {
  assert.equal(BUTTON_ACTIONS[0], "playToggle");
  assert.equal(BUTTON_ACTIONS[1], "stop");
  assert.equal(BUTTON_ACTIONS[4], "prevPreset");
  assert.equal(BUTTON_ACTIONS[5], "nextPreset");
  assert.deepEqual([12, 13, 14, 15].map((i) => BUTTON_ACTIONS[i]), ["up", "down", "left", "right"]);
  assert.deepEqual(edgeActions(readButtons(pad([])), readButtons(pad([0, 15]))), ["playToggle", "right"]);
  assert.equal(readButtons(pad([], { axes: [-0.8, 0] }))[14], true);
});

test("the first poll is inert: held buttons on load, reconnect or pad change do nothing", () => {
  let memory: PadMemory | null = null;
  let r = pollPad(pad([0]), memory);
  assert.deepEqual(r.actions, [], "× held on load");
  memory = r.memory;
  r = pollPad(pad([0]), memory);
  assert.deepEqual(r.actions, [], "still held");
  memory = r.memory;
  r = pollPad(pad([]), memory);
  memory = r.memory;
  r = pollPad(pad([0]), memory);
  assert.deepEqual(r.actions, ["playToggle"]);
  memory = r.memory;
  r = pollPad(null, memory);
  assert.equal(r.memory, null);
  r = pollPad(pad([0, 5]), r.memory);
  assert.deepEqual(r.actions, [], "first poll after reconnect");
  r = pollPad(pad([0, 5, 4], { id: "Pad B", index: 1 }), r.memory);
  assert.deepEqual(r.actions, [], "another pad starts inert");
  r = pollPad(pad([0, 5, 4, 1], { id: "Pad B", index: 1 }), r.memory);
  assert.deepEqual(r.actions, ["stop"]);
});

const body = { tagName: "BODY" };
const text = { tagName: "INPUT", type: "text" };
const number = { tagName: "INPUT", type: "number" };
const range = { tagName: "INPUT", type: "range" };
const select = { tagName: "SELECT" };
const area = { tagName: "TEXTAREA" };
const button = { tagName: "BUTTON" };
const check = { tagName: "INPUT", type: "checkbox" };

test("keyboard shortcuts and their guards", () => {
  assert.equal(shortcutFor({ key: " " }, body), "playToggle");
  assert.equal(shortcutFor({ key: " ", code: "Space" }, button), null, "Space on a button activates the button");
  assert.equal(shortcutFor({ key: "Delete" }, body), "delete");
  assert.equal(shortcutFor({ key: "Backspace" }, body), "delete");
  assert.equal(shortcutFor({ key: "ArrowLeft" }, body), "prev");
  assert.equal(shortcutFor({ key: "ArrowRight" }, body), "next");
  assert.equal(shortcutFor({ key: "ArrowRight", shiftKey: true }, body), "moveRight");
  assert.equal(shortcutFor({ key: "z", ctrlKey: true }, body), "undo");
  assert.equal(shortcutFor({ key: "Z", metaKey: true, shiftKey: true }, body), "redo");
  assert.equal(shortcutFor({ key: "y", ctrlKey: true }, body), "redo");
  for (const el of [text, number, range, select, area]) {
    assert.equal(shortcutFor({ key: " " }, el), null, el.tagName);
    assert.equal(shortcutFor({ key: "Delete" }, el), null, el.tagName);
    assert.equal(shortcutFor({ key: "ArrowLeft" }, el), null, el.tagName);
    assert.equal(isFormControl(el), true);
  }
  assert.equal(shortcutFor({ key: "z", ctrlKey: true }, text), null, "text fields keep the browser undo");
  assert.equal(shortcutFor({ key: "z", ctrlKey: true }, area), null);
  assert.equal(shortcutFor({ key: "z", ctrlKey: true }, range), "undo", "undo allowed on sliders");
  assert.equal(shortcutFor({ key: "z", ctrlKey: true }, select), "undo");
  assert.equal(isFormControl(button), false);
  assert.equal(isFormControl(check), false);
  assert.equal(shortcutFor({ key: " ", altKey: true }, body), null);
});

test("undo/redo history merges slider drags into one step", () => {
  const a = { segments: [{ duration: 100, strong: { start: 0 }, weak: { start: 0 } }], name: "a" };
  let h = createHistory(a);
  h = commit(h, { ...a, name: "b" }, "name");
  h = commit(h, { ...a, name: "bc" }, "name");
  assert.equal(h.past.length, 1);
  h = commit(h, { ...a, name: "d" });
  assert.equal(h.past.length, 2);
  h = undo(h);
  assert.equal(h.present.name, "bc");
  h = undo(h);
  assert.equal(h.present.name, "a");
  h = redo(h);
  assert.equal(h.present.name, "bc");
  h = commit(h, { ...a, name: "e" });
  assert.equal(h.future.length, 0);
  assert.equal(undo(createHistory(a)).present.name, "a");
});
