import assert from "node:assert/strict";
import test from "node:test";
import { MAX_PATTERNS, STORE_KEY, emptyState, loadState, parseState, resetStore, saveState, serializeState } from "./storage.ts";
import { IMPORT_MAX_BYTES, exportAll, parseImport } from "./importer.ts";
import { HASH_MAX, decodePattern, encodePattern, hasShare } from "./share.ts";
import { PRESETS } from "./presets.ts";
import type { Segment } from "./model.ts";

class Mem {
  data = new Map<string, string>();
  calls: string[] = [];
  getItem(k: string) {
    this.calls.push("get:" + k);
    return this.data.has(k) ? this.data.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.calls.push("set:" + k);
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.calls.push("remove:" + k);
    this.data.delete(k);
  }
}

const seg = (duration: number, s = 0.5, w = 0.2): Segment => ({ duration, strong: { start: s }, weak: { start: w } });

test("saved patterns round-trip through the own key with schema and version", () => {
  const s = new Mem();
  const state = { loop: true, patterns: [{ id: "p1", name: "Herz", segments: [...PRESETS.heartbeat] }] };
  assert.equal(saveState(s, state), true);
  const raw = JSON.parse(s.data.get(STORE_KEY)!);
  assert.equal(raw.schema, "consolecheat-rumble");
  assert.equal(raw.version, 1);
  const back = loadState(s);
  assert.equal(back.status, "ok");
  assert.deepEqual(back.state, state);
  assert.deepEqual([...s.data.keys()], [STORE_KEY]);
});

test("corrupt, foreign or newer data falls back to empty without overwriting", () => {
  for (const bad of ["{oops", "[]", '{"schema":"x","version":1,"patterns":[]}', '{"schema":"consolecheat-rumble","version":2,"patterns":[]}', '{"schema":"consolecheat-rumble","version":1}']) {
    const s = new Mem();
    s.data.set(STORE_KEY, bad);
    const r = loadState(s);
    assert.equal(r.status, "corrupt", bad);
    assert.deepEqual(r.state, emptyState());
    assert.equal(s.data.get(STORE_KEY), bad);
  }
  assert.equal(loadState(new Mem()).status, "empty");
  assert.equal(loadState(null).status, "blocked");
  assert.equal(loadState({ getItem() { throw new Error("denied"); } }).status, "blocked");
  const many = { schema: "consolecheat-rumble", version: 1, patterns: Array.from({ length: 60 }, (_, i) => ({ id: "p" + i, name: "M" + i, segments: [seg(100)] })) };
  assert.equal(parseState(JSON.stringify(many))!.patterns.length, MAX_PATTERNS, "at most 50 patterns");
  const broken = { schema: "consolecheat-rumble", version: 1, patterns: [{ id: "a", name: "A", segments: [seg(100)] }, { id: "b", name: "B", segments: "nope" }] };
  assert.equal(parseState(JSON.stringify(broken))!.patterns.length, 1, "broken patterns are skipped");
  assert.equal(serializeState(emptyState()).includes('"version":1'), true);
});

test("reset removes only consolecheat-rumble-v1", () => {
  const s = new Mem();
  s.data.set(STORE_KEY, "{}");
  s.data.set("consolecheat-trophies-v1", "T");
  s.data.set("consolecheat-ex6-merkliste-v1", "M");
  s.data.set("consolecheat-lang", "de");
  s.data.set("consolecheat-theme", "dark");
  assert.equal(resetStore(s), true);
  assert.deepEqual([...s.data.keys()].sort(), ["consolecheat-ex6-merkliste-v1", "consolecheat-lang", "consolecheat-theme", "consolecheat-trophies-v1"]);
  assert.deepEqual(s.calls, ["remove:" + STORE_KEY]);
});

test("share links round-trip, including ramps, triggers and names", () => {
  for (const id of Object.keys(PRESETS) as (keyof typeof PRESETS)[]) {
    const hash = encodePattern(PRESETS[id], "Test " + id + " äöü");
    assert.ok(hasShare(hash));
    const back = decodePattern(hash);
    assert.ok(back.ok, id + " " + JSON.stringify(back));
    if (back.ok) {
      assert.equal(back.name, "Test " + id + " äöü");
      assert.equal(back.segments.length, PRESETS[id].length);
      back.segments.forEach((s, i) => {
        assert.equal(s.duration, PRESETS[id][i].duration);
        assert.deepEqual(s.strong, PRESETS[id][i].strong);
        assert.deepEqual(s.weak, PRESETS[id][i].weak);
      });
    }
  }
  const ramp: Segment[] = [{ duration: 1234, strong: { start: 0.1, end: 0.9 }, weak: { start: 1 }, leftTrigger: { start: 0.5, end: 0 } }];
  const back = decodePattern(encodePattern(ramp));
  assert.ok(back.ok && JSON.stringify(back.segments) === JSON.stringify(ramp));
  assert.ok(encodePattern(PRESETS.rain).length < 400, "compact: " + encodePattern(PRESETS.rain).length);
});

test("share links: invalid input and the size limit give clear errors", () => {
  const good = encodePattern([seg(100), seg(200, 1, 1)]);
  const err = (h: string) => {
    const r = decodePattern(h);
    return r.ok ? "ok" : r.error;
  };
  assert.equal(err("#r=2&d=" + good.split("d=")[1]), "version");
  assert.equal(err("#r=1"), "broken");
  assert.equal(err("#r=1&d=!!!"), "broken");
  assert.equal(err("#r=1&d=" + good.split("d=")[1] + "&d=AA"), "broken", "duplicate parameter");
  assert.equal(err("#r=1&d=" + good.split("d=")[1] + "&x=1"), "broken", "unknown parameter");
  assert.equal(err(good.slice(0, good.length - 2)), "broken", "truncated");
  assert.equal(err(good + "AA"), "broken", "trailing bytes");
  assert.equal(err("#r=1&d=" + "A".repeat(HASH_MAX)), "tooLarge");
  // duration 10 ms: count 1, varint 10, four lanes 0
  const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64url");
  assert.equal(err("#r=1&d=" + b64([1, 10, 0, 0, 0, 0])), "duration");
  assert.equal(err("#r=1&d=" + b64([1, 100, 120, 0, 0, 0])), "lane");
  assert.equal(err("#r=1&d=" + b64([0])), "broken");
  const long = Array.from({ length: 7 }, () => [0x88, 0x27, 50, 0, 0, 0]).flat(); // 7 × 5000 ms
  assert.equal(err("#r=1&d=" + b64([7, ...long])), "total");
  assert.equal(err("#r=1&d=" + b64([201])), "tooMany");
  assert.equal(err("#r=1&d=" + good.split("d=")[1] + "&n=%E0%A4%A"), "broken");
});

test("JSON import: formats, validation with pattern/segment, limits", () => {
  const ok = parseImport(exportAll([{ name: "A", segments: [seg(100)] }, { name: "B", segments: [...PRESETS.sos] }]));
  assert.ok(ok.ok && ok.patterns.length === 2 && ok.patterns[1].name === "B");
  const single = parseImport(JSON.stringify({ name: "Einzeln", segments: [seg(100)] }));
  assert.ok(single.ok && single.patterns[0].name === "Einzeln");
  const bare = parseImport(JSON.stringify([seg(100), seg(200)]));
  assert.ok(bare.ok && bare.patterns[0].segments.length === 2);
  const code = (r: ReturnType<typeof parseImport>) => (r.ok ? "ok" : r.issues.map((i) => [i.pattern ?? "", i.segment ?? "", i.code].join(":")).join(","));
  assert.equal(code(parseImport("{nope")), "::json");
  assert.equal(code(parseImport("")), "::empty");
  assert.equal(code(parseImport("{}", undefined, )), "::format");
  assert.equal(code(parseImport('{"schema":"consolecheat-rumble","version":9,"patterns":[]}')), "::format");
  assert.equal(code(parseImport('{"schema":"consolecheat-rumble","version":1,"patterns":[]}')), "::empty");
  assert.equal(code(parseImport(JSON.stringify({ segments: [seg(100), seg(5)] }))), ":1:duration");
  assert.equal(code(parseImport(JSON.stringify({ segments: [seg(100), seg(100, 3)] }))), ":1:lane");
  assert.equal(code(parseImport(JSON.stringify({ schema: "consolecheat-rumble", version: 1, patterns: [{ name: "A", segments: [seg(100)] }, { name: "B", segments: [seg(6000)] }] }))), "1:0:duration");
  assert.equal(code(parseImport(JSON.stringify({ segments: Array.from({ length: 8 }, () => seg(5000)) }))), "::total");
  assert.equal(code(parseImport("x", IMPORT_MAX_BYTES + 1)), "::size");
  const many = { schema: "consolecheat-rumble", version: 1, patterns: Array.from({ length: 51 }, (_, i) => ({ name: "M" + i, segments: [seg(100)] })) };
  assert.equal(code(parseImport(JSON.stringify(many))), "::tooMany");
});
