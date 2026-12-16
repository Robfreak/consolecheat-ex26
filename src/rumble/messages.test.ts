import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { copy, fill, formatMs, initialLang, isLang } from "./messages.ts";

function shape(value: unknown, path = ""): string[] {
  if (typeof value === "string") return [path + ":" + [...value.matchAll(/\{([A-Za-z0-9]+)\}/g)].map((m) => m[1]).sort().join(",")];
  if (value && typeof value === "object") return Object.keys(value).sort().flatMap((key) => shape((value as Record<string, unknown>)[key], path + "." + key));
  return [path + ":?"];
}

test("German and English have the same keys and placeholders", () => {
  assert.deepEqual(shape(copy.de), shape(copy.en));
  for (const lang of ["de", "en"] as const) for (const line of shape(copy[lang])) assert.ok(!line.endsWith(":?"), line);
});

test("German is the default language", () => {
  assert.equal(initialLang(null), "de");
  assert.equal(initialLang("fr"), "de");
  assert.equal(initialLang("en"), "en");
  assert.ok(isLang("de"));
  assert.equal(fill("{a} und {b}", { a: 1 }), "1 und {b}");
  assert.equal(formatMs(1234), "1.23 s");
  assert.equal(formatMs(65432), "1:05.43");
});

test("share errors, presets and storage note are complete", () => {
  for (const lang of ["de", "en"] as const) {
    assert.equal(Object.keys(copy[lang].shareErrors).length, 8);
    assert.equal(new Set(Object.values(copy[lang].shareErrors)).size, 8, "every share error has its own message");
    assert.equal(Object.keys(copy[lang].presets).length, 7);
    assert.match(copy[lang].storageNote, /consolecheat-rumble-v1/);
    assert.match(copy[lang].supportNone, /Vorschau|preview/);
  }
  assert.deepEqual(Object.values(copy.de.presets), ["Herzschlag", "Explosion", "Motor", "Regen", "Treffer", "Countdown", "SOS"]);
});

test("the studio wires a11y, stop triggers and the pad poll as specified", () => {
  const ui = readFileSync(new URL("./RumbleStudio.tsx", import.meta.url), "utf8");
  assert.ok((ui.match(/aria-live="polite"/g) ?? []).length >= 2, "play status and notices");
  assert.match(ui, /role="alert"/);
  assert.match(ui, /installStopTriggers\(player, window, document\)/);
  assert.match(ui, /pollPad\(firstPad\(padsNow\)/);
  assert.match(ui, /isFormControl\(document\.activeElement/);
  assert.match(ui, /shortcutFor\(event, event\.target/);
  assert.match(ui, /prefers-reduced-motion/);
  assert.match(ui, /data-testid="playhead"/);
  const player = readFileSync(new URL("./player.ts", import.meta.url), "utf8");
  for (const ev of ["visibilitychange", "blur", "gamepaddisconnected", "pagehide"]) assert.ok(player.includes('"' + ev + '"'), ev);
});
