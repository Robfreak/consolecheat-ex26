import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { firstPad, isFormControl, pollPad, shortcutFor, type PadAction, type PadLike, type PadMemory } from "./gamepad.ts";
import { detect, motorOutput, type Capabilities, type PadLike as HapticPad } from "./haptics.ts";
import { commit, createHistory, redo as redoHistory, undo as undoHistory, type History, type Snapshot } from "./history.ts";
import { exportAll, exportPattern, parseImport, type ImportIssue } from "./importer.ts";
import { fill, formatMs, type Copy, type Lang } from "./messages.ts";
import {
  DURATION_MAX,
  DURATION_MIN,
  DURATION_STEP,
  LANE_STEP,
  canAdd,
  clampDuration,
  clampMagnitude,
  moveSegment,
  newSegment,
  totalDuration,
  type Lane,
  type LaneName,
  type Segment,
} from "./model.ts";
import { Player, installStopTriggers, type PlayerState, type StopReason } from "./player.ts";
import { MOTOR_TESTS, PRESET_IDS, PRESETS, motorTestPattern, type MotorTest, type PresetId } from "./presets.ts";
import { decodePattern, encodePattern, hasShare } from "./share.ts";
import { MAX_PATTERNS, NAME_MAX, cleanName, loadState, newId, saveState, type LoadStatus, type SavedPattern, type StorageLike, type StoreState } from "./storage.ts";

type AnyPad = PadLike & HapticPad & { index?: number; id?: string };

const LABEL_W = 104;
const LANE_H = 72;
const RULER_H = 24;

function localStore(): StorageLike | null {
  try {
    localStorage.getItem("consolecheat-theme");
    return localStorage;
  } catch {
    return null;
  }
}

function readPads(): AnyPad[] {
  try {
    if (typeof navigator === "undefined" || typeof navigator.getGamepads !== "function") return [];
    return Array.from(navigator.getGamepads() ?? []).filter((p): p is Gamepad => !!p && p.connected !== false) as unknown as AnyPad[];
  } catch {
    return [];
  }
}

function padKey(p: AnyPad): string {
  return (p.index ?? 0) + ":" + (p.id ?? "");
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function laneText(l: Lane | undefined): string {
  if (!l) return "0";
  return l.end === undefined ? String(l.start) : l.start + "→" + l.end;
}

function cloneSegments(list: readonly Segment[]): Segment[] {
  return JSON.parse(JSON.stringify(list)) as Segment[];
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const mq = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

export function RumbleStudio({ text, lang, generation }: { text: Copy; lang: Lang; generation: number }) {
  const initial = useRef(loadState(localStore()));
  const [store, setStore] = useState<StoreState>(initial.current.state);
  const [loadStatus, setLoadStatus] = useState<LoadStatus>(initial.current.status);
  const [history, setHistory] = useState<History>(() => createHistory({ segments: cloneSegments(PRESETS.heartbeat), name: text.presets.heartbeat }));
  const segments = history.present.segments;
  const name = history.present.name;
  const [selected, setSelected] = useState(0);
  const [loop, setLoop] = useState(initial.current.state.loop);
  const [zoom, setZoom] = useState(160);
  const [showTriggers, setShowTriggers] = useState(false);
  const [pads, setPads] = useState<AnyPad[]>([]);
  const [padSel, setPadSel] = useState<string | null>(null);
  const [hasApi] = useState(() => typeof navigator !== "undefined" && typeof navigator.getGamepads === "function");
  const [play, setPlay] = useState<PlayerState>({ playing: false, position: 0, total: 0, loop: false, segment: -1, intensity: { strong: 0, weak: 0, leftTrigger: 0, rightTrigger: 0 } });
  const [status, setStatus] = useState<{ key: string; text: string }>({ key: "idle", text: "" });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [importIssues, setImportIssues] = useState<string[]>([]);
  const [paste, setPaste] = useState("");
  const [shareUrl, setShareUrl] = useState("");
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const reduced = useReducedMotion();

  const padsRef = useRef<AnyPad[]>([]);
  const padSelRef = useRef<string | null>(null);
  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const loopRef = useRef(loop);
  loopRef.current = loop;
  const playerRef = useRef<Player | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const pxPerMs = zoom / 1000;
  const total = totalDuration(segments);
  const lanes: LaneName[] = showTriggers ? ["strong", "weak", "leftTrigger", "rightTrigger"] : ["strong", "weak"];

  // ---- store ----
  function commitStore(next: StoreState): boolean {
    setStore(next);
    const ok = saveState(localStore(), next);
    if (!ok) setNotice(localStore() ? text.saveFailed : text.storeBlocked);
    return ok;
  }

  useEffect(() => {
    const loaded = loadState(localStore());
    setStore(loaded.state);
    setLoadStatus(loaded.status);
    setLoop(loaded.state.loop);
  }, [generation]);

  // ---- share link on load / hash change ----
  const readHash = useCallback(() => {
    if (!hasShare(location.hash)) return;
    const res = decodePattern(location.hash);
    if (res.ok) {
      setHistory((h) => commit(h, { segments: res.segments, name: res.name || text.defaultName }));
      setSelected(0);
      setError("");
      setNotice(text.shareLoaded);
    } else {
      setError(text.shareErrors[res.error]);
    }
  }, [text]);

  useEffect(() => {
    readHash();
    const on = () => readHash();
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, [readHash]);

  // ---- pads ----
  const currentPad = useMemo(() => {
    if (!pads.length) return null;
    return pads.find((p) => padKey(p) === padSel) ?? pads[0];
  }, [pads, padSel]);
  const caps: Capabilities = currentPad ? detect(currentPad) : { support: "none", trigger: false };
  const currentKey = currentPad ? padKey(currentPad) : null;

  useEffect(() => {
    if (caps.trigger) setShowTriggers(true);
  }, [caps.trigger]);

  const refreshPads = useCallback(() => {
    const next = readPads();
    const sig = next.map(padKey).join("|");
    if (sig !== padsRef.current.map(padKey).join("|")) {
      padsRef.current = next;
      setPads(next);
    }
  }, []);

  const selectedPad = useCallback((): AnyPad | null => {
    const list = padsRef.current;
    if (!list.length) return null;
    return list.find((p) => padKey(p) === padSelRef.current) ?? list[0];
  }, []);

  // Stop when the selected pad changes.
  useEffect(() => {
    const prev = padSelRef.current;
    padSelRef.current = currentKey;
    if (prev !== null && prev !== currentKey && playerRef.current?.isPlaying()) {
      playerRef.current.stop("padchange");
    }
  }, [currentKey]);

  // ---- player ----
  const stopText = useCallback(
    (reason: StopReason) => {
      const map: Partial<Record<StopReason, string>> = {
        end: text.statusEnded,
        stop: text.statusStopped,
        hidden: text.statusHidden,
        blur: text.statusBlur,
        disconnect: text.statusDisconnect,
        pagehide: text.statusPagehide,
        padchange: text.statusPadchange,
      };
      return map[reason] ?? "";
    },
    [text],
  );
  const stopTextRef = useRef(stopText);
  stopTextRef.current = stopText;

  useEffect(() => {
    const player = new Player({
      getOutput: () => motorOutput(selectedPad()),
      onChange: (s) => setPlay(s),
      onStop: (reason) => {
        const t = stopTextRef.current(reason);
        if (t) setStatus({ key: reason, text: t });
      },
    });
    playerRef.current = player;
    const off = installStopTriggers(player, window, document);
    const onDisconnect = () => refreshPads();
    window.addEventListener("gamepaddisconnected", onDisconnect);
    window.addEventListener("gamepadconnected", onDisconnect);
    return () => {
      off();
      player.stop("pagehide");
      window.removeEventListener("gamepaddisconnected", onDisconnect);
      window.removeEventListener("gamepadconnected", onDisconnect);
      playerRef.current = null;
    };
  }, [refreshPads, selectedPad]);

  // Playhead animation while playing (reduced motion: stepped updates every 250 ms).
  useEffect(() => {
    if (!play.playing) return;
    let frame = 0;
    let last = 0;
    const tick = (t: number) => {
      const p = playerRef.current;
      if (p && p.isPlaying()) {
        if (!reduced || t - last > 250) {
          last = t;
          setPlay(p.state());
        }
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [play.playing, reduced]);

  const outputNow = motorOutput(currentPad);
  const visualOnly = !outputNow;

  const startPlay = useCallback(
    (list: readonly Segment[], useLoop: boolean, label?: string) => {
      const p = playerRef.current;
      if (!p) return;
      if (!list.length) return;
      p.start(list, useLoop);
      setStatus({ key: "playing", text: label ?? "" });
    },
    [],
  );

  const togglePlay = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    if (p.isPlaying()) p.stop("stop");
    else startPlay(segmentsRef.current, loopRef.current);
  }, [startPlay]);

  const stopPlay = useCallback(() => {
    const p = playerRef.current;
    if (p?.isPlaying()) p.stop("stop");
  }, []);

  // ---- editing ----
  function edit(next: Segment[], key: string | null = null, keepSelection?: number) {
    setHistory((h) => commit(h, { segments: next, name: h.present.name }, key));
    if (keepSelection !== undefined) setSelected(keepSelection);
  }

  function setName(value: string) {
    setHistory((h) => commit(h, { segments: h.present.segments, name: value.slice(0, NAME_MAX) }, "name"));
  }

  const sel = selected >= 0 && selected < segments.length ? selected : -1;

  function addSegment() {
    const tpl = sel >= 0 ? { ...cloneSegments([segments[sel]])[0], duration: Math.min(segments[sel].duration, 500) } : newSegment();
    const check = canAdd(segments, tpl.duration);
    if (check !== "ok") return setError(check === "tooMany" ? text.limitTooMany : text.limitTooLong);
    const at = sel >= 0 ? sel + 1 : segments.length;
    const next = [...segments.slice(0, at), tpl, ...segments.slice(at)];
    edit(next, null, at);
    setError("");
    setNotice(text.added);
  }

  function duplicate() {
    if (sel < 0) return setError(text.limitNone);
    const copySeg = cloneSegments([segments[sel]])[0];
    const check = canAdd(segments, copySeg.duration);
    if (check !== "ok") return setError(check === "tooMany" ? text.limitTooMany : text.limitTooLong);
    edit([...segments.slice(0, sel + 1), copySeg, ...segments.slice(sel + 1)], null, sel + 1);
    setError("");
    setNotice(text.duplicated);
  }

  function removeSelected() {
    if (sel < 0) return setError(text.limitNone);
    const next = segments.filter((_, i) => i !== sel);
    edit(next, null, Math.min(sel, next.length - 1));
    setError("");
    setNotice(text.removed);
  }

  function move(delta: number) {
    if (sel < 0) return setError(text.limitNone);
    const to = sel + delta;
    if (to < 0 || to >= segments.length) return;
    edit(moveSegment(segments, sel, to), null, to);
    setNotice(fill(text.moved, { n: to + 1 }));
  }

  function undo() {
    setHistory((h) => undoHistory(h));
    setNotice(text.undone);
  }

  function redo() {
    setHistory((h) => redoHistory(h));
    setNotice(text.redone);
  }

  function updateSegment(i: number, fn: (s: Segment) => Segment, key: string) {
    if (i < 0 || i >= segments.length) return;
    const next = segments.map((s, j) => (j === i ? fn(cloneSegments([s])[0]) : s));
    const t = totalDuration(next);
    if (t > 30000) return setError(text.limitTooLong);
    edit(next, key);
    setError("");
  }

  function setDuration(i: number, value: number, key: string) {
    updateSegment(i, (s) => ({ ...s, duration: clampDuration(value) }), key);
  }

  function setLane(i: number, lane: LaneName, part: "start" | "end", value: number, key: string) {
    updateSegment(
      i,
      (s) => {
        const cur: Lane = s[lane] ?? { start: 0 };
        const l: Lane = { ...cur, [part]: clampMagnitude(value) };
        if (lane === "strong" || lane === "weak") return { ...s, [lane]: l };
        const next = { ...s, [lane]: l };
        if (l.start === 0 && (l.end ?? 0) === 0) delete next[lane];
        return next;
      },
      key,
    );
  }

  function toggleRamp(i: number, lane: LaneName, on: boolean) {
    updateSegment(
      i,
      (s) => {
        const cur: Lane = s[lane] ?? { start: 0 };
        const l: Lane = on ? { start: cur.start, end: cur.end ?? cur.start } : { start: cur.start };
        if (lane === "strong" || lane === "weak") return { ...s, [lane]: l };
        const next = { ...s, [lane]: l };
        if (!on && l.start === 0) delete next[lane];
        return next;
      },
      "ramp",
    );
  }

  function loadPreset(id: PresetId) {
    stopPlay();
    setHistory((h) => commit(h, { segments: cloneSegments(PRESETS[id]), name: text.presets[id] }));
    setSelected(0);
    setError("");
    setNotice(fill(text.presetLoaded, { name: text.presets[id] }));
  }

  function cyclePreset(delta: number) {
    const idx = PRESET_IDS.findIndex((p) => text.presets[p] === name);
    const next = PRESET_IDS[(Math.max(0, idx) + delta + PRESET_IDS.length) % PRESET_IDS.length];
    loadPreset(idx < 0 && delta < 0 ? PRESET_IDS[PRESET_IDS.length - 1] : next);
  }

  function runMotorTest(motor: MotorTest) {
    if ((motor === "left" || motor === "right") && !caps.trigger) {
      setError(text.motorTestNoTrigger);
      return;
    }
    setError("");
    startPlay(motorTestPattern(motor), false, fill(text.motorTestStarted, { name: text.motorTests[motor] }));
    setNotice(fill(text.motorTestStarted, { name: text.motorTests[motor] }));
  }

  // ---- pad polling (inputs) + pad list refresh ----
  const padActionRef = useRef<(a: PadAction) => void>(() => {});
  padActionRef.current = (a) => {
    if (a === "playToggle") togglePlay();
    else if (a === "stop") stopPlay();
    else if (a === "left" || a === "up") setSelected((s) => Math.max(0, Math.min(segmentsRef.current.length - 1, s - 1)));
    else if (a === "right" || a === "down") setSelected((s) => Math.max(0, Math.min(segmentsRef.current.length - 1, s + 1)));
    else if (a === "prevPreset") cyclePreset(-1);
    else if (a === "nextPreset") cyclePreset(1);
  };

  useEffect(() => {
    let memory: PadMemory | null = null;
    let frame = 0;
    let count = 0;
    const tick = () => {
      if (count++ % 15 === 0) refreshPads();
      const padsNow = readPads();
      const polled = pollPad(firstPad(padsNow) as PadLike | null, memory);
      memory = polled.memory;
      if (!isFormControl(document.activeElement as HTMLElement | null)) for (const a of polled.actions) padActionRef.current(a);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [refreshPads]);

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const action = shortcutFor(event, event.target as HTMLElement | null);
      if (!action) return;
      event.preventDefault();
      if (action === "playToggle") togglePlay();
      else if (action === "delete") removeSelected();
      else if (action === "undo") undo();
      else if (action === "redo") redo();
      else if (action === "prev") setSelected((s) => Math.max(0, s - 1));
      else if (action === "next") setSelected((s) => Math.min(segmentsRef.current.length - 1, s + 1));
      else if (action === "first") setSelected(0);
      else if (action === "last") setSelected(Math.max(0, segmentsRef.current.length - 1));
      else if (action === "moveLeft") move(-1);
      else if (action === "moveRight") move(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ---- timeline pointer editing ----
  const drag = useRef<{ i: number; lane: LaneName; part: "start" | "end"; rect: DOMRect } | null>(null);

  function valueFromPointer(e: ReactPointerEvent, rect: DOMRect): number {
    const y = (e.clientY - rect.top) / rect.height;
    return clampMagnitude(Math.round((1 - y) * 20) / 20);
  }

  function onLanePointerDown(e: ReactPointerEvent<HTMLDivElement>, i: number, lane: LaneName) {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const rect = e.currentTarget.getBoundingClientRect();
    setSelected(i);
    const seg = segments[i];
    const l = seg[lane];
    let part: "start" | "end" = "start";
    if (l?.end !== undefined) {
      const x = e.clientX - rect.left;
      part = x > rect.width / 2 ? "end" : "start";
    }
    drag.current = { i, lane, part, rect };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Capture is optional.
    }
    setLane(i, lane, part, valueFromPointer(e, rect), "drag-" + i + "-" + lane + "-" + part);
  }

  function onLanePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    setLane(d.i, d.lane, d.part, valueFromPointer(e, d.rect), "drag-" + d.i + "-" + d.lane + "-" + d.part);
  }

  function onLanePointerUp() {
    drag.current = null;
  }

  // ---- list drag reorder ----
  const listDrag = useRef<{ from: number } | null>(null);

  function listIndexAt(y: number): number | null {
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-seg-item]") ?? []);
    for (let i = 0; i < items.length; i++) {
      const r = items[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) return i;
    }
    return items.length ? items.length - 1 : null;
  }

  // ---- saving / export / import / share ----
  function savePattern() {
    if (!segments.length) return setError(text.segmentsEmpty);
    const clean = cleanName(name) || text.defaultName;
    const existing = store.patterns.find((p) => p.name === clean);
    if (!existing && store.patterns.length >= MAX_PATTERNS) return setError(text.savedFull);
    const entry: SavedPattern = { id: existing?.id ?? newId(), name: clean, segments: cloneSegments(segments) };
    const patterns = existing ? store.patterns.map((p) => (p.id === existing.id ? entry : p)) : [...store.patterns, entry];
    if (commitStore({ ...store, patterns })) setNotice(fill(existing ? text.savedUpdated : text.saved, { name: clean }));
    setError("");
  }

  function loadPattern(p: SavedPattern) {
    stopPlay();
    setHistory((h) => commit(h, { segments: cloneSegments(p.segments), name: p.name }));
    setSelected(0);
    setNotice(fill(text.loaded, { name: p.name }));
  }

  function deletePattern(p: SavedPattern) {
    if (commitStore({ ...store, patterns: store.patterns.filter((x) => x.id !== p.id) })) setNotice(fill(text.deletedSaved, { name: p.name }));
  }

  function issueText(issue: ImportIssue): string {
    let where = "";
    if (issue.pattern !== null) where += fill(text.importWherePattern, { p: issue.pattern + 1 });
    if (issue.segment !== null) where += fill(text.importWhereSegment, { s: issue.segment + 1 });
    return fill(text.importIssue, { where, msg: text.importErrors[issue.code] });
  }

  function runImport(content: string, bytes?: number) {
    const res = parseImport(content, bytes);
    if (!res.ok) {
      setImportIssues(res.issues.map(issueText));
      setNotice(text.importNothing);
      return;
    }
    setImportIssues([]);
    setPaste("");
    if (res.patterns.length === 1) {
      stopPlay();
      setHistory((h) => commit(h, { segments: res.patterns[0].segments, name: res.patterns[0].name }));
      setSelected(0);
    }
    let patterns = [...store.patterns];
    for (const p of res.patterns) {
      const existing = patterns.find((x) => x.name === p.name);
      if (existing) patterns = patterns.map((x) => (x.id === existing.id ? { ...x, segments: p.segments } : x));
      else if (patterns.length < MAX_PATTERNS) patterns = [...patterns, { id: newId(), name: p.name, segments: p.segments }];
    }
    commitStore({ ...store, patterns });
    setNotice(res.patterns.length === 1 ? fill(text.importLoaded, { name: res.patterns[0].name }) : fill(text.importDone, { n: res.patterns.length }));
  }

  async function onImportFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      setImportIssues([text.importErrors.size]);
      setNotice(text.importNothing);
      return;
    }
    runImport(await file.text(), file.size);
  }

  async function share() {
    if (!segments.length) return setError(text.segmentsEmpty);
    const url = location.origin + location.pathname + encodePattern(segments, name);
    setShareUrl(url);
    try {
      await navigator.clipboard.writeText(url);
      setNotice(text.shareCopied);
    } catch {
      setNotice(text.shareManual);
    }
  }

  function toggleLoop(on: boolean) {
    setLoop(on);
    commitStore({ ...store, loop: on });
  }

  // ---- rendering helpers ----
  const offsets: number[] = [];
  segments.reduce((acc, s) => {
    offsets.push(acc);
    return acc + s.duration;
  }, 0);
  const timelineW = Math.max(320, total * pxPerMs + 40);
  const fmt = (ms: number) => formatMs(ms).replace(".", lang === "de" ? "," : ".");

  function laneShape(i: number, lane: LaneName): ReactNode {
    const seg = segments[i];
    const l = seg[lane];
    const start = l?.start ?? 0;
    const end = l?.end ?? start;
    const y = (v: number) => 100 - v * 100;
    return (
      <>
        <svg className="seg-fill" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={"0,100 0," + y(start) + " 100," + y(end) + " 100,100"} fill="currentColor" opacity={0.55} />
          <line x1={0} y1={y(start)} x2={100} y2={y(end)} stroke="currentColor" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="seg-handle" style={{ left: 0, top: y(start) + "%" }} />
        {l?.end !== undefined ? <span className="seg-handle" style={{ left: "100%", top: y(end) + "%" }} /> : null}
      </>
    );
  }

  const supportText = !hasApi
    ? text.supportNoApi
    : !currentPad
      ? text.padNone
      : caps.support === "dual"
        ? caps.trigger
          ? text.supportTrigger
          : text.supportDual
        : caps.support === "pulse"
          ? text.supportPulse
          : text.supportNone;
  const supportOk = caps.support !== "none";

  const statusLine = play.playing
    ? fill(text.statusPlaying, { t: fmt(play.position), total: fmt(play.total) }) + (visualOnly ? " · " + text.statusVisualOnly : "")
    : status.text || text.statusIdle;

  const cur = sel >= 0 ? segments[sel] : null;

  const motorBox = (lane: LaneName, value: number) => {
    const shake = play.playing && value > 0 && !reduced;
    return (
      <div key={lane} className={"motor lane-" + lane + (shake ? " shake" : "")} style={{ ["--shake" as string]: 1 + value * 3 + "px" }} data-testid={"motor-" + lane} data-value={value.toFixed(2)}>
        <span className="motor-fill" style={{ height: value * 100 + "%" }} />
        <span className="motor-label">{Math.round(value * 100)} %</span>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-8">
      {loadStatus === "corrupt" ? (
        <p className="notice-bad" role="alert">
          {text.storeCorrupt}
        </p>
      ) : null}
      {loadStatus === "blocked" ? (
        <p className="notice-bad" role="alert">
          {text.storeBlocked}
        </p>
      ) : null}

      <section aria-labelledby="pad-heading" className="panel rounded-xl px-4 py-4" data-testid="pad-panel">
        <h2 id="pad-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.padHeading}
        </h2>
        {pads.length > 1 ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label htmlFor="pad-select" className="text-sm">
              {text.padSelect}
            </label>
            <select id="pad-select" className="field w-auto" value={currentKey ?? ""} onChange={(e) => setPadSel(e.target.value)} data-testid="pad-select">
              {pads.map((p) => (
                <option key={padKey(p)} value={padKey(p)}>
                  {fill(text.padLabel, { n: (p.index ?? 0) + 1, id: p.id ?? "" })}
                </option>
              ))}
            </select>
          </div>
        ) : currentPad ? (
          <p className="mt-1 text-sm text-muted">{fill(text.padLabel, { n: (currentPad.index ?? 0) + 1, id: currentPad.id ?? "" })}</p>
        ) : null}
        <p className={"mt-2 text-sm " + (supportOk ? "notice-ok" : "notice-warn")} data-testid="support" data-support={hasApi ? caps.support : "noapi"} data-trigger={caps.trigger ? "true" : "false"}>
          {supportText}
        </p>
        {!supportOk ? <p className="mt-1 text-xs text-subtle">{text.supportHint}</p> : null}
      </section>

      <section aria-labelledby="transport-heading" className="flex flex-col gap-3">
        <h2 id="transport-heading" className="sr-only">
          {text.playStatus}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary" onClick={togglePlay} disabled={!segments.length && !play.playing} data-testid="play">
            {play.playing ? "■ " + text.stop : "▶ " + text.play}
          </button>
          <button type="button" className="btn btn-ghost" onClick={stopPlay} disabled={!play.playing} data-testid="stop">
            {text.stop}
          </button>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={loop} onChange={(e) => toggleLoop(e.target.checked)} data-testid="loop" />
            {text.loop}
          </label>
          <span className="text-sm text-muted" data-testid="total">
            {fill(text.total, { total: fmt(total), n: segments.length })}
          </span>
        </div>
        <p aria-live="polite" className="min-h-6 text-sm text-fg" data-testid="play-status" data-playing={play.playing ? "true" : "false"}>
          {statusLine}
        </p>
        <p aria-live="polite" className="min-h-6 text-sm text-muted" data-testid="notice">
          {notice}
        </p>
        {error ? (
          <p role="alert" className="notice-bad text-sm" data-testid="error">
            {error}
          </p>
        ) : null}
      </section>

      <section aria-labelledby="timeline-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="timeline-heading" className="font-display text-xl font-semibold tracking-tight">
            {text.timelineHeading}
          </h2>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={showTriggers} onChange={(e) => setShowTriggers(e.target.checked)} data-testid="trigger-toggle" />
              {text.triggerToggle}
            </label>
            <label className="flex items-center gap-2 text-sm">
              {text.zoom}
              <input type="range" min={40} max={400} step={10} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="range w-32" />
            </label>
          </div>
        </div>
        <div className="timeline-scroll" data-testid="timeline-scroll">
          <div
            className="timeline"
            role="group"
            aria-label={fill(text.timelineLabel, { n: segments.length, total: fmt(total), sel: sel >= 0 ? sel + 1 : 0 })}
            style={{ gridTemplateColumns: LABEL_W + "px " + timelineW + "px" }}
            data-testid="timeline"
          >
            <div className="lane-label" style={{ height: RULER_H }} />
            <div className="lane-ruler">
              {Array.from({ length: Math.ceil(total / 1000) + 1 }, (_, s) => (
                <span key={s} className="absolute top-1" style={{ left: s * 1000 * pxPerMs + 2 }}>
                  {s} s
                </span>
              ))}
            </div>
            {lanes.map((lane) => (
              <div key={lane} className="contents">
                <div className="lane-label" style={{ height: LANE_H }}>
                  {text.lanes[lane]}
                </div>
                <div className={"lane lane-" + lane} style={{ height: LANE_H }} data-lane={lane}>
                  {segments.map((seg, i) => (
                    <div
                      key={i}
                      role="button"
                      tabIndex={0}
                      className={"seg-block" + (play.playing && play.segment === i ? " is-playing" : "")}
                      style={{ left: offsets[i] * pxPerMs, width: Math.max(2, seg.duration * pxPerMs) }}
                      aria-pressed={sel === i}
                      aria-label={fill(text.selectSegment, { n: i + 1 }) + " · " + text.lanes[lane] + " " + laneText(seg[lane])}
                      data-testid={"block-" + lane + "-" + i}
                      onPointerDown={(e) => onLanePointerDown(e, i, lane)}
                      onPointerMove={onLanePointerMove}
                      onPointerUp={onLanePointerUp}
                      onPointerCancel={onLanePointerUp}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setSelected(i);
                      }}
                      onFocus={() => setSelected(i)}
                    >
                      {laneShape(i, lane)}
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {play.playing ? <div className="playhead" style={{ left: LABEL_W + play.position * pxPerMs }} data-testid="playhead" /> : null}
          </div>
        </div>
      </section>

      <section aria-labelledby="preview-heading" className="panel rounded-xl px-4 py-4">
        <h2 id="preview-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.previewHeading}
        </h2>
        <div className="preview mt-3" aria-label={text.previewLabel}>
          {(["strong", "weak", ...(showTriggers ? (["leftTrigger", "rightTrigger"] as LaneName[]) : [])] as LaneName[]).map((lane) => (
            <div key={lane} className="flex flex-col items-center gap-1">
              {motorBox(lane, play.playing ? play.intensity[lane] : 0)}
              <span className="text-xs text-subtle">{text.lanes[lane]}</span>
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="segments-heading" className="flex flex-col gap-3">
        <h2 id="segments-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.segmentsHeading}
        </h2>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" onClick={addSegment} data-testid="add">
            + {text.add}
          </button>
          <button type="button" className="btn btn-ghost" onClick={duplicate} disabled={sel < 0} data-testid="duplicate">
            {text.duplicate}
          </button>
          <button type="button" className="btn btn-ghost" onClick={removeSelected} disabled={sel < 0} data-testid="remove">
            {text.remove}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => move(-1)} disabled={sel <= 0} data-testid="move-left">
            ← {text.moveLeft}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => move(1)} disabled={sel < 0 || sel >= segments.length - 1} data-testid="move-right">
            {text.moveRight} →
          </button>
          <button type="button" className="btn btn-ghost" onClick={undo} disabled={!history.past.length} data-testid="undo">
            {text.undo}
          </button>
          <button type="button" className="btn btn-ghost" onClick={redo} disabled={!history.future.length} data-testid="redo">
            {text.redo}
          </button>
        </div>
        {segments.length ? (
          <ol className="seg-list" ref={listRef} data-testid="segment-list">
            {segments.map((seg, i) => (
              <li
                key={i}
                className={"seg-item" + (dropTarget === i ? " drop-target" : "")}
                aria-current={sel === i ? "true" : undefined}
                data-seg-item={i}
                data-testid={"seg-" + i}
              >
                <span
                  className="drag-handle btn btn-ghost px-2"
                  aria-hidden="true"
                  onPointerDown={(e) => {
                    listDrag.current = { from: i };
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // optional
                    }
                  }}
                  onPointerMove={(e) => {
                    if (listDrag.current) setDropTarget(listIndexAt(e.clientY));
                  }}
                  onPointerUp={(e) => {
                    const d = listDrag.current;
                    listDrag.current = null;
                    const to = listIndexAt(e.clientY);
                    setDropTarget(null);
                    if (d && to !== null && to !== d.from) {
                      edit(moveSegment(segments, d.from, to), null, to);
                      setNotice(fill(text.moved, { n: to + 1 }));
                    }
                  }}
                >
                  ⠿
                </span>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col items-start text-left"
                  onClick={() => setSelected(i)}
                  aria-pressed={sel === i}
                  aria-label={fill(text.selectSegment, { n: i + 1 })}
                  data-testid={"select-" + i}
                >
                  <span className="text-sm font-medium">{fill(text.segmentN, { n: i + 1 })}</span>
                  <span className="text-xs text-muted">
                    {fill(text.segmentSummary, { d: seg.duration, s: laneText(seg.strong), w: laneText(seg.weak) })}
                    {[seg.strong, seg.weak, seg.leftTrigger, seg.rightTrigger].some((l) => l?.end !== undefined) ? text.rampSuffix : ""}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-muted">{text.segmentsEmpty}</p>
        )}
      </section>

      {cur ? (
        <section aria-labelledby="edit-heading" className="panel rounded-xl px-4 py-4" data-testid="editor">
          <h2 id="edit-heading" className="font-display text-xl font-semibold tracking-tight">
            {fill(text.editHeading, { n: sel + 1 })}
          </h2>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              {text.duration}
              <input
                type="number"
                className="field"
                min={DURATION_MIN}
                max={DURATION_MAX}
                step={DURATION_STEP}
                value={cur.duration}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (e.target.value !== "" && Number.isFinite(v)) setDuration(sel, v, "dur-" + sel);
                }}
                onBlur={(e) => setDuration(sel, Number(e.target.value), "dur-" + sel)}
                data-testid="duration"
              />
            </label>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            {lanes.map((lane) => {
              const l = cur[lane];
              const ramped = l?.end !== undefined;
              return (
                <fieldset key={lane} className={"flex flex-col gap-2 rounded-lg border border-line px-3 py-2 lane-" + lane}>
                  <legend className="px-1 text-sm font-semibold">{text.lanes[lane]}</legend>
                  <label className="flex items-center gap-2 text-sm text-fg">
                    <input type="checkbox" checked={ramped} onChange={(e) => toggleRamp(sel, lane, e.target.checked)} data-testid={"ramp-" + lane} />
                    {text.ramp}
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-fg">
                    {ramped ? text.startValueRamp : text.startValue}: {(l?.start ?? 0).toFixed(2)}
                    <input
                      type="range"
                      className="range"
                      min={0}
                      max={1}
                      step={LANE_STEP}
                      value={l?.start ?? 0}
                      onChange={(e) => setLane(sel, lane, "start", Number(e.target.value), "lane-" + sel + "-" + lane + "-start")}
                      data-testid={"lane-" + lane + "-start"}
                    />
                  </label>
                  {ramped ? (
                    <label className="flex flex-col gap-1 text-sm text-fg">
                      {text.endValue}: {(l?.end ?? 0).toFixed(2)}
                      <input
                        type="range"
                        className="range"
                        min={0}
                        max={1}
                        step={LANE_STEP}
                        value={l?.end ?? 0}
                        onChange={(e) => setLane(sel, lane, "end", Number(e.target.value), "lane-" + sel + "-" + lane + "-end")}
                        data-testid={"lane-" + lane + "-end"}
                      />
                    </label>
                  ) : null}
                </fieldset>
              );
            })}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="preset-heading" className="flex flex-col gap-3">
        <h2 id="preset-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.presetHeading}
        </h2>
        <div className="flex flex-wrap gap-2" data-testid="presets">
          {PRESET_IDS.map((id) => (
            <button key={id} type="button" className="chip" aria-pressed={name === text.presets[id]} onClick={() => loadPreset(id)} data-testid={"preset-" + id}>
              {text.presets[id]}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="motor-heading" className="panel rounded-xl px-4 py-4">
        <h2 id="motor-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.motorTestHeading}
        </h2>
        <p className="mt-2 text-sm text-muted">{text.motorTestText}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {MOTOR_TESTS.map((m) => (
            <button
              key={m}
              type="button"
              className="btn btn-ghost"
              onClick={() => runMotorTest(m)}
              disabled={(m === "left" || m === "right") && !caps.trigger}
              data-testid={"motor-test-" + m}
            >
              {text.motorTests[m]}
            </button>
          ))}
        </div>
      </section>

      <section aria-labelledby="save-heading" className="panel rounded-xl px-4 py-4">
        <h2 id="save-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.saveHeading}
        </h2>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-sm">
            {text.nameLabel}
            <input type="text" className="field" value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} data-testid="name" />
          </label>
          <button type="button" className="btn btn-primary" onClick={savePattern} data-testid="save">
            {text.save}
          </button>
        </div>
        <h3 className="mt-4 text-sm font-semibold uppercase tracking-wide text-subtle">{text.savedList}</h3>
        {store.patterns.length ? (
          <ul className="mt-2 flex flex-col gap-2" data-testid="saved-list">
            {store.patterns.map((p) => (
              <li key={p.id} className="seg-item">
                <span className="min-w-0 flex-1 truncate text-sm">
                  {p.name} · {formatMs(totalDuration(p.segments))} · {p.segments.length}
                </span>
                <button type="button" className="btn btn-ghost" onClick={() => loadPattern(p)}>
                  {text.load}
                </button>
                <button type="button" className="btn btn-bad" onClick={() => deletePattern(p)} aria-label={fill(text.deleteSaved, { name: p.name })}>
                  {text.remove}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">{text.savedEmpty}</p>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => download("rumble-muster.json", exportPattern(name, segments))} disabled={!segments.length}>
            {text.exportOne}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => download("rumble-muster-alle.json", exportAll(store.patterns))} disabled={!store.patterns.length}>
            {text.exportAll}
          </button>
          <label className="btn btn-ghost cursor-pointer">
            {text.importFile}
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              data-testid="import-file"
              onChange={(e) => {
                void onImportFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
        </div>
        <p className="mt-3 break-words text-xs text-subtle">{text.importLimits}</p>
        <label htmlFor="import-paste" className="mt-2 block text-sm font-medium">
          {text.importPaste}
        </label>
        <textarea id="import-paste" className="field mt-1 h-24 w-full font-mono text-sm" value={paste} onChange={(e) => setPaste(e.target.value)} data-testid="import-paste" />
        <button type="button" className="btn btn-ghost mt-2" disabled={!paste.trim()} onClick={() => runImport(paste)} data-testid="import-run">
          {text.importButton}
        </button>
        {importIssues.length ? (
          <ul className="notice-bad mt-2 flex flex-col gap-1 text-sm" role="alert" data-testid="import-issues">
            {importIssues.map((m, i) => (
              <li key={i}>{m}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="share-heading" className="panel rounded-xl px-4 py-4">
        <h2 id="share-heading" className="font-display text-xl font-semibold tracking-tight">
          {text.shareHeading}
        </h2>
        <button type="button" className="btn btn-ghost mt-3" onClick={() => void share()} disabled={!segments.length} data-testid="share">
          {text.share}
        </button>
        {shareUrl ? (
          <label className="mt-3 flex flex-col gap-1 text-sm">
            {text.shareLink}
            <input type="text" className="field font-mono text-xs" readOnly value={shareUrl} onFocus={(e) => e.target.select()} data-testid="share-url" />
          </label>
        ) : null}
      </section>
    </div>
  );
}

export type { Snapshot };
