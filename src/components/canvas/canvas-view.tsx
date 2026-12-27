"use client";

import { useRouter } from "next/navigation";
import { href } from "@/lib/nav";
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { initialViewport, MAX_ZOOM, MIN_ZOOM, type Box, type Point, type Size, type Viewport } from "@/lib/canvas/geometry";
import { ID_PATTERN } from "@/lib/canvas/ids";
import type { SeenView } from "@/lib/canvas/seen";
import { ELEMENT_KINDS, isPersonActor, type ElementKind } from "@/lib/canvas/types";
import { formatDay } from "./elements/shared";
import { SeenTracker, uncovered, type SeenFeeder } from "./seen-tracker";
import { TransportError, type CanvasTransport, type RequestsMarker, type ShareState } from "./transport";

/**
 * The script of the static view (docs/canvas/SPEC.md 8.4, 8.18 and 9.1): zoom, the saved view
 * position, the rings on what this browser has not seen yet and polling. The canvas itself is HTML from the
 * server. This file reads what it needs from that HTML's `data-` attributes, so no element travels to
 * the browser a second time as JSON.
 */

/** One element as the page's script knows it. `box` is measured from the top left of the content. */
export type CanvasRow = {
  id: string;
  kind: ElementKind;
  /** The key of the frame it is listed under, or null. */
  frame: string | null;
  label: string;
  locked: boolean;
  seq: number;
  /** The actor of the last change. */
  by: string;
  box: Box;
};

/** A batch of changes by someone else that arrived while the page was open. */
export type Arrival = { by: string; ids: string[]; frameLabel: string | null; at: number; offscreen: "top" | "bottom" | "left" | "right" | null };

export type ViewSnapshot = {
  zoom: number;
  /** In reading order: each frame, then its children. */
  rows: readonly CanvasRow[];
  /** The ids this browser has not seen at their current state (8.18). */
  changed: ReadonlySet<string>;
  arrival: Arrival | null;
};

/** What the top bar, the zoom control and the outline panel call. The editor will offer the same. */
export type ViewApi = {
  zoomIn(): void;
  zoomOut(): void;
  zoomTo(zoom: number): void;
  fitAll(): void;
  /** Fits the frame under the centre of the view. */
  fitFrame(): void;
  /** Fits the given elements. */
  reveal(ids: readonly string[]): void;
  /** Brings one element to the centre and moves focus to it. False when it is not on the canvas. */
  focusElement(id: string): boolean;
  focusCanvas(): void;
  /** Goes to one unseen element, fitted so that it counts as seen after the dwell. False when it is not on the canvas. */
  showUnseen(id: string): boolean;
  /** "Mark all as seen". The answer takes it back, and says whether it still could. */
  markAllSeen(): (() => boolean) | null;
  dismissArrival(): void;
};

export const ZOOM_STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
/** Below this zoom the small controls on the canvas are hidden and an element opens its dialog instead. */
const FAR_ZOOM = 0.5;
const MIN_PAD = 24;
/** A detach followed this soon by an attach is one visit: development mode runs every effect twice. */
const REATTACH_MS = 1000;
/** For this long after a visit starts, new content is the page settling (a kept copy, then the fresh one), not someone's change arriving. */
const SETTLE_MS = 2000;

const EMPTY: ViewSnapshot = { zoom: 1, rows: [], changed: new Set(), arrival: null };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const numbers = (text: string | undefined, count: number): number[] | null => {
  const parts = (text ?? "").split(",").map(Number);
  return parts.length === count && parts.every(Number.isFinite) ? parts : null;
};
const isKind = (value: string | undefined): value is ElementKind => (ELEMENT_KINDS as readonly string[]).includes(value ?? "");

function readViewport(key: string): Viewport | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<Viewport> | null;
    return v && [v.x, v.y, v.zoom].every((n) => typeof n === "number" && Number.isFinite(n)) ? (v as Viewport) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full store: the view simply is not remembered.
  }
}

/** The target a URL hash names: `#el=<id>` or `#frame=<key>`. The value is checked against the id pattern. */
export function hashTarget(hash: string): { kind: "el" | "frame"; id: string } | null {
  const m = /^#(el|frame)=(.+)$/.exec(hash);
  if (!m) return null;
  let id: string;
  try {
    id = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  return ID_PATTERN.test(id) ? { kind: m[1] as "el" | "frame", id } : null;
}

/**
 * The view of one static canvas. It owns the zoom and the scroll position of the DOM it is attached
 * to and publishes what React needs to draw around the canvas.
 */
class ViewStore implements ViewApi, SeenFeeder {
  private root: HTMLElement | null = null;
  private scroller: HTMLElement | null = null;
  private nodes = new Map<string, HTMLElement>();
  /** The drawn line of each connector: its row in the HTML is a hidden list item. */
  private lines = new Map<string, Element>();
  private byId = new Map<string, CanvasRow>();
  private origin: Point = { x: 0, y: 0 };
  private size: Size | null = null;
  private pad: Point = { x: MIN_PAD, y: MIN_PAD };
  private zoom = 1;
  private seq = 0;
  /** What this browser has not seen of the canvas. The editor of the same page feeds it too. */
  readonly seen: SeenTracker;
  private target: HTMLElement | null = null;
  /** True once the person scrolled or zoomed. Until then a change of the area's size opens the first view again. */
  private touched = false;
  private wasRead = false;
  private snapshot: ViewSnapshot = EMPTY;
  private listeners = new Set<() => void>();
  private cleanup: (() => void) | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  /** The seq of a write this tab made itself. What it changed is not announced as someone's change. */
  private ownSeq = -1;
  private attachedAt = 0;
  private detachedAt = 0;
  /** Set when the hash named an element that is not there, for the page to say so once for that hash. */
  private missingTarget = false;
  private missingHash: string | null = null;

  /**
   * `preview` is the read-only page of a version (8.10): an old state of the canvas, on which nothing
   * is unseen, and which does not count as having seen the canvas. `indexed` is the owner page: the
   * lists of canvases then show what is unseen here.
   */
  constructor(
    private readonly viewKey: string,
    preview = false,
    indexed = false,
  ) {
    this.seen = new SeenTracker(viewKey, { disabled: preview, indexed });
    this.seen.subscribe(() => this.drawSeen());
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  getServerSnapshot = () => EMPTY;

  private publish(change: Partial<ViewSnapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const l of this.listeners) l();
  }

  // ── The DOM ────────────────────────────────────────────────────────────────

  attach(root: HTMLElement) {
    // The app keeps a page it navigated away from, with this store, and shows it again on the way
    // back. Every time the canvas comes back on screen is a visit of its own.
    const now = Date.now();
    if (now - this.detachedAt > REATTACH_MS) {
      this.seen.resume();
      this.wasRead = false;
      this.touched = false;
      this.attachedAt = now;
    }
    this.root = root;
    this.scroller = root.querySelector<HTMLElement>("[data-cv-scroll]");
    const scroller = this.scroller;
    if (!scroller) return;
    this.read();
    this.measure();
    this.open();

    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const rect = scroller.getBoundingClientRect();
      this.setZoom(this.zoom * Math.exp(-e.deltaY * 0.01), { x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    const onScroll = () => {
      this.saveSoon();
      this.seen.moved(this);
    };
    const onTouch = () => {
      this.touched = true;
    };
    const inputs = ["wheel", "pointerdown", "keydown", "touchstart"] as const;
    for (const name of inputs) scroller.addEventListener(name, onTouch, { passive: true });
    const resize = new ResizeObserver(() => this.measure());
    resize.observe(scroller);
    scroller.addEventListener("wheel", onWheel, { passive: false });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    // A link pasted into the tab that already shows the canvas, or a link from one frame to another.
    const onHash = () => this.openHash();
    window.addEventListener("hashchange", onHash);
    this.cleanup = () => {
      window.removeEventListener("hashchange", onHash);
      resize.disconnect();
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("scroll", onScroll);
      for (const name of inputs) scroller.removeEventListener(name, onTouch);
      clearTimeout(this.saveTimer);
    };
  }

  detach() {
    this.seen.release(this);
    this.detachedAt = Date.now();
    this.cleanup?.();
    this.cleanup = null;
    this.root = null;
    this.scroller = null;
    this.nodes.clear();
    this.lines.clear();
  }

  /**
   * The part of the content the person can see and the zoom, for the tracker of what is unseen.
   * What a panel floating over the canvas covers is left out.
   */
  seenView(): SeenView | null {
    const s = this.scroller;
    if (!s) return null;
    const area = s.getBoundingClientRect();
    const free = uncovered({ left: area.left + s.clientLeft, top: area.top + s.clientTop, width: s.clientWidth, height: s.clientHeight });
    if (free.w <= 0 || free.h <= 0) return null;
    const left = free.x - area.left - s.clientLeft;
    const top = free.y - area.top - s.clientTop;
    return {
      box: { x: (s.scrollLeft + left - this.pad.x) / this.zoom, y: (s.scrollTop + top - this.pad.y) / this.zoom, w: free.w / this.zoom, h: free.h / this.zoom },
      zoom: this.zoom,
    };
  }

  /** Draws what the tracker says: the ring on what is unseen, its fade, and the tint on a frame that holds something unseen. */
  private drawSeen() {
    const { unseen, fading, frames } = this.seen.getSnapshot();
    for (const [id, node] of this.nodes) {
      const kind = this.byId.get(id)?.kind;
      const target = kind === "connector" ? this.lines.get(id) : node;
      if (!target) continue;
      const fade = fading.has(id);
      target.toggleAttribute("data-cv-unseen", fade || unseen.has(id));
      target.toggleAttribute("data-cv-seen", fade);
      if (kind === "frame") node.toggleAttribute("data-cv-unseen-in", frames.has(id));
    }
    if (this.snapshot.changed !== unseen) this.publish({ changed: unseen });
  }

  /** Reads the elements from the server's HTML. Called again after every refresh. */
  read() {
    const root = this.root;
    if (!root) return;
    const layer = root.querySelector<HTMLElement>("[data-cv-layer]");
    const origin = numbers(layer?.dataset.origin, 2);
    const size = numbers(layer?.dataset.size, 2);
    const moved = origin && (origin[0] !== this.origin.x || origin[1] !== this.origin.y) && this.size !== null;
    const before = moved ? this.viewport() : null;
    const wasEmpty = this.size === null;
    this.origin = origin ? { x: origin[0], y: origin[1] } : { x: 0, y: 0 };
    this.size = size ? { w: size[0], h: size[1] } : null;

    const rows: CanvasRow[] = [];
    const nodes = new Map<string, HTMLElement>();
    const byId = new Map<string, CanvasRow>();
    for (const node of root.querySelectorAll<HTMLElement>("[data-el]")) {
      const d = node.dataset;
      const box = numbers(d.box, 4);
      if (d.el === undefined || !isKind(d.kind) || !box || byId.has(d.el)) continue;
      const row: CanvasRow = {
        id: d.el,
        kind: d.kind,
        frame: d.frame ?? null,
        label: d.label ?? d.el,
        locked: d.locked !== undefined,
        seq: Number(d.seq) || 0,
        by: d.by ?? "",
        box: { x: box[0], y: box[1], w: box[2], h: box[3] },
      };
      rows.push(row);
      nodes.set(row.id, node);
      byId.set(row.id, row);
    }

    const lines = new Map<string, Element>();
    for (const line of root.querySelectorAll<SVGElement>("[data-cv-line]")) if (line.dataset.cvLine !== undefined) lines.set(line.dataset.cvLine, line);

    const previous = this.seq;
    const first = !this.wasRead;
    this.wasRead = true;
    this.nodes = nodes;
    this.lines = lines;
    this.byId = byId;
    this.seq = Number(root.querySelector<HTMLElement>("[data-cv-static]")?.dataset.seq) || 0;
    // Content that grew to the left or the top moved the origin: keep what was on screen in place.
    if (before) this.apply(before);

    // What this tab wrote itself is seen. Everything else is judged against what this browser has looked at (8.18).
    const own = new Set(rows.filter((row) => row.seq === this.ownSeq).map((row) => row.id));
    this.seen.elements(this, rows, { seq: this.seq }, own);
    this.drawSeen();

    // While the page opens, new content is the page settling. Later changes are announced as someone's.
    const opening = first || Date.now() - this.attachedAt < SETTLE_MS;
    let arrival = first ? null : this.snapshot.arrival;
    if (!opening) {
      const arrived = rows.filter((row) => row.seq > previous && row.seq !== this.ownSeq);
      if (arrived.length) arrival = this.arrive(arrived);
    }
    this.localiseDays();
    this.publish({ rows, changed: this.seen.getSnapshot().unseen, arrival });
    // The first content of a canvas that was empty: there was no view to keep.
    if (!first && wasEmpty && this.size) this.open();
  }

  /**
   * The server prints each frame's date in UTC, so its HTML is the same for every reader. Here it
   * becomes the reader's own day, like the times in the page header.
   */
  localiseDays() {
    for (const time of this.root?.querySelectorAll<HTMLTimeElement>("time[data-cv-day]") ?? []) {
      const local = formatDay(time.dateTime, true);
      if (!local || time.textContent === local) continue;
      if (time.title && time.textContent) time.title = time.title.replace(time.textContent, local);
      time.textContent = local;
    }
  }

  /** Call with the seq a write from this tab returned, before the refresh that shows it. */
  ownWrite(seq: number) {
    this.ownSeq = seq;
  }

  /** What just arrived, and whether any of it is on screen. Its ring comes from the tracker of what is unseen. */
  private arrive(arrived: CanvasRow[]): Arrival {
    const drawn = arrived.filter((row) => row.kind !== "connector");
    const frames = new Set(arrived.map((row) => (row.kind === "frame" ? row.id : row.frame)));
    const only = frames.size === 1 ? [...frames][0] : null;
    const view = this.visible();
    const box = unionOf(drawn.length ? drawn : arrived);
    let offscreen: Arrival["offscreen"] = null;
    if (view && box && !drawn.some((row) => intersects(row.box, view))) {
      const dx = box.x + box.w / 2 - (view.x + view.w / 2);
      const dy = box.y + box.h / 2 - (view.y + view.h / 2);
      offscreen = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
    }
    return {
      by: arrived[0].by,
      ids: arrived.map((row) => row.id),
      frameLabel: only ? (this.byId.get(only)?.label ?? null) : null,
      at: Date.now(),
      offscreen,
    };
  }

  /** The scroll area changed size: keep room around the content so any point can be centred. */
  private measure() {
    const s = this.scroller;
    const root = this.root;
    if (!s || !root) return;
    const next = { x: Math.max(MIN_PAD, Math.round(s.clientWidth / 2)), y: Math.max(MIN_PAD, Math.round(s.clientHeight / 2)) };
    this.seen.moved(this);
    if (next.x === this.pad.x && next.y === this.pad.y) return;
    const left = s.scrollLeft + next.x - this.pad.x;
    const top = s.scrollTop + next.y - this.pad.y;
    this.pad = next;
    root.style.setProperty("--cv-pad-x", `${next.x}px`);
    root.style.setProperty("--cv-pad-y", `${next.y}px`);
    s.scrollLeft = left;
    s.scrollTop = top;
    // A panel that opened while the page was loading changed the room: place the first view again.
    if (!this.touched) this.open();
  }

  private area(): Size {
    return { w: this.scroller?.clientWidth ?? 0, h: this.scroller?.clientHeight ?? 0 };
  }

  /** `screen = canvas * zoom + {x, y}`, the form React Flow uses, so the editor can take the view over. */
  viewport(): Viewport {
    const s = this.scroller;
    return {
      x: this.pad.x - this.origin.x * this.zoom - (s?.scrollLeft ?? 0),
      y: this.pad.y - this.origin.y * this.zoom - (s?.scrollTop ?? 0),
      zoom: this.zoom,
    };
  }

  /** Where the content's top left corner is on the canvas: a row's box is measured from it. */
  contentOrigin(): Point {
    return this.origin;
  }

  private apply(v: Viewport) {
    const s = this.scroller;
    if (!s || !this.root) return;
    this.zoom = clamp(v.zoom, MIN_ZOOM, MAX_ZOOM);
    this.root.style.setProperty("--cv-zoom", String(this.zoom));
    this.root.toggleAttribute("data-cv-far", this.zoom < FAR_ZOOM);
    s.scrollLeft = this.pad.x - this.origin.x * this.zoom - v.x;
    s.scrollTop = this.pad.y - this.origin.y * this.zoom - v.y;
    if (this.snapshot.zoom !== this.zoom) this.publish({ zoom: this.zoom });
    this.saveSoon();
    this.seen.moved(this);
  }

  /** A row's box in canvas coordinates. */
  private canvasBox(box: Box): Box {
    return { x: box.x + this.origin.x, y: box.y + this.origin.y, w: box.w, h: box.h };
  }

  /** The part of the content on screen, measured like a row's box. */
  private visible(): Box | null {
    const s = this.scroller;
    if (!s) return null;
    return {
      x: (s.scrollLeft - this.pad.x) / this.zoom,
      y: (s.scrollTop - this.pad.y) / this.zoom,
      w: s.clientWidth / this.zoom,
      h: s.clientHeight / this.zoom,
    };
  }

  /** The first view (8.3): the hash, else the saved view, else the most recently changed frame, else everything. */
  private open() {
    const hash = hashTarget(window.location.hash);
    const named = hash ? this.byId.get(hash.id) : undefined;
    const target = named && (hash!.kind === "el" || named.kind === "frame") ? named : undefined;
    if (hash !== null && !target) this.flagMissing();
    if (!this.size) return;
    const bounds = { x: this.origin.x, y: this.origin.y, ...this.size };

    let newest: CanvasRow | null = null;
    let newestSeq = -1;
    const frameSeq = new Map<string, number>();
    for (const row of this.snapshot.rows) {
      const key = row.kind === "frame" ? row.id : row.frame;
      if (key !== null) frameSeq.set(key, Math.max(frameSeq.get(key) ?? 0, row.seq));
    }
    for (const [key, seq] of frameSeq) {
      const row = this.byId.get(key);
      if (row?.kind === "frame" && seq > newestSeq) {
        newest = row;
        newestSeq = seq;
      }
    }
    this.apply(
      initialViewport(bounds, this.area(), {
        target: target ? this.canvasBox(target.box) : null,
        saved: readViewport(`canvas.view.${this.viewKey}`),
        newestFrame: newest ? this.canvasBox(newest.box) : null,
      }),
    );
    if (target && hash!.kind === "el") this.mark(target.id, true);
  }

  /** The hash changed while the canvas is open: go to what it names, as a fresh load would. */
  private openHash() {
    const hash = hashTarget(window.location.hash);
    if (!hash) return;
    const row = this.byId.get(hash.id);
    if (!row || (hash.kind === "frame" && row.kind !== "frame")) {
      this.flagMissing();
      this.publish({});
      return;
    }
    this.missingHash = null;
    this.touched = true;
    if (hash.kind === "el") this.focusElement(row.id);
    else this.fit(row.box);
  }

  private flagMissing() {
    if (this.missingHash === window.location.hash) return;
    this.missingHash = window.location.hash;
    this.missingTarget = true;
  }

  /** True once for each hash that named something that is not on the canvas. */
  takeMissingTarget(): boolean {
    const missing = this.missingTarget;
    this.missingTarget = false;
    return missing;
  }

  private saveSoon() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => write(`canvas.view.${this.viewKey}`, JSON.stringify(this.viewport())), 300);
  }

  /**
   * This device made the write `seq` on a page that is about to be left: a restore from a version's
   * preview. The canvas page that opens next then shows nothing of it as unseen.
   */
  sawOwnWrite(seq: number) {
    this.seen.ownSeq(seq);
  }

  private setZoom(zoom: number, anchor?: Point) {
    const s = this.scroller;
    if (!s) return;
    this.touched = true;
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const at = anchor ?? { x: s.clientWidth / 2, y: s.clientHeight / 2 };
    const v = this.viewport();
    // The canvas point under the anchor stays under it.
    const cx = (at.x - v.x) / v.zoom;
    const cy = (at.y - v.y) / v.zoom;
    this.apply({ x: at.x - cx * next, y: at.y - cy * next, zoom: next });
  }

  private fit(box: Box) {
    this.touched = true;
    this.apply(initialViewport(null, this.area(), { target: this.canvasBox(box) }));
  }

  /** Marks the element a link or the outline went to, and moves focus to it. `quiet` moves focus only: a step to an unseen element has its own ring. */
  private mark(id: string, focus: boolean, quiet = false) {
    const node = this.nodes.get(id);
    this.target?.removeAttribute("data-cv-target");
    this.target = quiet ? null : (node ?? null);
    if (!node) return;
    if (!quiet) node.setAttribute("data-cv-target", "");
    if (focus) node.focus({ preventScroll: true });
  }

  // ── What the page calls ────────────────────────────────────────────────────

  zoomIn = () => this.setZoom(ZOOM_STEPS.find((z) => z > this.zoom + 0.001) ?? MAX_ZOOM);
  zoomOut = () => this.setZoom([...ZOOM_STEPS].reverse().find((z) => z < this.zoom - 0.001) ?? MIN_ZOOM);
  zoomTo = (zoom: number) => this.setZoom(zoom);

  fitAll = () => {
    if (this.size) this.fit({ x: 0, y: 0, ...this.size });
  };

  fitFrame = () => {
    const view = this.visible();
    const frames = this.snapshot.rows.filter((row) => row.kind === "frame");
    if (!view || !frames.length) return this.fitAll();
    const cx = view.x + view.w / 2;
    const cy = view.y + view.h / 2;
    const distance = (b: Box) => Math.hypot(Math.max(b.x - cx, 0, cx - b.x - b.w), Math.max(b.y - cy, 0, cy - b.y - b.h));
    this.fit(frames.reduce((best, row) => (distance(row.box) < distance(best.box) ? row : best)).box);
  };

  reveal = (ids: readonly string[]) => {
    const box = unionOf(ids.map((id) => this.byId.get(id)).filter((row): row is CanvasRow => row !== undefined));
    if (box) this.fit(box);
  };

  focusElement = (id: string) => this.goTo(id, false);

  private goTo(id: string, quiet: boolean) {
    const row = this.byId.get(id);
    const s = this.scroller;
    if (!row || !s) return false;
    const box = this.canvasBox(row.box);
    const area = this.area();
    this.touched = true;
    // Keep the zoom when the element fits at it and can be read. A frame is always fitted.
    const tooBig = box.w * this.zoom > area.w - 2 * MIN_PAD || box.h * this.zoom > area.h - 2 * MIN_PAD;
    if (row.kind === "frame" || tooBig || this.zoom < FAR_ZOOM) this.fit(row.box);
    else this.apply({ x: area.w / 2 - (box.x + box.w / 2) * this.zoom, y: area.h / 2 - (box.y + box.h / 2) * this.zoom, zoom: this.zoom });
    this.mark(id, true, quiet);
    return true;
  }

  focusCanvas = () => this.scroller?.focus({ preventScroll: true });

  showUnseen = (id: string) => {
    this.seen.pointAt(id);
    // No target outline: it would stay after the unseen ring has faded, and look like a ring that never goes.
    return this.goTo(id, true);
  };

  markAllSeen = () => this.seen.markAll();

  dismissArrival = () => this.publish({ arrival: null });
}

function unionOf(rows: readonly CanvasRow[]): Box | null {
  if (!rows.length) return null;
  const left = Math.min(...rows.map((r) => r.box.x));
  const top = Math.min(...rows.map((r) => r.box.y));
  return { x: left, y: top, w: Math.max(...rows.map((r) => r.box.x + r.box.w)) - left, h: Math.max(...rows.map((r) => r.box.y + r.box.h)) - top };
}

const intersects = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Attaches the view to the static canvas rendered inside `<CanvasView>`. `seq` is the seq the server
 * rendered: when it changes the elements are read again.
 */
export function useCanvasView(viewKey: string, seq: number, opts: { preview?: boolean; indexed?: boolean } = {}) {
  const preview = opts.preview === true;
  const indexed = opts.indexed === true;
  const store = useMemo(() => new ViewStore(viewKey, preview, indexed), [viewKey, preview, indexed]);
  const root = useRef<HTMLDivElement>(null);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);

  const first = useRef(true);
  useIsoLayoutEffect(() => {
    if (first.current) first.current = false;
    else store.read();
  }, [store, seq]);
  // The tracker of what is unseen lives as long as the page, under the static view and under the editor alike.
  useEffect(() => {
    store.seen.connect();
    return () => store.seen.disconnect();
  }, [store]);
  // A refresh that changed no seq still brings the server's dates back.
  useIsoLayoutEffect(() => store.localiseDays());

  return { root, store, snapshot, api: store as ViewApi };
}

export type CanvasViewHandle = Pick<ReturnType<typeof useCanvasView>, "root" | "store">;

/**
 * The element the static canvas is rendered into. It carries the zoom as `--cv-zoom`. The view is
 * attached for as long as this element is on the page: the editor takes its place and gives it back.
 */
export function CanvasView({ view, children }: { view: CanvasViewHandle; children: ReactNode }) {
  const router = useRouter();
  const { root, store } = view;
  useIsoLayoutEffect(() => {
    if (!root.current) return;
    store.attach(root.current);
    return () => store.detach();
  }, [store, root]);
  return (
    <div
      ref={root}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onClick={(e) => {
        // A task chip is a plain link in the server's HTML. Open it without a full page load.
        const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[data-cv-nav]");
        if (!link || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        // Keep the focused Space of this tab on the link (the address always names it).
        router.push(href(link.getAttribute("href") ?? "/", {}, new URLSearchParams(window.location.search).get("space")));
      }}
    >
      {children}
    </div>
  );
}

// ── Polling (9.1) ─────────────────────────────────────────────────────────────

export type PollStatus = {
  /** A 401 on the owner page. */
  signedOut: boolean;
  /** Ten idle minutes passed and polling stopped until the next pointer, key or scroll event. */
  paused: boolean;
  /** A 404: the canvas, or the link, is gone. */
  gone: boolean;
  share: ShareState | null;
  /** `performance.now()` when the last share state arrived, to count its seconds down from. */
  shareAt: number;
  /** What the last poll said about the requests of the canvas (section 15): the list is read again when its `version` moves. */
  requests: RequestsMarker | null;
};

const ACTIVE_MS = 10_000;
const IDLE_MS = 60_000;
const IDLE_AFTER = 5 * 60_000;
const STOP_AFTER = 10 * 60_000;
const SAME_SEQ_RETRY = 30_000;

/**
 * Polls the `seq` route on the static view's schedule and refreshes the route when the canvas
 * changed. It stops while the tab is hidden and after ten idle minutes, and polls at once when the
 * person is back.
 */
export function useSeqPolling(transport: CanvasTransport, shown: { seq: number; archived: boolean }, share: ShareState | null): PollStatus {
  const router = useRouter();
  const [status, setStatus] = useState<PollStatus>(() => ({ signedOut: false, paused: false, gone: false, share, shareAt: 0, requests: null }));
  const current = useRef(shown);
  useEffect(() => {
    current.current = shown;
  });
  const frozen = share?.frozen === true;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let stopped = false;
    let lastActive = Date.now();
    let waitUntil = 0;
    let asked = { seq: -1, at: 0 };

    const delay = (): number | null => {
      if (frozen) return IDLE_MS;
      const idle = Date.now() - lastActive;
      return idle >= STOP_AFTER ? null : idle >= IDLE_AFTER ? IDLE_MS : ACTIVE_MS;
    };
    /** Called after a tick, so the state it sets never lands during the effect itself. */
    const schedule = () => {
      clearTimeout(timer);
      if (stopped || document.visibilityState !== "visible") return;
      const ms = delay();
      setStatus((s) => (s.paused === (ms === null) ? s : { ...s, paused: ms === null }));
      if (ms !== null) timer = setTimeout(tick, Math.max(ms, waitUntil - Date.now()));
    };
    const tick = async () => {
      if (running || stopped || document.visibilityState !== "visible") return;
      running = true;
      try {
        const r = await transport.seq();
        if (stopped) return;
        setStatus((s) => {
          const next = r.share ? { ...s, signedOut: false, share: { ...s.share, ...r.share }, shareAt: performance.now() } : s.signedOut ? { ...s, signedOut: false } : s;
          return r.requests && !sameMarker(next.requests, r.requests) ? { ...next, requests: r.requests } : next;
        });
        const now = current.current;
        const differs = r.seq !== now.seq || r.archived !== now.archived;
        if (differs && (asked.seq !== r.seq || Date.now() - asked.at > SAME_SEQ_RETRY)) {
          asked = { seq: r.seq, at: Date.now() };
          startTransition(() => router.refresh());
        }
      } catch (e) {
        if (stopped || !(e instanceof TransportError)) return;
        if (e.status === 404) {
          stopped = true;
          setStatus((s) => ({ ...s, gone: true }));
        } else if (e.status === 429) waitUntil = Date.now() + (e.detail.retryAfter ?? 10) * 1000;
        else if (e.status === 401) setStatus((s) => ({ ...s, signedOut: true }));
        // Anything else is a server or network fault: the next tick tries again.
      } finally {
        running = false;
        schedule();
      }
    };
    const onActive = () => {
      const wasStopped = delay() === null;
      lastActive = Date.now();
      if (wasStopped) void tick();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void tick();
      else clearTimeout(timer);
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, onActive, { passive: true });
    document.addEventListener("scroll", onActive, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisible);
    timer = setTimeout(tick, frozen ? IDLE_MS : ACTIVE_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, onActive);
      document.removeEventListener("scroll", onActive, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [transport, router, frozen]);

  return status;
}

/** True when a poll said nothing new about the requests, so the page does not render for it. */
function sameMarker(a: RequestsMarker | null, b: RequestsMarker): boolean {
  return a !== null && a.version === b.version && a.presence?.state === b.presence?.state && a.presence?.actor === b.presence?.actor;
}

/** `claude:shop changed 3 elements in Checkout` */
export function arrivalText(a: Arrival): string {
  const n = a.ids.length;
  return `${a.by || "Someone"} changed ${n} ${n === 1 ? "element" : "elements"}${a.frameLabel ? ` in ${a.frameLabel}` : ""}`;
}

/** True when the last change that arrived was written by a chat. */
export const byChat = (a: Arrival) => a.by !== "" && !isPersonActor(a.by);
