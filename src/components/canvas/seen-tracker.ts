import type { Box } from "@/lib/canvas/geometry";
import {
  decodeIndex,
  decodeLegacySeen,
  decodeSeen,
  dwell,
  encodeIndex,
  encodeSeen,
  firstSeen,
  fitSeen,
  idsInView,
  isUnseen,
  keepShown,
  legacySeenKey,
  markAllSeen,
  markOwnSeq,
  markSeen,
  mergeSeen,
  ownAmong,
  sameSeen,
  SEEN_FADE_MS,
  SEEN_HOLD_MS,
  SEEN_INDEX_KEY,
  SEEN_SHOWN_SETTLE_MS,
  seenKey,
  seenKeysToDrop,
  withIndexEntry,
  type SeenIndex,
  type SeenRow,
  type SeenShown,
  type SeenState,
  type SeenView,
} from "@/lib/canvas/seen";

/**
 * Which elements of the open canvas this browser has not looked at (docs/canvas/SPEC.md 8.18). One
 * tracker serves a page: the static view and the editor feed it their elements and their viewport,
 * and both draw what it publishes. The rules are in `src/lib/canvas/seen.ts`. This file adds the
 * clock, the tab's visibility and `localStorage`.
 *
 * Nothing here runs per frame while nothing is unseen, and no element is observed on its own: a
 * check reads the viewport once and does arithmetic on the boxes of the unseen elements.
 */

/** Whoever draws the canvas now: it says what part of the canvas is on screen, in the coordinates of the rows it fed. */
export type SeenFeeder = { seenView(): SeenView | null };

export type SeenSnapshot = {
  /** Not seen yet: the ring, the dots, the chip's count. */
  readonly unseen: ReadonlySet<string>;
  /** Seen a moment ago: the ring is fading and the state is saved when it is gone. */
  readonly fading: ReadonlySet<string>;
  /** Frames that hold an unseen element. */
  readonly frames: ReadonlySet<string>;
};

/** The elements one look found seen: they fade on one timer. */
type Fade = { timer?: ReturnType<typeof setTimeout> };

const NONE: ReadonlySet<string> = new Set();
const EMPTY: SeenSnapshot = { unseen: NONE, fading: NONE, frames: NONE };

/** Fired on the window after this tab wrote the index, for the lists on the same page. */
export const SEEN_INDEX_EVENT = "cv-unseen-index";
/** A panel that floats over the canvas carries this attribute: what is under it is not on screen. */
export const SEEN_COVER_ATTR = "data-cv-covers";
/** While a dialog covers the canvas nothing is in view. The tracker looks again this often for the dialog to be gone. */
const COVERED_RECHECK_MS = 500;

const tabVisible = () => typeof document !== "undefined" && document.visibilityState === "visible";
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** A dialog is open over the page: the lightbox, a comparison, Share, Export, the shortcuts. The canvas is behind it. */
const dialogOpen = () => typeof document !== "undefined" && document.querySelector("dialog[open]") !== null;

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storedKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => k !== null);
  } catch {
    return [];
  }
}

function removeStored(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing to remove where nothing can be stored.
  }
}

/**
 * False in private mode or with a store that stays full: the state then lives in memory for this
 * page. A full store first loses the unseen state of canvases that are gone or were opened longest
 * ago, and the write is tried once more.
 */
function writeStored(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    const drop = seenKeysToDrop(storedKeys(), decodeIndex(readStored(SEEN_INDEX_KEY)), key);
    if (!drop.length) return false;
    for (const k of drop) removeStored(k);
  }
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** The index as the list pages read it. */
export function readSeenIndex(): string {
  return typeof window === "undefined" ? "" : (readStored(SEEN_INDEX_KEY) ?? "");
}

/**
 * The part of the canvas area that nothing floats over, in screen px. `area` is the canvas area's
 * own rectangle. A panel beside the canvas does not overlap it and takes nothing away. One that
 * floats over an edge (the outline below 1024 px, the bottom drawer below 768 px) leaves the largest
 * free rectangle beside, above or below it.
 */
export function uncovered(area: { left: number; top: number; width: number; height: number }): Box {
  let free: Box = { x: area.left, y: area.top, w: area.width, h: area.height };
  if (typeof document === "undefined") return free;
  const size = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h);
  for (const cover of document.querySelectorAll(`[${SEEN_COVER_ATTR}]`)) {
    const r = cover.getBoundingClientRect();
    const right = free.x + free.w;
    const bottom = free.y + free.h;
    if (r.width <= 0 || r.height <= 0 || r.left >= right || r.right <= free.x || r.top >= bottom || r.bottom <= free.y) continue;
    const parts: Box[] = [
      { x: free.x, y: free.y, w: r.left - free.x, h: free.h },
      { x: r.right, y: free.y, w: right - r.right, h: free.h },
      { x: free.x, y: free.y, w: free.w, h: r.top - free.y },
      { x: free.x, y: r.bottom, w: free.w, h: bottom - r.bottom },
    ];
    free = parts.reduce((best, part) => (size(part) > size(best) ? part : best));
    if (size(free) <= 0) return { x: free.x, y: free.y, w: 0, h: 0 };
  }
  return free;
}

export class SeenTracker {
  private state: SeenState | null = null;
  /** The text last written, so the same state is not written twice. */
  private written: string | null = null;
  /** What the index was last given for this canvas, so it is read and written only when that changes. */
  private indexed: string | null = null;
  private dirty = false;
  private rows: ReadonlyMap<string, SeenRow> = new Map();
  /** The seq each element had in the last list, to tell what rose. */
  private last = new Map<string, number>();
  /** The seq the current element list is complete for, and the highest canvas seq this browser has read. */
  private seq = 0;
  private known = 0;
  private feeder: SeenFeeder | null = null;
  private unseen = new Set<string>();
  /** Seen a moment ago, with the seq each was seen at. Elements seen in one look fade and are saved together. */
  private fading = new Map<string, { seq: number; fade: Fade }>();
  private fades = new Set<Fade>();
  private since = new Map<string, number>();
  /** The element the page went to by request: it was fitted, so its zoom is not judged while that view lasts. */
  private shown: SeenShown | null = null;
  private shownAt = 0;
  private shownTimer: ReturnType<typeof setTimeout> | undefined;
  private frame: number | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private snapshot: SeenSnapshot = EMPTY;
  private listeners = new Set<() => void>();
  private cleanup: (() => void) | null = null;
  private readonly key: string;
  /** When this page opened the canvas, in seconds: a full index keeps the canvases opened last. */
  private readonly opened = Math.floor(Date.now() / 1000);

  /**
   * `viewKey` is the canvas id on the owner page and the share id on a share page. `disabled` is
   * the preview of a version: nothing there is unseen and nothing is recorded. `indexed` keeps the
   * list pages' index up to date, on the owner page only.
   */
  constructor(
    private readonly viewKey: string,
    private readonly opts: { disabled?: boolean; indexed?: boolean } = {},
  ) {
    this.key = seenKey(viewKey);
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Starts listening for the tab's visibility and for another tab's writes. */
  connect() {
    if (this.cleanup || this.opts.disabled || typeof window === "undefined") return;
    const onVisible = () => {
      if (tabVisible()) {
        if (this.dirty) this.persist();
        this.schedule();
      } else {
        // Hidden: nothing is in view, and what was on its way to being seen starts again. What was
        // already fading had its full dwell while the tab was visible: it is recorded now, in one
        // write, since the tab may be closed without ever showing again.
        this.since.clear();
        clearTimeout(this.timer);
        this.finishFades(true);
      }
    };
    // The tab is closing or reloading: the same, and what waited for the tab to show (this tab's own writes) is written.
    const onLeave = () => {
      this.finishFades(true);
      if (this.dirty) this.persist(true);
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== this.key || !this.state) return;
      const theirs = decodeSeen(e.newValue);
      if (theirs) this.adopt(mergeSeen(this.state, theirs), e.newValue);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("storage", onStorage);
    this.cleanup = () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("storage", onStorage);
    };
  }

  /** The page is going. What was fading had been looked at for the whole dwell: it is seen. */
  disconnect() {
    this.cleanup?.();
    this.cleanup = null;
    this.finishFades(true);
    clearTimeout(this.timer);
    clearTimeout(this.shownTimer);
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.since.clear();
    this.shown = null;
    this.feeder = null;
  }

  /**
   * A new visit to a page the app kept: another page of this tab may have written since (a restore
   * from a version's preview), which fires no storage event here.
   */
  resume() {
    if (!this.state) return;
    const stored = decodeSeen(readStored(this.key));
    if (stored) this.adopt(mergeSeen(this.state, stored), null);
  }

  // ── What the canvas feeds ──────────────────────────────────────────────────

  /**
   * Every live element as the feeder draws it now. `seq` is the canvas seq the list is complete
   * for; `known` may be ahead of it by this browser's own writes. `own` names the elements whose
   * current seq this browser wrote itself. Whatever else rose is someone's change: nothing is
   * taken as this browser's own for want of a name.
   */
  elements(feeder: SeenFeeder, rows: readonly SeenRow[], seqs: { seq: number; known?: number }, own: ReadonlySet<string>) {
    if (this.opts.disabled) return;
    if (feeder !== this.feeder) {
      // Another view of the same canvas took over: what is in view is measured anew.
      this.feeder = feeder;
      this.since.clear();
    }
    // The list just fed may be behind the last one: the kept page shown again after an edit.
    this.seq = seqs.seq;
    this.known = Math.max(this.known, seqs.seq, seqs.known ?? 0);
    let state = this.state ?? this.load(seqs.seq);
    if (own.size) state = markSeen(state, ownAmong(rows, this.last, own));
    state = fitSeen(state, rows, seqs.seq);
    this.state = state;

    const byId = new Map<string, SeenRow>();
    const last = new Map<string, number>();
    const unseen = new Set<string>();
    for (const row of rows) {
      byId.set(row.id, row);
      last.set(row.id, row.seq);
      if (!isUnseen(state, row)) continue;
      // Changed again while its ring was fading: it is unseen again.
      if (this.fading.has(row.id) && this.fading.get(row.id)!.seq !== row.seq) this.fading.delete(row.id);
      if (!this.fading.has(row.id)) unseen.add(row.id);
    }
    for (const id of [...this.fading.keys()]) {
      const row = byId.get(id);
      if (!row || !isUnseen(state, row)) this.fading.delete(id);
    }
    this.rows = byId;
    this.last = last;
    this.unseen = unseen;
    for (const id of [...this.since.keys()]) if (!unseen.has(id)) this.since.delete(id);
    this.publish();
    this.persist();
    this.schedule();
  }

  /** The viewport moved, or the canvas area changed size. Cheap: the check runs once in the next frame. */
  moved(feeder: SeenFeeder) {
    if (feeder === this.feeder) this.schedule();
  }

  /** The feeder's canvas left the page. */
  release(feeder: SeenFeeder) {
    if (feeder !== this.feeder) return;
    this.feeder = null;
    this.since.clear();
    clearTimeout(this.timer);
  }

  /**
   * This browser made the write `seq` itself: what carries it is not unseen. It needs no canvas on
   * screen, so the editor's last saves are recorded after the page has let the editor go.
   */
  ownSeq(seq: number) {
    if (seq <= 0) return;
    if (!this.state) {
      // A page that tracks nothing itself (a version's preview) records it for the canvas page. With nothing stored, the first open sets the baseline past it anyway.
      const stored = decodeSeen(readStored(this.key));
      if (stored) writeStored(this.key, encodeSeen(markOwnSeq(stored, seq)));
      return;
    }
    this.known = Math.max(this.known, seq);
    const next = markOwnSeq(this.state, seq);
    if (next === this.state) this.persist();
    else this.adopt(next, undefined);
  }

  /** The page goes to this element by request (the chip, the keys): it counts as seen after the dwell at whatever zoom the fit gave. */
  pointAt(id: string) {
    this.shown = { id, zoom: null, was: false };
    this.shownAt = Date.now();
    clearTimeout(this.shownTimer);
    // Once the move has ended, the zoom it ended at is what the waiver holds for.
    this.shownTimer = setTimeout(() => this.schedule(), SEEN_SHOWN_SETTLE_MS + 20);
    this.schedule();
  }

  /**
   * "Mark all as seen". The answer takes it back: one press clears every mark, so the page offers an
   * Undo. It works in this tab until the state moves on (something was seen, changed or marked again),
   * and then answers false.
   */
  markAll(): (() => boolean) | null {
    if (!this.state) return null;
    // What was fading had its dwell: it is seen either way.
    this.finishFades();
    const before = this.state;
    let top = Math.max(this.seq, this.known);
    for (const row of this.rows.values()) top = Math.max(top, row.seq);
    const after = markAllSeen(before, top);
    this.state = after;
    this.unseen = new Set();
    this.since.clear();
    this.shown = null;
    this.publish();
    this.persist();
    return () => {
      if (!this.state || !sameSeen(this.state, after)) return false;
      this.state = before;
      this.unseen = new Set([...this.rows.values()].filter((row) => isUnseen(before, row)).map((row) => row.id));
      this.publish();
      this.persist();
      this.schedule();
      return true;
    };
  }

  // ── Inside ─────────────────────────────────────────────────────────────────

  /** The stored state, or the number kept before per-element state, or the baseline of a first open. */
  private load(seq: number): SeenState {
    const raw = readStored(this.key);
    const stored = decodeSeen(raw);
    if (stored) {
      this.written = raw;
      return stored;
    }
    return decodeLegacySeen(readStored(legacySeenKey(this.viewKey))) ?? firstSeen(seq);
  }

  /** Takes a state that came from outside the element list: another tab, another page, an own write. `theirs` is the text another tab just stored. */
  private adopt(next: SeenState, theirs: string | null | undefined) {
    if (!this.state) return;
    const rows = [...this.rows.values()];
    next = fitSeen(next, rows, this.seq);
    if (theirs !== undefined && theirs !== null && encodeSeen(next) === theirs) this.written = theirs;
    if (sameSeen(next, this.state)) return;
    this.state = next;
    for (const id of [...this.unseen]) if (!isUnseen(next, this.rows.get(id)!)) this.unseen.delete(id);
    for (const id of [...this.fading.keys()]) if (!isUnseen(next, this.rows.get(id)!)) this.fading.delete(id);
    for (const id of [...this.since.keys()]) if (!this.unseen.has(id)) this.since.delete(id);
    this.publish();
    this.persist();
  }

  private publish() {
    const frames = new Set<string>();
    for (const id of this.unseen) {
      const row = this.rows.get(id);
      if (row && row.kind !== "frame" && row.frame !== null) frames.add(row.frame);
    }
    const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));
    const fading = new Set(this.fading.keys());
    const now = this.snapshot;
    if (same(now.unseen, this.unseen) && same(now.fading, fading) && same(now.frames, frames)) return;
    this.snapshot = { unseen: new Set(this.unseen), fading, frames };
    for (const l of this.listeners) l();
  }

  /**
   * Writes the state and the index, when they changed. Never while the tab is hidden: it waits for
   * the tab to show again. `leaving` is the one exception, the moment the tab is hidden or closed:
   * what is written then was looked at, or written by this browser, while the tab was visible.
   */
  private persist(leaving = false) {
    if (!this.state || this.opts.disabled) return;
    if (!leaving && !tabVisible()) {
      this.dirty = true;
      return;
    }
    this.dirty = false;
    const text = encodeSeen(this.state);
    if (text !== this.written && writeStored(this.key, text)) {
      this.written = text;
      removeStored(legacySeenKey(this.viewKey));
    }
    if (!this.opts.indexed) return;
    const count = this.unseen.size + this.fading.size;
    const mine = `${this.known},${count}`;
    if (mine === this.indexed) return;
    const index: SeenIndex = decodeIndex(readStored(SEEN_INDEX_KEY));
    const next = withIndexEntry(index, this.viewKey, this.known, count, this.opened);
    if (next !== index) {
      if (!writeStored(SEEN_INDEX_KEY, encodeIndex(next))) return;
      // A canvas that fell out of the index takes its state with it.
      for (const key of Object.keys(index)) if (!(key in next)) removeStored(seenKey(key));
      window.dispatchEvent(new Event(SEEN_INDEX_EVENT));
    }
    this.indexed = mine;
  }

  private schedule() {
    if (this.frame !== null || typeof window === "undefined") return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.check();
    });
  }

  /** One look at the viewport: what is in view keeps its time, what has been there for the dwell starts to fade. */
  private check() {
    clearTimeout(this.timer);
    if (!this.unseen.size) {
      this.since.clear();
      this.shown = null;
      return;
    }
    if (!tabVisible()) {
      this.since.clear();
      return;
    }
    if (dialogOpen()) {
      // The canvas is behind a dialog. No one event says when every kind of dialog is gone, so look again shortly.
      this.since.clear();
      this.timer = setTimeout(() => this.check(), COVERED_RECHECK_MS);
      return;
    }
    const view = this.feeder?.seenView() ?? null;
    if (!view) {
      this.since.clear();
      return;
    }
    const now = Date.now();
    if (this.shown) {
      const settled = now - this.shownAt >= SEEN_SHOWN_SETTLE_MS;
      this.shown = this.unseen.has(this.shown.id) ? keepShown(this.shown, this.rows.get(this.shown.id), view, settled) : null;
    }
    const step = dwell(this.since, idsInView(this.rows, this.unseen, view, this.shown?.id ?? null), now);
    this.since = step.since;
    if (step.done.length) {
      this.startFade(step.done);
      this.publish();
    }
    if (step.next !== null) this.timer = setTimeout(() => this.check(), Math.max(16, step.next - now));
  }

  /** What one look found seen fades together: one timer, and at its end one state, one drawing and one write. */
  private startFade(ids: readonly string[]) {
    const fade: Fade = {};
    const batch: string[] = [];
    for (const id of ids) {
      const row = this.rows.get(id);
      if (!row) continue;
      this.unseen.delete(id);
      if (this.shown?.id === id) this.shown = null;
      this.fading.set(id, { seq: row.seq, fade });
      batch.push(id);
    }
    if (!batch.length) return;
    fade.timer = setTimeout(
      () => {
        this.fades.delete(fade);
        this.endFade(batch, fade);
      },
      reducedMotion() ? SEEN_HOLD_MS : SEEN_FADE_MS,
    );
    this.fades.add(fade);
  }

  /**
   * The rings are gone: now the elements are recorded as seen. One that changed again meanwhile is
   * no longer among them, and one that was seen again since belongs to a later fade.
   */
  private endFade(ids: readonly string[], fade: Fade | null, leaving = false) {
    if (!this.state) return;
    const seen: { id: string; seq: number }[] = [];
    for (const id of ids) {
      const entry = this.fading.get(id);
      if (!entry || (fade && entry.fade !== fade)) continue;
      this.fading.delete(id);
      seen.push({ id, seq: entry.seq });
    }
    if (!seen.length) return;
    this.state = fitSeen(markSeen(this.state, seen), [...this.rows.values()], this.seq);
    this.publish();
    this.persist(leaving);
  }

  private finishFades(leaving = false) {
    for (const fade of this.fades) clearTimeout(fade.timer);
    this.fades.clear();
    this.endFade([...this.fading.keys()], null, leaving);
  }
}
