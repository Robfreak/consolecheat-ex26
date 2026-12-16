# Rumble-Studio · consolecheat-ex26

Vibrationsmuster für den Controller auf einer Zeitleiste bauen, mit starkem und schwachem Motor (und bei Xbox-Controllern mit Trigger-Motoren), Rampen und Presets, und über die Gamepad-API abspielen. Teil der consolecheat-Werkzeuge. Inoffiziell, nicht von Sony.

**Live:** https://robfreak.github.io/consolecheat-ex26/ (nachdem GitHub Pages eingeschaltet ist, siehe unten)

## Muster

- Ein Muster ist eine Folge von Segmenten. Jedes Segment hat:
  - `duration`: 20–5000 ms
  - `strong` und `weak`: Stärke 0–1, wahlweise als Rampe von `start` nach `end`
  - optional `leftTrigger` / `rightTrigger` (nur bei Controllern, die `trigger-rumble` melden, abgespielt)
- Grenzen: höchstens **200 Segmente**, Gesamtlänge höchstens **30 s**. Werte werden beim Bearbeiten geklemmt.
- Bearbeiten: hinzufügen, duplizieren, löschen, verschieben (Knöpfe, Umschalt+Pfeil oder Ziehen am Griff ⠿ in der Segmentliste), Zahlenfeld für die Dauer, Schieberegler für Stärken. In der Zeitleiste wählt ein Klick/Tipp ein Segment und setzt die Stärke auf die Höhe des Zeigers; bei Rampen gilt die linke Hälfte für den Anfang, die rechte für das Ende.
- Rückgängig/Wiederholen (bis 100 Schritte). Ein Zug mit Schieberegler, Zahlenfeld, Zeitleiste oder beim Tippen des Namens zählt als ein Schritt.

## Wiedergabe

- Rampen werden in Schritte von **50 ms** zerlegt (Wert in der Mitte des Schritts). Jeder `playEffect`-Aufruf dauert höchstens **5000 ms**; längere flache Stücke werden geteilt.
- Die Stücke werden nacheinander geplant: Das nächste Stück startet, wenn das vorige endet (Timer bis zum Ende des Stücks). So gibt es keine Warteschlange im Controller, und Stopp wirkt sofort.
- Ausgabe je nach Controller (`src/rumble/haptics.ts`):
  - `gamepad.vibrationActuator` mit `playEffect`, wenn `effects` (oder `type`) `dual-rumble` enthält oder keine Liste da ist: `playEffect('dual-rumble', { startDelay: 0, duration, strongMagnitude, weakMagnitude })`.
  - Meldet der Controller `trigger-rumble` (z. B. Xbox), wird `playEffect('trigger-rumble', { …, leftTrigger, rightTrigger })` benutzt und die Trigger-Spuren werden eingeblendet.
  - Sonst `hapticActuators[0].pulse(max(stark, schwach), Dauer)`, falls vorhanden.
  - Sonst nur die visuelle Vorschau mit einem klaren Hinweis. Ohne Controller oder ohne Vibrationsfunktion gibt es keine Fehler oder Warnungen in der Konsole.
- Stopp ruft `reset()` auf (ohne `reset`: `playEffect` mit Dauer 0). Die Wiedergabe stoppt außerdem bei `visibilitychange` (Tab versteckt), `blur` (Fenster verliert den Fokus), `gamepaddisconnected`, `pagehide` und beim Wechsel des gewählten Controllers.
- Schleife, Abspielkopf in der Zeitleiste und eine Vorschau, in der die Motoren je nach Stärke gefüllt sind und zittern. Bei `prefers-reduced-motion` zittert nichts und der Abspielkopf springt in Schritten von 250 ms.
- Mehrere Controller: Auswahlfeld. Gespielt wird auf dem gewählten Controller.
- **Motor-Test**: Starker Motor (links) und schwacher Motor (rechts) einzeln, dazu linker/rechter Trigger, wenn vorhanden. Je 1,5 s mit steigender Stärke (0,3 → 1), dann 0,5 s Pause.

## Presets

Herzschlag, Explosion, Motor, Regen (deterministisch erzeugt), Treffer, Countdown, SOS. Alle per Test gültig.

## Speichern, Export, Teilen

- Eigener Schlüssel `consolecheat-rumble-v1`: `{ schema: "consolecheat-rumble", version: 1, loop: bool, patterns: [{ id, name, segments }] }`, höchstens **50** Muster. Ein Speichern mit gleichem Namen überschreibt. Unlesbares oder eine andere Version fällt auf eine leere Liste zurück (mit Hinweis). Der Löschknopf unter Datenschutz entfernt nur diesen Schlüssel.
- JSON-Export (ein Muster oder alle), JSON-Import mit Prüfung, höchstens **1 MB** und 50 Muster. Angenommen werden der Export dieses Werkzeugs, ein einzelnes Muster `{ name?, segments }` oder eine reine Segmentliste. Fehler nennen Muster und Segment; bei einem Fehler wird nichts importiert.
- Teilen per Link: `#r=1&d=<base64url>&n=<Name>`. Das Format ist in `src/rumble/share.ts` beschrieben. Der Hash darf höchstens **4000 Zeichen** lang sein. Eigene Meldungen gibt es für beschädigt, zu lang, andere Version, ungültiges Segment, Dauer, Stärke, länger als 30 s und mehr als 200 Segmente. Der Teil hinter `#` geht nicht an den Server.

## Steuerung

- Tastatur: Leertaste spielt ab/stoppt, Pfeil links/rechts wählt, Umschalt+Pfeil verschiebt, Pos1/Ende springen zum ersten/letzten Segment, Entf/Rücktaste löscht, Strg+Z macht rückgängig, Strg+Y oder Strg+Umschalt+Z wiederholt.
- In Textfeldern, Textareas, Auswahllisten und Schiebereglern greifen keine Kürzel. Rückgängig/Wiederholen geht auch auf Schiebereglern und in Auswahllisten. Auf Knöpfen löst die Leertaste den Knopf aus.
- Controller: × spielt ab/stoppt, ○ stoppt, Steuerkreuz links/rechts wählt ein Segment, L1/R1 wechseln die Presets. Der erste Abruf eines Controllers (beim Laden, nach Reconnect oder bei einem anderen Controller) löst nichts aus (`pollPad` wie in consolecheat-ex15). Solange ein Formularfeld den Fokus hat, wirken keine Controller-Aktionen.

## Offline

Keine Anfragen an Dritte: Schriften kommen per `@fontsource` (nur woff2) vom selben Host. `scripts/check-dist.mjs` prüft den Build.

## Entwickeln

```
npm ci
npm test        # node --experimental-strip-types --test src/rumble/*.test.ts
npm run build   # tsc, vite build, check-dist
npm run preview # http://localhost:4260/consolecheat-ex26/
```

Code in `src/rumble/`. Base-Pfad `/consolecheat-ex26/`.

## GitHub Pages

Der Workflow `.github/workflows/pages.yml` testet, baut und veröffentlicht `dist/` auf den Branch `gh-pages`. Einmalig in den Repo-Einstellungen: **Settings → Pages → Deploy from a branch → `gh-pages` / `(root)`**.
