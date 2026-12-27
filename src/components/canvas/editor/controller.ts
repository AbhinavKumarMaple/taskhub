/**
 * The editor's state outside React (docs/canvas/SPEC.md 8.5 to 8.7, 8.12 and section 9): what the tab
 * keeps of the canvas, the queue of its own ops, undo and redo, the timers that save and poll, and
 * every action a tool, a key or a menu can run. The rules themselves are the pure functions of
 * `sync-logic.ts`, `undo-logic.ts` and `mapping.ts`. This class holds their state, runs the clock and
 * the requests, and publishes one snapshot that the React components read.
 */
import type { EdgeChangeset, NodeChangeset, ReactFlowInstance } from "@xyflow/react";
import type { ToastInput } from "@/components/ui/toast";
import { estimateNoteHeight, imageDefaultSize } from "@/lib/canvas/estimate";
import { absoluteBox, contentBounds, initialViewport, MAX_ZOOM, MIN_ZOOM, type Box, type Point, type Size, type Viewport } from "@/lib/canvas/geometry";
import { generateId } from "@/lib/canvas/ids";
import { ownIds, type SeenRow, type SeenView } from "@/lib/canvas/seen";
import { DEFAULT_SHAPE_SIZE, DEFAULT_SIZE, FRAME_HEADER, GRID, GUEST_MAX_OPS_PER_BATCH, MAX_NOTE_TEXT, MAX_OPS_PER_BATCH, MIN_SIZE } from "@/lib/canvas/limits";
import type { CanvasElement, CanvasOp, ChartProps, CompareSide, ImageElement, SetOp, ShapeName } from "@/lib/canvas/types";
import type { CanvasPageMode } from "../canvas-static";
import { hashTarget, ZOOM_STEPS, type Arrival, type CanvasRow, type ViewApi } from "../canvas-view";
import { cut, elementLabel } from "../elements/labels";
import type { GuestName } from "../guest-name";
import { uncovered, type SeenFeeder, type SeenTracker } from "../seen-tracker";
import { TransportError, type CanvasTransport } from "../transport";
import { clipBounds, clipOf, parseClip, pasteOps, PASTE_STEP, type Clip } from "./clipboard";
import { clampToFrame, createOp, recreateOps, type Elements } from "./local-ops";
import {
  focusOrder,
  frameAt,
  frameOrder,
  isFixed,
  keptText,
  layerOps,
  mergeEdges,
  mergeNodes,
  minSizeOf,
  movedMessage,
  moveOps,
  nodeBoxes,
  outlineRows,
  placeIn,
  rebased,
  reframeOp,
  removalOf,
  removalText,
  resizedMessage,
  resizeOp,
  selectionRoots,
  startOf,
  toFlow,
  type CanvasEdge,
  type CanvasNode,
} from "./mapping";
import {
  absorb,
  amendNotice,
  beginText,
  dismissNotice,
  enqueue,
  feedArrived,
  feedFailed,
  hold,
  nextBatch,
  opsFailed,
  opsSucceeded,
  landedIn,
  ownWrite,
  pollDelay,
  pollInterval,
  pollsAtOnce,
  putBack,
  release,
  saveErrorText,
  saveStatus,
  sendDelay,
  setActor,
  setOnline,
  startSync,
  theirsOp,
  unsavedActions,
  updatesPaused,
  viewOf,
  type LostText,
  type PollClock,
  type RemovedNotice,
  type RequestFailure,
  type SaveStatus,
  type SyncEffect,
  type SyncState,
  type TextCommit,
} from "./sync-logic";
import { canRedo, canUndo, clearStacks, dropActions, droppedText, EMPTY_STACKS, record, redo, remoteRemoved, seal, stepFor, undo, type UndoStacks } from "./undo-logic";
import { IMAGE_TYPES, imageProblem, nameWithoutExtension, pixelSizeOf, prepareImage, rowPlaces, uploadProblem } from "./uploads";

export type Tool = "select" | "hand" | "frame" | "note" | "shape" | "connector";
export type TextField = "text" | "label" | "title";

/** `preset` marks a text the editor made up, such as "Frame 4": it starts selected, so typing replaces it. */
export type Editing = { id: string; field: TextField; initial: string; preset?: boolean };
/** A connector being drawn, or one end of a connector being moved to another element. */
export type Connecting = { from: string; reattach?: { id: string; end: "from" | "to" }; at: Point | null; over: string | null };
export type Upload = { key: number; id: string; name: string; box: Box; status: "busy" | "failed"; error?: string };
export type EditorDialog =
  | { kind: "chart" }
  | { kind: "compare" }
  | { kind: "shortcuts" }
  | { kind: "lightbox"; id: string }
  | { kind: "compareView"; id: string }
  | { kind: "connectTo"; from: string }
  | { kind: "pickEnd"; id: string; end: "from" | "to" }
  | { kind: "moveTo"; ids: string[] };
export type EditorMenu = { x: number; y: number };

export type EditorSnapshot = {
  /** False until the first state has arrived. The static view stays until then. */
  ready: boolean;
  elements: Elements;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  /** The selected ids, nodes then edges. */
  selected: readonly string[];
  tool: Tool;
  /** The shape the Shape tool makes. */
  shape: ShapeName;
  editing: Editing | null;
  connecting: Connecting | null;
  /** The frame a dragged element would join. */
  dropFrame: string | null;
  /** False while Alt is held. */
  snap: boolean;
  /** True while Shift is held: an image or a comparison resizes free of its ratio. */
  shift: boolean;
  /** True while Space is held: every drag pans (8.6). */
  panning: boolean;
  status: SaveStatus;
  /** True while a change of this tab is not saved: the page then asks before it is left. */
  unsaved: boolean;
  paused: boolean;
  canUndo: boolean;
  canRedo: boolean;
  zoom: number;
  rows: readonly CanvasRow[];
  /** The elements this browser has not seen at their current state (8.18): ringed until they were looked at. */
  changed: ReadonlySet<string>;
  /** Seen a moment ago: their ring is fading. */
  fading: ReadonlySet<string>;
  /** Frames that hold an unseen element: their title bar is tinted. */
  changedFrames: ReadonlySet<string>;
  arrival: Arrival | null;
  notices: readonly RemovedNotice[];
  lostTexts: readonly LostText[];
  /** Set when the canvas or the link is gone. `unsent` counts the changes lost with it. */
  gone: { unsent: number } | null;
  uploads: readonly Upload[];
  menu: EditorMenu | null;
  dialog: EditorDialog | null;
  hint: string | null;
  /** True when no element is in view: the "Back to content" button shows. */
  adrift: boolean;
  /** Touch: each tap adds or removes an element until Done. */
  several: boolean;
  /** The inspector field to move focus to, with a counter so the same field can be asked for twice. */
  focusField: { name: string; n: number } | null;
  title: string;
};

export type EditorHost = {
  toast(input: ToastInput | string): void;
  /** One polite line for the live region. */
  say(text: string): void;
  /** Opens the inspector where it does not open by itself. */
  showInspector(): void;
  /** Opens the page's Export dialog on the selection or on one frame (8.19). */
  exportRequest(ask: ExportAsk): void;
  /** Opens the page's "Ask the chat" composer on the selection (section 15). */
  askRequest(): void;
};

/** What the context menu asks the Export dialog to start with. */
export type ExportAsk = { scope: "selection" } | { scope: "frame"; frame: string };

/** What the editor needs from React Flow's own state. */
export type FlowStore = {
  /** Hides the rectangle React Flow keeps over a box selection. */
  endBoxSelection(): void;
  /** Makes every click add to the selection or take from it, as Shift does. */
  setMultiSelect(on: boolean): void;
};

export type EditorConfig = {
  transport: CanvasTransport;
  mode: CanvasPageMode;
  viewKey: string;
  /** The canvas ref on the owner page, the share id on an edit link: the `source` of a copy. */
  source: string;
  host: EditorHost;
  /** The page's tracker of what this browser has not seen (8.18). The static view feeds the same one. */
  seen: SeenTracker;
};

const BURST_MS = 400;
const EDGE_HINT_MS = 600;
const NOTE_MAX_H = 800;
const ACTIVITY_EVERY = 1000;
const START_RETRY_MS = 3000;
/** How long after a write outside the queue the feed's rows under this tab's name count as its own. */
const OWN_CHANGE_MS = 10_000;
const SIGNED_OUT_POLL_MS = 5000;
/** The room kept between the selection and the edge of the canvas area when a panel opens beside it, in screen px. */
const VIEW_MARGIN = 24;
const ALT_MIN = 8;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const snapUp = (n: number) => Math.round(n / GRID) * GRID + 0;
const intersects = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const unionOf = (boxes: readonly Box[]): Box | null => {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  return { x: left, y: top, w: Math.max(...boxes.map((b) => b.x + b.w)) - left, h: Math.max(...boxes.map((b) => b.y + b.h)) - top };
};
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const failureOf = (e: unknown): RequestFailure => (e instanceof TransportError ? e : { status: 0 });
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private mode or a full store: not remembered.
  }
}

const EMPTY: EditorSnapshot = {
  ready: false,
  elements: new Map(),
  nodes: [],
  edges: [],
  selected: [],
  tool: "select",
  shape: "rect",
  editing: null,
  connecting: null,
  dropFrame: null,
  snap: true,
  shift: false,
  panning: false,
  status: "saved",
  unsaved: false,
  paused: false,
  canUndo: false,
  canRedo: false,
  zoom: 1,
  rows: [],
  changed: new Set(),
  fading: new Set(),
  changedFrames: new Set(),
  arrival: null,
  notices: [],
  lostTexts: [],
  gone: null,
  uploads: [],
  menu: null,
  dialog: null,
  hint: null,
  adrift: false,
  several: false,
  focusField: null,
  title: "",
};

export class EditorController implements ViewApi, SeenFeeder {
  readonly guest: boolean;
  readonly source: string;
  private readonly transport: CanvasTransport;
  private readonly host: EditorHost;
  private readonly viewKey: string;
  private readonly seen: SeenTracker;
  /**
   * The seqs of this tab's own writes: an element at one of them is not unseen (8.18). Only what an
   * answer or the feed vouched for is in here, so a change nobody named is never taken as this tab's.
   */
  private mine = new Set<number>();
  /** The seq of this tab's last save. */
  private lastOwnSeq = 0;
  /** True while this controller hands the tracker its elements: what the tracker publishes then is read right after. */
  private feeding = false;
  private seenOff: (() => void) | null = null;

  private sync: SyncState | null = null;
  private stacks: UndoStacks = EMPTY_STACKS;
  private nodes: CanvasNode[] = [];
  private edges: CanvasEdge[] = [];
  private snap: EditorSnapshot = EMPTY;
  private listeners = new Set<() => void>();
  private nextAction = 1;

  private rf: ReactFlowInstance<CanvasNode, CanvasEdge> | null = null;
  private root: HTMLElement | null = null;
  private flow: FlowStore | null = null;
  /** Where the dots of the background start: the origin the static view drew them from. */
  private dots: Point = { x: 0, y: 0 };

  private started = false;
  private stopped = true;
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setTimeout> | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private polling = false;
  private lastPoll = 0;
  private lastActivity = Date.now();
  private activityAt = 0;
  private pollEvery: number | null = null;
  private ownUntil = 0;
  private cleanup: (() => void) | null = null;

  private name: GuestName | undefined;
  private awaitingName = false;
  /** True while Cmd or Ctrl is held: a child is free of its frame's edges (8.6). */
  private freeKey = false;
  private drag: { ids: string[]; free: boolean; edgeAt: number | null; cancelled?: boolean } | null = null;
  /** True while a selection box is being drawn. */
  private boxing = false;
  /** What had the focus when the context menu opened: it gets the focus back when the menu closes. */
  private menuOpener: Element | null = null;
  /** The width of the canvas area, to notice a panel that opens beside it. */
  private areaWidth: number | null = null;
  /** Set while the page has let the editor go and changes still wait to be saved: ends the listeners kept for that. */
  private draining: (() => void) | null = null;
  /** `layout` actions whose answer has not come: only the answer tells whether anything moved. */
  private layouts = new Map<number, string>();
  private burst: { kind: "move" | "resize"; ids: string[]; timer: ReturnType<typeof setTimeout> } | null = null;
  private draft = "";
  private textCommit: TextCommit | null = null;
  private saveViewTimer: ReturnType<typeof setTimeout> | undefined;
  private hintTimer: ReturnType<typeof setTimeout> | undefined;
  private uploadKey = 1;
  private uploadFiles = new Map<number, { file: File; frame: string | null; place: Point }>();
  private lastClip: { clip: Clip; text: string; pastes: number } | null = null;
  private pasteRetry = new Map<number, { ops: SetOp[]; images: number; ids: string[] }>();
  /** The file name each image made in this visit started with: its description is weak while it still equals it. */
  private fileAlts = new Map<string, string>();
  private focusCount = 0;
  private picker: (() => void) | null = null;
  private lastStatus: SaveStatus = "saved";
  private wasVisible = typeof document === "undefined" || document.visibilityState === "visible";
  /** True when the tool was chosen with Shift held: it stays armed after it made something. */
  private sticky = false;

  constructor(config: EditorConfig) {
    this.transport = config.transport;
    this.guest = config.mode === "edit";
    this.source = config.source;
    this.host = config.host;
    this.viewKey = config.viewKey;
    this.seen = config.seen;
  }

  // ── The store ──────────────────────────────────────────────────────────────

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snap;
  getServerSnapshot = () => EMPTY;

  private set(change: Partial<EditorSnapshot>) {
    this.snap = { ...this.snap, ...change };
    for (const l of this.listeners) l();
  }

  private get view(): Elements {
    return this.sync ? viewOf(this.sync) : EMPTY.elements;
  }

  /** Draws the state again: the elements, their nodes and edges, the outline rows and the status. */
  private refresh(extra: Partial<EditorSnapshot> = {}) {
    const sync = this.sync;
    if (!sync) return;
    const elements = viewOf(sync);
    const flow = toFlow(elements, { guest: this.guest });
    const live = new Set(sync.held.keys());
    let nodes = mergeNodes(this.nodes, flow.nodes, live);
    // With Cmd or Ctrl held no child is kept inside its frame.
    if (this.freeKey || this.drag?.free) nodes = nodes.map((n) => (n.extent ? { ...n, extent: undefined } : n));
    this.nodes = nodes;
    this.edges = mergeEdges(this.edges, flow.edges);
    const status = saveStatus(sync);
    if (status !== this.lastStatus) {
      if (status === "retrying") this.host.say("Not saved. Retrying");
      else if (status === "saved" && (this.lastStatus === "retrying" || this.lastStatus === "offline")) this.host.say("Saved");
      this.lastStatus = status;
    }
    this.noteOwn();
    const fresh = elements !== this.snap.elements;
    const rows = fresh ? outlineRows(elements) : this.snap.rows;
    if (fresh || extra.ready) this.feedSeen(elements, rows);
    const seen = this.seen.getSnapshot();
    this.set({
      elements,
      nodes: this.nodes,
      edges: this.edges,
      selected: this.selectedIds(),
      rows,
      status,
      unsaved: sync.pending.length > 0,
      canUndo: canUndo(this.stacks),
      canRedo: canRedo(this.stacks),
      notices: sync.notices,
      changed: seen.unseen,
      fading: seen.fading,
      changedFrames: seen.frames,
      title: sync.canvas.title,
      ...extra,
    });
  }

  /**
   * Tells the tracker of what is unseen (8.18) the seqs this tab wrote. It runs after every answer,
   * also once the page has let the editor go and the last saves are still being sent: the tracker
   * needs no canvas on screen for it, and the lists then show no dot for the person's own edit.
   */
  private noteOwn(seqs: Iterable<number> = this.sync?.ownSeqs ?? []) {
    // What the tracker publishes for these is read by the `refresh` that follows every answer.
    const was = this.feeding;
    this.feeding = true;
    try {
      for (const seq of seqs) {
        if (this.mine.has(seq)) continue;
        this.mine.add(seq);
        this.seen.ownSeq(seq);
      }
    } finally {
      this.feeding = was;
    }
  }

  /**
   * Hands the tracker of what is unseen (8.18) every element as it is drawn now, in canvas
   * coordinates. An element at a seq this tab wrote is its own. Everything else that rose is
   * someone's change, whether the feed announced it or not.
   */
  private feedSeen(elements: Elements, rows: readonly CanvasRow[]) {
    const sync = this.sync;
    // Until the editor is on the page the static view is what the person looks at, and it feeds the tracker.
    if (!sync || !this.rf) return;
    // The rows are measured from the top left of the content, and the viewport from the canvas's own origin.
    const bounds = contentBounds([...elements.values()]);
    const ox = bounds?.x ?? 0;
    const oy = bounds?.y ?? 0;
    const seenRows: SeenRow[] = rows.map((row) => ({ id: row.id, kind: row.kind, frame: row.frame, seq: row.seq, box: { x: row.box.x + ox, y: row.box.y + oy, w: row.box.w, h: row.box.h } }));
    // An element held for a gesture is drawn as it was, while `since` may already be past someone's
    // change to it. The list is complete only up to just before that change.
    let seq = sync.since;
    for (const [id, copy] of sync.held) {
      const now = sync.base.get(id);
      if (now && now.seq > copy.seq) seq = Math.min(seq, now.seq - 1);
    }
    this.feeding = true;
    try {
      this.seen.elements(this, seenRows, { seq, known: Math.max(sync.since, this.lastOwnSeq) }, ownIds(seenRows, this.mine));
    } finally {
      this.feeding = false;
    }
  }

  /** The part of the canvas on screen and the zoom, for the tracker of what is unseen. */
  seenView(): SeenView | null {
    const v = this.rf?.getViewport();
    const root = this.root;
    if (!v || !root || !v.zoom) return null;
    // What a panel floating over the canvas covers is not on screen.
    const area = root.getBoundingClientRect();
    const free = uncovered({ left: area.left + root.clientLeft, top: area.top + root.clientTop, width: root.clientWidth, height: root.clientHeight });
    if (free.w <= 0 || free.h <= 0) return null;
    const left = free.x - area.left - root.clientLeft;
    const top = free.y - area.top - root.clientTop;
    return { box: { x: (left - v.x) / v.zoom, y: (top - v.y) / v.zoom, w: free.w / v.zoom, h: free.h / v.zoom }, zoom: v.zoom };
  }

  private selectedIds(): string[] {
    return [...this.nodes.filter((n) => n.selected).map((n) => n.id), ...this.edges.filter((e) => e.selected).map((e) => e.id)];
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  /** Loads the first state and starts the timers. Safe to call again after `stop`. */
  start() {
    this.stopped = false;
    this.draining?.();
    this.draining = null;
    const onActivity = () => this.activity();
    const onVisible = () => {
      const before = { ...this.clock(), visible: this.wasVisible };
      this.wasVisible = document.visibilityState === "visible";
      if (!this.wasVisible) clearTimeout(this.pollTimer);
      else if (pollsAtOnce(before, "visible")) void this.poll();
      else this.schedulePoll();
    };
    const onOnline = () => this.online(true);
    const onOffline = () => this.online(false);
    const onKey = (e: KeyboardEvent) => this.modifier(e);
    const onBlur = () => this.modifier(null);
    const onHash = () => this.openHash();
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, onActivity, { passive: true });
    document.addEventListener("scroll", onActivity, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    // In the capture phase: the editor stops the keys it takes before they reach a listener on the window.
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("hashchange", onHash);
    this.seenOff?.();
    this.seenOff = this.seen.subscribe(() => {
      if (this.feeding) return;
      const seen = this.seen.getSnapshot();
      this.set({ changed: seen.unseen, fading: seen.fading, changedFrames: seen.frames });
    });
    this.cleanup = () => {
      this.seenOff?.();
      this.seenOff = null;
      window.removeEventListener("hashchange", onHash);
      for (const name of events) window.removeEventListener(name, onActivity);
      document.removeEventListener("scroll", onActivity, { capture: true });
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
    if (this.sync) {
      this.schedulePoll();
      this.pump();
    } else if (!this.started) void this.load();
  }

  /**
   * Stops the timers. What still waits to be saved keeps being sent, with the retries of 9.5, after
   * the page has let the editor go: leaving for another page of the app loses nothing, and only a
   * closed tab does, which the browser asks about first.
   */
  stop() {
    this.flushBurst();
    this.stopped = true;
    clearTimeout(this.pollTimer);
    clearTimeout(this.startTimer);
    clearTimeout(this.hintTimer);
    clearTimeout(this.saveViewTimer);
    this.cleanup?.();
    this.cleanup = null;
    this.drain();
  }

  private drain() {
    if (this.draining || !this.sync?.pending.length || this.sync.link === "gone") return;
    const onOnline = () => this.online(true);
    const onOffline = () => this.online(false);
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeunload", onLeave);
    this.draining = () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeunload", onLeave);
    };
    this.pump();
  }

  /**
   * Sends what waits and resolves true once nothing of this tab is unsaved. False when that does not
   * happen within `ms`, or cannot happen now: offline, signed out, or a save that keeps failing.
   */
  settled(ms: number): Promise<boolean> {
    this.flushBurst();
    this.pump();
    const end = Date.now() + ms;
    return new Promise((resolve) => {
      const check = () => {
        if (!this.sync?.pending.length) resolve(true);
        else if (Date.now() >= end || saveStatus(this.sync) !== "saving") resolve(false);
        else setTimeout(check, 50);
      };
      check();
    });
  }

  /** The share link reached its end time (8.11). The server would say the same on the next request. */
  linkEnded() {
    if (!this.sync || this.sync.link === "gone") return;
    const out = feedFailed(this.sync, { status: 404 }, Date.now());
    this.sync = out.state;
    this.handle(out.effects);
    this.refresh();
  }

  private async load() {
    this.started = true;
    try {
      const first = await this.transport.snapshot();
      if (this.sync) return;
      this.sync = startSync(first, this.actor(), Date.now());
      if (!navigator.onLine) this.sync = setOnline(this.sync, false);
      this.lastPoll = Date.now();
      const elements = viewOf(this.sync);
      const bounds = contentBounds([...elements.values()]);
      if (bounds) this.dots = { x: bounds.x, y: bounds.y };
      this.refresh({ ready: true });
      if (!this.stopped) this.schedulePoll();
    } catch (e) {
      this.started = false;
      if (e instanceof TransportError && e.status === 404) this.set({ gone: { unsent: 0 } });
      else if (!this.stopped) this.startTimer = setTimeout(() => void this.load(), START_RETRY_MS);
    }
  }

  private actor(): string {
    return this.guest ? `guest:${this.name?.name ?? "guest"}` : "owner";
  }

  /** The React Flow instance and the editor's root element, once they exist. */
  attach(rf: ReactFlowInstance<CanvasNode, CanvasEdge>, root: HTMLElement, flow: FlowStore) {
    this.rf = rf;
    this.root = root;
    this.flow = flow;
    this.feedSeen(this.snap.elements, this.snap.rows);
    this.viewportChanged(rf.getViewport(), true);
  }

  detach() {
    this.seen.release(this);
    this.rf = null;
    this.root = null;
    this.flow = null;
  }

  /** The visitor's name on an edit link, as the page holds it now. */
  setGuest(name: GuestName | undefined) {
    this.name = name;
    if (!this.guest || !name) return;
    if (this.awaitingName && !name.open && name.answered) {
      this.awaitingName = false;
      // The dialog opened over the first edit. Its text field was made while the page behind the dialog could not take the focus.
      if (this.snap.editing) requestAnimationFrame(() => this.root?.querySelector<HTMLElement>(".cv-inline-text")?.focus({ preventScroll: true }));
    }
    if (this.sync) this.sync = setActor(this.sync, this.actor());
    this.pump();
  }

  /** True while the name dialog of an edit link is open over the first edit: a text field that loses the focus to it stays open. */
  get namePending(): boolean {
    return this.awaitingName;
  }

  /** The image tool's file field registers how to open itself. */
  setPicker(open: (() => void) | null) {
    this.picker = open;
  }

  // ── Saving and polling (9.1, 9.3, 9.5) ─────────────────────────────────────

  private clock(): PollClock {
    return { now: Date.now(), lastActivity: this.lastActivity, lastChange: this.sync?.lastChange ?? 0, visible: document.visibilityState === "visible", pollAfter: this.sync?.pollAfter };
  }

  private activity() {
    const now = Date.now();
    if (now - this.activityAt < ACTIVITY_EVERY) return;
    this.activityAt = now;
    const before = this.clock();
    this.lastActivity = now;
    if (pollsAtOnce(before, "activity")) void this.poll();
    else if (pollInterval(this.clock()) !== this.pollEvery) this.schedulePoll();
  }

  private schedulePoll() {
    clearTimeout(this.pollTimer);
    if (this.stopped || !this.sync || this.sync.link === "gone") return;
    const clock = this.clock();
    const paused = updatesPaused(clock);
    if (paused !== this.snap.paused) this.set({ paused });
    this.pollEvery = pollInterval(clock);
    const wait = pollDelay(clock, this.lastPoll);
    if (wait === null) return;
    // Past the stop time nothing runs until the next event, so the timer never outlives the schedule.
    this.pollTimer = setTimeout(() => {
      if (pollInterval(this.clock()) === null) this.schedulePoll();
      else void this.poll();
    }, wait);
  }

  private async poll() {
    if (this.polling || (this.stopped && !this.draining) || !this.sync || this.sync.link === "gone") return;
    this.polling = true;
    this.lastPoll = Date.now();
    try {
      const feed = await this.transport.changes(this.sync.since);
      if (!this.sync) return;
      // The server's numbers started again: the seqs this tab wrote under the old ones name nothing now.
      if (feed.reset && this.sync.since > feed.seq) this.mine.clear();
      this.noteOwn();
      this.noteOwn(landedIn(this.sync, feed, { ownActor: Date.now() < this.ownUntil }));
      const out = feedArrived(this.sync, feed, Date.now(), { selected: new Set(this.selectedIds()), ownActor: Date.now() < this.ownUntil });
      this.sync = out.state;
      this.handle(out.effects);
    } catch (e) {
      if (!this.sync) return;
      const out = feedFailed(this.sync, failureOf(e), Date.now());
      this.sync = out.state;
      this.handle(out.effects);
    } finally {
      this.polling = false;
      this.refresh();
      this.schedulePoll();
      this.pump();
    }
  }

  private online(online: boolean) {
    if (!this.sync) return;
    this.sync = setOnline(this.sync, online);
    this.refresh();
    this.pump();
    if (online) void this.poll();
  }

  /** Starts the next save when one may start, or sets the timer for it. */
  private pump() {
    clearTimeout(this.sendTimer);
    if (!this.sync || this.awaitingName) return;
    if (this.stopped) {
      if (!this.sync.pending.length || this.sync.link === "gone") {
        this.draining?.();
        this.draining = null;
        return;
      }
      // Signed out with the page gone: only an answer of the feed says that the owner is back.
      if (this.draining && this.sync.link === "signedOut") this.sendTimer = setTimeout(() => void this.poll(), SIGNED_OUT_POLL_MS);
    }
    const wait = sendDelay(this.sync, Date.now());
    if (wait === null) return;
    if (wait > 0) {
      this.sendTimer = setTimeout(() => this.pump(), wait);
      return;
    }
    this.sendNow();
  }

  private sendNow() {
    if (!this.sync || this.awaitingName) return;
    const first = this.sync.failures === 0;
    const batch = nextBatch(this.sync, Date.now(), this.guest ? GUEST_MAX_OPS_PER_BATCH : MAX_OPS_PER_BATCH);
    if (!batch) return;
    this.sync = batch.state;
    const actions = new Set(batch.state.pending.slice(0, batch.state.flight).map((p) => p.action));
    this.transport.ops(batch.ops).then(
      (response) => {
        if (!this.sync) return;
        const out = opsSucceeded(this.sync, response);
        this.lastOwnSeq = Math.max(this.lastOwnSeq, response.seq);
        this.sync = out.state;
        this.handle(out.effects);
        this.laidOut(actions, response.created.length + response.updated.length + response.removed.length > 0, first);
        this.afterSave();
      },
      (e: unknown) => {
        if (!this.sync) return;
        const out = opsFailed(this.sync, failureOf(e), Date.now());
        this.sync = out.state;
        this.handle(out.effects);
        this.afterSave();
      },
    );
  }

  private afterSave() {
    this.refresh();
    this.pump();
  }

  /**
   * The answer to a request that held a `layout`. When it was the only action and nothing moved, there
   * is nothing to undo, so its step leaves the stack (8.12). A retry is left alone: its first try may
   * have moved things and lost the answer.
   */
  private laidOut(actions: ReadonlySet<number>, changed: boolean, first: boolean) {
    const done = [...actions].filter((a) => this.layouts.has(a));
    if (!done.length) return;
    const said = this.layouts.get(done[0])!;
    for (const a of done) this.layouts.delete(a);
    if (changed || actions.size > 1 || !first) return this.host.say(said);
    this.stacks = dropActions(this.stacks, done);
    this.host.say("Nothing to tidy: everything is in place already");
  }

  private handle(effects: readonly SyncEffect[]) {
    for (const effect of effects) {
      if (effect.type === "dropped") {
        // An action that was sent in parts and stored in part keeps its step: undo then takes back the part that landed.
        this.stacks = dropActions(this.stacks, effect.actions.filter((a) => !effect.partial.includes(a)));
        for (const a of effect.actions) this.layouts.delete(a);
        const retry = effect.rule === "asset_missing" ? effect.actions.map((a) => this.pasteRetry.get(a)).find((r) => r !== undefined) : undefined;
        for (const a of effect.actions) this.pasteRetry.delete(a);
        if (retry) {
          // The rest of a paste whose images this canvas cannot hold.
          this.host.toast(`${count(retry.images, "image")} could not be pasted here.`);
          if (retry.ops.length) queueMicrotask(() => this.act(retry.ops, { label: "paste", select: retry.ids }));
          continue;
        }
        const kind = effect.ids.map((id) => this.snap.elements.get(id)?.kind).find((k) => k !== undefined);
        const why = saveErrorText(effect.rule, { kind, guest: this.guest });
        this.host.toast(effect.partial.length ? { title: "Only part of that change was saved", description: why, tone: "error" } : { title: why, tone: "error" });
      } else if (effect.type === "removed") {
        const { notice } = effect;
        this.stacks = remoteRemoved(this.stacks, notice.elements.map((e) => ({ id: e.id, by: notice.by })));
        const gone = new Set(notice.elements.map((e) => e.id));
        const editing = this.snap.editing;
        if (editing && gone.has(editing.id)) {
          // What was being typed goes into the copy, so "Put back" restores it (edge case 120).
          if (this.sync && this.draft !== editing.initial) this.sync = amendNotice(this.sync, notice.id, { [editing.field]: this.draft });
          this.textCommit = null;
          this.set({ editing: null });
        }
        if (this.snap.connecting && (gone.has(this.snap.connecting.from) || (this.snap.connecting.reattach && gone.has(this.snap.connecting.reattach.id)))) this.set({ connecting: null });
        if (notice.notify) {
          const label = this.labelOf(notice.elements[0]);
          this.host.toast({ title: `${label} was removed by ${notice.by}`, action: { label: "Put back", onAction: () => this.putBack(notice.id) } });
        }
      } else if (effect.type === "arrived") {
        this.arrived(effect.by, effect.ids, effect.removed);
      } else if (effect.type === "replaced") {
        this.host.toast({
          title: `Your edit replaced a change by ${effect.by}`,
          action: { label: "Use theirs", onAction: () => this.act([theirsOp(effect)], { label: "text" }) },
        });
      } else if (effect.type === "lostText") {
        this.set({ lostTexts: [...this.snap.lostTexts, ...effect.texts] });
      } else if (effect.type === "gone") {
        clearTimeout(this.pollTimer);
        const typing = this.snap.editing && this.draft.trim() && this.draft !== this.snap.editing.initial ? [{ id: this.snap.editing.id, field: this.snap.editing.field, text: this.draft }] : [];
        this.textCommit = null;
        this.set({ gone: { unsent: effect.unsent }, editing: null, connecting: null, menu: null, dialog: null, lostTexts: [...this.snap.lostTexts, ...typing] });
      } else if (effect.type === "cannotPutBack") {
        this.host.toast(this.guest ? "This image can no longer be added here." : "That element can no longer be put back.");
      }
    }
  }

  private labelOf(el: CanvasElement | undefined): string {
    if (!el) return "An element";
    const all = new Map(this.view);
    return cut(elementLabel(el, all.has(el.id) ? all : all.set(el.id, el)), 40);
  }

  private arrived(by: string, ids: string[], removed: string[]) {
    const elements = this.view;
    const frames = new Set(ids.map((id) => elements.get(id)).map((el) => (!el ? null : el.kind === "frame" ? el.id : el.frame)));
    const only = frames.size === 1 ? [...frames][0] : null;
    const frame = only === null ? undefined : elements.get(only);
    const boxes = ids.map((id) => elements.get(id)).filter((el): el is CanvasElement => el !== undefined && el.kind !== "connector").map((el) => absoluteBox(el, elements));
    const visible = this.visible();
    const box = unionOf(boxes);
    let offscreen: Arrival["offscreen"] = null;
    if (visible && box && !boxes.some((b) => intersects(b, visible))) {
      const dx = box.x + box.w / 2 - (visible.x + visible.w / 2);
      const dy = box.y + box.h / 2 - (visible.y + visible.h / 2);
      offscreen = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "bottom" : "top";
    }
    const all = ids.length ? ids : removed;
    this.set({ arrival: { by, ids: all, frameLabel: frame?.kind === "frame" ? cut(frame.title) : null, at: Date.now(), offscreen } });
  }

  // ── One action of the person ───────────────────────────────────────────────

  /**
   * Queues ops as one action with its undo step. False when nothing was queued. On an edit link the
   * first action opens the name dialog, and nothing is sent until it is answered.
   */
  act(ops: readonly CanvasOp[], opts: { label?: string; mergeKey?: string; text?: TextCommit; select?: readonly string[]; say?: string } = {}): boolean {
    if (!this.sync || !ops.length) return false;
    this.flushBurst();
    if (this.guest && this.name && !this.name.answered && !this.awaitingName && this.name.askOnce()) this.awaitingName = true;
    const view = viewOf(this.sync);
    const id = this.nextAction++;
    const step = stepFor(view, { id, ops }, { guest: this.guest, label: opts.label, mergeKey: opts.mergeKey });
    const out = enqueue(this.sync, { id, ops, text: opts.text }, Date.now());
    this.sync = out.state;
    this.handle(out.effects);
    if (out.accepted) this.stacks = record(this.stacks, step);
    this.refresh();
    if (out.accepted && opts.select) this.select(opts.select);
    if (out.accepted && opts.say) this.host.say(opts.say);
    if (out.accepted) this.keepFocus();
    this.schedulePoll();
    this.pump();
    return out.accepted;
  }

  /**
   * After an action the focus is on the canvas. An action can take away what had it: the element it
   * removed, the menu or the toast it was chosen from. Focus then goes to the first selected element,
   * or to the editor itself, and never stays on the page, where no key of the canvas works (10.7).
   */
  private keepFocus() {
    const check = (again: number) => {
      const active = document.activeElement;
      if (!this.root || (active && active !== document.body && active.isConnected) || document.querySelector("dialog[open]")) return;
      const id = this.snap.selected[0];
      const el = id === undefined ? null : this.domOf(id);
      (el ?? this.root).focus({ preventScroll: true });
      if (!el && id !== undefined && again > 0) setTimeout(() => check(again - 1), 60);
    };
    // After the page has drawn the result, and once more for a menu or a toast that closes a moment later.
    requestAnimationFrame(() => requestAnimationFrame(() => check(3)));
    setTimeout(() => check(0), 250);
  }

  undo = () => this.history("undo");
  redo = () => this.history("redo");

  private history(what: "undo" | "redo") {
    if (!this.sync) return;
    this.flushBurst();
    this.stacks = seal(this.stacks);
    const id = this.nextAction++;
    const opts = { guest: this.guest, unsaved: unsavedActions(this.sync) };
    const label = (what === "undo" ? this.stacks.undo.at(-1)?.label : this.stacks.redo.at(-1)?.label) ?? "change";
    const result = what === "undo" ? undo(this.stacks, viewOf(this.sync), id, opts) : redo(this.stacks, viewOf(this.sync), id, opts);
    this.stacks = result.stacks;
    if (result.ops) {
      const out = enqueue(this.sync, { id, ops: result.ops }, Date.now());
      this.sync = out.state;
      this.handle(out.effects);
      this.host.say(what === "undo" ? `Undid ${label}` : `Redid ${label}`);
    } else if (result.dropped) this.host.toast(droppedText(result.dropped, what));
    else if (result.waiting) this.host.toast("That change is still being saved. Try again in a moment.");
    this.refresh();
    this.keepFocus();
    this.schedulePoll();
    this.pump();
  }

  /** An inspector field lost focus: its next change is a new undo step (8.12). */
  sealStep() {
    this.stacks = seal(this.stacks);
  }

  /** A version was restored from this tab, as the write `seq`: both undo lists are cleared (8.12), and the canvas is read again. */
  restored(seq: number) {
    this.stacks = clearStacks();
    this.lastOwnSeq = Math.max(this.lastOwnSeq, seq);
    if (this.sync) this.sync = ownWrite(this.sync, seq);
    this.refresh();
    void this.poll();
  }

  /**
   * This tab changed the canvas outside its queue and has no `seq` for it: a link turned off with
   * its images. What the next answers of the feed bring under this tab's own name is then not
   * announced as someone's change, and what it removed is not offered to be put back.
   */
  ownChange() {
    this.ownUntil = Date.now() + OWN_CHANGE_MS;
    void this.poll();
  }

  // ── React Flow's side ──────────────────────────────────────────────────────

  onNodesChange = (changes: NodeChangeset<CanvasNode>) => {
    this.nodes = changes.applyTo(this.nodes);
    // A drag that Escape cancelled: the pointer is still down, and what it moves stays where it was.
    if (this.drag?.cancelled) this.nodes = this.atRest(this.nodes, this.drag.ids);
    const selection = changes.getByType("select").length > 0;
    if (selection && this.boxing) this.edges = this.boxedEdges();
    this.set({ nodes: this.nodes, edges: this.edges, ...(selection ? { selected: this.selectedIds() } : {}) });
  };

  onEdgesChange = (changes: EdgeChangeset<CanvasEdge>) => {
    this.edges = changes.applyTo(this.edges);
    if (this.boxing) this.edges = this.boxedEdges();
    this.set({ edges: this.edges, selected: this.selectedIds() });
  };

  /** A selection box is being drawn, or was finished. */
  boxSelecting(on: boolean) {
    this.boxing = on;
  }

  /**
   * The edges as a selection box selects them (8.6): a connector is inside the box when both of its
   * ends are. React Flow selects every connector that touches a selected element, and reports it once.
   */
  private boxedEdges(): CanvasEdge[] {
    const inside = new Set(this.nodes.filter((n) => n.selected).map((n) => n.id));
    return this.edges.map((e) => {
      const selected = inside.has(e.source) && inside.has(e.target);
      return !!e.selected === selected ? e : { ...e, selected };
    });
  }

  /** These nodes at the place and size the canvas holds for them. */
  private atRest(nodes: CanvasNode[], ids: readonly string[]): CanvasNode[] {
    const view = this.view;
    const moved = new Set(ids);
    return nodes.map((n) => {
      const el = moved.has(n.id) ? view.get(n.id) : undefined;
      return el && (n.position.x !== el.x || n.position.y !== el.y) ? { ...n, position: { x: el.x, y: el.y } } : n;
    });
  }

  /** Escape during a drag (8.6): everything goes back to where it was and nothing is saved. True when a drag was under way. */
  cancelDrag(): boolean {
    const drag = this.drag;
    if (!drag || drag.cancelled) return false;
    drag.cancelled = true;
    clearTimeout(this.hintTimer);
    this.nodes = this.atRest(this.nodes, drag.ids);
    this.set({ nodes: this.nodes, dropFrame: null, hint: null });
    this.host.say("Move cancelled");
    return true;
  }

  /** A drag began on `lead`. `nodes` are all that move with it. */
  dragStart(event: { metaKey?: boolean; ctrlKey?: boolean }, nodes: readonly CanvasNode[]) {
    if (!this.sync) return;
    this.flushBurst();
    const ids = nodes.map((n) => n.id);
    const free = !!(event.metaKey || event.ctrlKey);
    this.sync = hold(this.sync, ids);
    this.drag = { ids, free, edgeAt: null };
    if (free) this.refresh();
  }

  dragMove(lead: CanvasNode) {
    const drag = this.drag;
    if (!drag || drag.cancelled || !this.sync) return;
    const view = this.view;
    const el = view.get(lead.id);
    if (!el || el.kind === "frame") return;
    const box = nodeBoxes(this.nodes).get(lead.id);
    const child = el.frame !== null && !drag.free && !this.freeKey;
    const target = child || !box ? null : (frameAt(view, { x: box.x + box.w / 2, y: box.y + box.h / 2 }, { guest: this.guest })?.id ?? null);
    const dropFrame = target !== null && target !== el.frame ? target : null;
    if (dropFrame !== this.snap.dropFrame) this.set({ dropFrame });
    // Held against the left or the top of its frame: say how to take it out.
    const against = child && (lead.position.x <= 0 || lead.position.y <= FRAME_HEADER);
    if (!against) {
      drag.edgeAt = null;
      clearTimeout(this.hintTimer);
      if (this.snap.hint) this.set({ hint: null });
    } else if (drag.edgeAt === null) {
      drag.edgeAt = Date.now();
      clearTimeout(this.hintTimer);
      this.hintTimer = setTimeout(() => this.set({ hint: `Hold ${isMac() ? "Cmd" : "Ctrl"} to drag out of the frame` }), EDGE_HINT_MS);
    }
  }

  dragStop(event: { altKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }, lead: CanvasNode) {
    const drag = this.drag;
    this.drag = null;
    clearTimeout(this.hintTimer);
    if (!drag || !this.sync) return;
    const free = drag.free || !!(event.metaKey || event.ctrlKey);
    const at = this.nodes.find((n) => n.id === lead.id)?.position ?? lead.position;
    const held = viewOf(this.sync);
    this.sync = release(this.sync, drag.ids);
    if (drag.cancelled) {
      // React Flow reports the drop after this: the nodes are set back once more when it has.
      setTimeout(() => this.refresh(), 0);
      return this.refresh({ dropFrame: null, hint: null });
    }
    const view = viewOf(this.sync);
    // Someone put the element into another frame under the drag: that frame does not hold it, it lands under the pointer.
    const reframed = held.get(lead.id)?.frame !== view.get(lead.id)?.frame;
    const ops = moveOps(view, { id: lead.id, ...rebased(held, view, lead.id, at) }, drag.ids, { snap: !event.altKey, free: free || reframed, guest: this.guest, start: startOf(held, lead.id) });
    this.set({ dropFrame: null, hint: null });
    if (!this.act(ops, { label: "move" })) this.refresh();
    else this.sayMoved(lead.id);
  }

  private sayMoved(id: string) {
    const el = this.view.get(id);
    if (!el) return;
    const box = absoluteBox(el, this.view);
    this.host.say(movedMessage(this.labelOf(el), box.x, box.y));
  }

  resizeStart(id: string) {
    if (!this.sync) return;
    this.flushBurst();
    this.sync = hold(this.sync, [id]);
  }

  resizeEnd(id: string, event: { altKey?: boolean }) {
    if (!this.sync) return;
    const n = this.nodes.find((node) => node.id === id);
    const held = viewOf(this.sync);
    this.sync = release(this.sync, [id]);
    const view = viewOf(this.sync);
    const op = n ? resizeOp(view, id, { ...rebased(held, view, id, n.position), w: n.width ?? 0, h: n.height ?? 0 }, { snap: !event.altKey }) : null;
    if (!op || !this.act([op], { label: "resize" })) this.refresh();
    else this.sayResized(id);
  }

  private sayResized(id: string) {
    const el = this.view.get(id);
    if (el) this.host.say(resizedMessage(this.labelOf(el), el.w, el.h));
  }

  /** Double-click on the bottom handle of a note or shape: its height follows its text (8.6). */
  fitHeight(id: string, height: number) {
    const el = this.view.get(id);
    if (!el || (el.kind !== "note" && el.kind !== "shape") || isFixed(el, this.view, this.guest)) return;
    const h = clamp(Math.ceil(height), MIN_SIZE[el.kind].h, NOTE_MAX_H);
    if (h !== el.h) this.act([{ op: "set", id, h }], { label: "resize" });
  }

  // ── The view ───────────────────────────────────────────────────────────────

  private area(): Size {
    return { w: this.root?.clientWidth ?? 0, h: this.root?.clientHeight ?? 0 };
  }

  /** The part of the canvas on screen, in canvas coordinates. */
  private visible(): Box | null {
    const v = this.rf?.getViewport();
    const area = this.area();
    if (!v || !area.w) return null;
    return { x: -v.x / v.zoom, y: -v.y / v.zoom, w: area.w / v.zoom, h: area.h / v.zoom };
  }

  private setView(v: Viewport, animate = true) {
    void this.rf?.setViewport(v, { duration: animate && !reducedMotion() ? 180 : 0 });
  }

  /** Called on every move of the viewport. `end` is true when the gesture finished. */
  viewportChanged(v: Viewport, end = false) {
    const root = this.root;
    if (root) {
      root.style.setProperty("--cv-zoom", String(v.zoom));
      root.style.setProperty("--cv-bx", `${v.x + this.dots.x * v.zoom}px`);
      root.style.setProperty("--cv-by", `${v.y + this.dots.y * v.zoom}px`);
      root.toggleAttribute("data-cv-far", v.zoom < 0.5);
    }
    if (Math.abs(v.zoom - this.snap.zoom) > 0.0005) this.set({ zoom: v.zoom });
    this.seen.moved(this);
    if (!end) return;
    clearTimeout(this.saveViewTimer);
    this.saveViewTimer = setTimeout(() => write(`canvas.view.${this.viewKey}`, JSON.stringify(this.rf?.getViewport() ?? v)), 300);
    const visible = this.visible();
    const boxes = [...nodeBoxes(this.nodes).values()];
    const adrift = !!visible && boxes.length > 0 && !boxes.some((b) => intersects(b, visible));
    if (adrift !== this.snap.adrift) this.set({ adrift });
  }

  /**
   * The canvas area changed its width. When it got narrower, a panel opened beside it: what is
   * selected then stays in view, moved left by as much as the panel covers of it.
   */
  areaResized(width: number) {
    const was = this.areaWidth;
    this.areaWidth = width;
    this.seen.moved(this);
    const v = this.rf?.getViewport();
    if (was === null || width >= was || !v || this.drag || this.burst) return;
    const box = unionOf(this.snap.selected.map((id) => this.boxOf(id)).filter((b): b is Box => b !== null));
    if (!box) return;
    const left = box.x * v.zoom + v.x;
    const over = left + box.w * v.zoom + VIEW_MARGIN - width;
    // Never further than its left edge allows, and nothing that was out of view before is chased.
    const dx = Math.min(over, left - VIEW_MARGIN);
    if (over > 0 && dx > 0 && left < was) this.setView({ x: v.x - dx, y: v.y, zoom: v.zoom });
  }

  private setZoom(zoom: number) {
    const v = this.rf?.getViewport();
    const area = this.area();
    if (!v) return;
    const next = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    const cx = (area.w / 2 - v.x) / v.zoom;
    const cy = (area.h / 2 - v.y) / v.zoom;
    this.setView({ x: area.w / 2 - cx * next, y: area.h / 2 - cy * next, zoom: next });
  }

  private fit(box: Box) {
    this.setView(initialViewport(null, this.area(), { target: box }));
  }

  private boxOf(id: string): Box | null {
    const elements = this.view;
    const el = elements.get(id);
    if (!el) return null;
    if (el.kind !== "connector") return absoluteBox(el, elements);
    const ends = [elements.get(el.from), elements.get(el.to)].filter((e): e is CanvasElement => e !== undefined).map((e) => absoluteBox(e, elements));
    return unionOf(ends);
  }

  zoomIn = () => this.setZoom(ZOOM_STEPS.find((z) => z > this.snap.zoom + 0.001) ?? MAX_ZOOM);
  zoomOut = () => this.setZoom([...ZOOM_STEPS].reverse().find((z) => z < this.snap.zoom - 0.001) ?? MIN_ZOOM);
  zoomTo = (zoom: number) => this.setZoom(zoom);

  fitAll = () => {
    const bounds = contentBounds([...this.view.values()]);
    if (bounds) this.fit(bounds);
    else this.setView({ x: 0, y: 0, zoom: 1 });
  };

  fitFrame = () => {
    const visible = this.visible();
    const frames = [...this.view.values()].filter((e) => e.kind === "frame");
    if (!visible || !frames.length) return this.fitAll();
    const cx = visible.x + visible.w / 2;
    const cy = visible.y + visible.h / 2;
    const distance = (b: Box) => Math.hypot(Math.max(b.x - cx, 0, cx - b.x - b.w), Math.max(b.y - cy, 0, cy - b.y - b.h));
    this.fit(frames.reduce((best, f) => (distance(f) < distance(best) ? f : best)));
  };

  fitSelection = () => this.reveal(this.snap.selected);

  reveal = (ids: readonly string[]) => {
    const box = unionOf(ids.map((id) => this.boxOf(id)).filter((b): b is Box => b !== null));
    if (box) this.fit(box);
  };

  /** Brings an element into view when it is not, at the current zoom when it fits. */
  private bringIntoView(id: string, always = false) {
    const box = this.boxOf(id);
    const visible = this.visible();
    const v = this.rf?.getViewport();
    if (!box || !visible || !v) return;
    const inside = box.x >= visible.x && box.y >= visible.y && box.x + box.w <= visible.x + visible.w && box.y + box.h <= visible.y + visible.h;
    if (inside && !always) return;
    const area = this.area();
    const tooBig = box.w * v.zoom > area.w - 48 || box.h * v.zoom > area.h - 48;
    if (tooBig || v.zoom < 0.5) this.fit(box);
    else this.setView({ x: area.w / 2 - (box.x + box.w / 2) * v.zoom, y: area.h / 2 - (box.y + box.h / 2) * v.zoom, zoom: v.zoom });
  }

  /** The DOM node of an element. The id is compared as data and never put into a selector (8.1). */
  private domOf(id: string): HTMLElement | null {
    for (const el of this.root?.querySelectorAll<HTMLElement>(".react-flow__node, .react-flow__edge") ?? []) if (el.dataset.id === id) return el;
    return null;
  }

  private focusDom(id: string) {
    // The node may have been made in this same turn: it is in the page after the next paint.
    const go = (tries: number) => {
      const el = this.domOf(id);
      if (el) el.focus({ preventScroll: true });
      else if (tries > 0) requestAnimationFrame(() => go(tries - 1));
    };
    go(5);
  }

  focusElement = (id: string) => {
    if (!this.view.has(id)) return false;
    this.select([id]);
    this.bringIntoView(id, true);
    this.focusDom(id);
    return true;
  };

  /** The outline's Enter: selects and shows the element, and leaves focus in the tree (8.9). */
  showElement = (id: string) => {
    if (!this.view.has(id)) return false;
    this.select([id]);
    this.bringIntoView(id, true);
    return true;
  };

  focusCanvas = () => this.root?.focus({ preventScroll: true });

  /** What the URL hash names (8.3): `#el=<id>` centres and selects that element, `#frame=<key>` fits that frame. */
  openHash = () => {
    const hash = hashTarget(window.location.hash);
    if (!hash) return;
    const el = this.view.get(hash.id);
    if (!el || (hash.kind === "frame" && el.kind !== "frame")) this.host.toast("That element is no longer on this canvas.");
    else if (hash.kind === "el") this.focusElement(el.id);
    else this.reveal([el.id]);
  };

  /** Goes to one unseen element without selecting it. The tracker then takes it as seen after the dwell, at whatever zoom the fit gave. */
  showUnseen = (id: string) => {
    if (!this.view.has(id)) return false;
    this.seen.pointAt(id);
    this.bringIntoView(id, true);
    // React Flow pans by itself to a node that takes the focus while it is off screen, which would stop this move half way. Focus follows once the view has arrived.
    setTimeout(() => this.focusDom(id), reducedMotion() ? 30 : 220);
    return true;
  };

  markAllSeen = () => this.seen.markAll();

  dismissArrival = () => this.set({ arrival: null });

  /** Moves the view by screen pixels: the arrow keys with nothing selected. */
  pan(dx: number, dy: number) {
    const v = this.rf?.getViewport();
    if (v) this.setView({ x: v.x - dx, y: v.y - dy, zoom: v.zoom }, false);
  }

  /** A point of the screen in canvas coordinates: on the grid when snapping is on, or with `exact` just where it is. */
  canvasPoint(client: Point, exact = false): Point {
    return this.rf?.screenToFlowPosition(client, exact ? { snapToGrid: false } : undefined) ?? client;
  }

  private viewCentre(): Point {
    const rect = this.root?.getBoundingClientRect();
    return rect ? this.canvasPoint({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }) : { x: 0, y: 0 };
  }

  // ── Selection ──────────────────────────────────────────────────────────────

  select(ids: Iterable<string>, opts: { add?: boolean; toggle?: boolean } = {}) {
    const want = new Set(ids);
    const next = (id: string, was: boolean | undefined) => (opts.toggle ? (want.has(id) ? !was : !!was) : opts.add ? !!was || want.has(id) : want.has(id));
    let changed = false;
    this.nodes = this.nodes.map((n) => {
      const selected = next(n.id, n.selected);
      if (selected === !!n.selected) return n;
      changed = true;
      return { ...n, selected };
    });
    this.edges = this.edges.map((e) => {
      const selected = next(e.id, e.selected);
      if (selected === !!e.selected) return e;
      changed = true;
      return { ...e, selected };
    });
    this.flow?.endBoxSelection();
    if (changed) this.set({ nodes: this.nodes, edges: this.edges, selected: this.selectedIds() });
  }

  clearSelection = () => this.select([]);

  /** Cmd/Ctrl+A: everything in the frame of the selection, or everything (8.6). */
  selectAll() {
    const elements = this.view;
    const first = this.snap.selected.map((id) => elements.get(id)).find((el) => el !== undefined);
    const frame = !first ? null : first.kind === "frame" ? first.id : first.frame;
    this.select([...elements.values()].filter((el) => frame === null || (el.frame === frame && el.kind !== "frame")).map((el) => el.id));
  }

  /** The selection without the children of selected frames, and without what this person may not change. */
  private movable(): CanvasElement[] {
    const view = this.view;
    return selectionRoots(view, this.snap.selected)
      .map((id) => view.get(id)!)
      .filter((el) => el.kind !== "connector" && !isFixed(el, view, this.guest));
  }

  // ── Tools and creating things (8.5) ────────────────────────────────────────

  setTool(tool: Tool, opts: { sticky?: boolean; shape?: ShapeName } = {}) {
    this.sticky = !!opts.sticky;
    this.set({ tool, connecting: null, ...(opts.shape ? { shape: opts.shape } : {}) });
  }

  private toolDone() {
    if (!this.sticky && this.snap.tool !== "select") this.set({ tool: "select" });
  }

  openImagePicker = () => this.picker?.();
  openDialog = (dialog: EditorDialog | null) => this.set({ dialog, menu: null });
  closeDialog = () => this.set({ dialog: null });
  openMenu = (menu: EditorMenu | null) => {
    if (menu && !this.snap.menu) this.menuOpener = document.activeElement;
    this.set({ menu });
  };

  /** Focus after the context menu closed: back to where it was opened from, else to the selection, else to the canvas. */
  focusAfterMenu() {
    const opener = this.menuOpener;
    this.menuOpener = null;
    const id = this.snap.selected[0];
    if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    else if (id !== undefined) this.focusOn(id);
    else this.focusCanvas();
  }

  private frameTitle(): string {
    let n = 0;
    for (const el of this.view.values()) if (el.kind === "frame") n++;
    return `Frame ${n + 1}`;
  }

  private propsFor(kind: "frame" | "note" | "shape"): Record<string, unknown> {
    if (kind === "frame") return { title: this.frameTitle() };
    if (kind === "shape") return this.snap.shape === "rect" ? {} : { shape: this.snap.shape };
    return {};
  }

  private defaultSize(kind: "frame" | "note" | "shape"): Size {
    return kind === "shape" ? DEFAULT_SHAPE_SIZE[this.snap.shape] : DEFAULT_SIZE[kind];
  }

  private created(id: string, kind: "frame" | "note" | "shape") {
    this.toolDone();
    this.bringIntoView(id);
    // The text field takes the focus. Without one, the new element does.
    if (!this.beginEdit(id, kind === "frame")) this.focusDom(id);
    this.host.say(`Added a ${kind}`);
  }

  /** A click or a drag with the Frame, Note or Shape tool. `box` is in canvas coordinates. Null sizes mean a click. */
  createAt(kind: "frame" | "note" | "shape", at: Point, drawn: Size | null) {
    const def = this.defaultSize(kind);
    const min = MIN_SIZE[kind];
    // A drag draws the size. For a note it draws the width alone.
    const size = !drawn ? def : kind === "note" ? { w: Math.max(min.w, snapUp(drawn.w)), h: def.h } : { w: Math.max(min.w, snapUp(drawn.w)), h: Math.max(min.h, snapUp(drawn.h)) };
    const id = generateId(kind);
    const place = kind === "frame" ? { x: snapUp(at.x), y: snapUp(at.y) } : placeIn(this.view, { ...at, ...size }, { guest: this.guest });
    const op: SetOp = { op: "set", id, kind, ...place, ...size, ...this.propsFor(kind) };
    if (this.act([op], { label: `add ${kind}`, select: [id] })) this.created(id, kind);
  }

  /** Enter with a tool armed (8.5): one element of default size, in the selected frame or at the centre of the view. */
  placeArmed() {
    const tool = this.snap.tool;
    if (tool !== "frame" && tool !== "note" && tool !== "shape") return false;
    const view = this.view;
    const id = generateId(tool);
    const op: SetOp = { op: "set", id, kind: tool, ...this.propsFor(tool) };
    if (tool !== "frame") {
      const first = this.snap.selected.map((s) => view.get(s)).find((el) => el !== undefined);
      const frame = !first ? null : first.kind === "frame" ? first.id : first.frame;
      const target = frame === null ? undefined : view.get(frame);
      if (target && !(this.guest && target.locked)) op.frame = frame;
      else {
        const size = this.defaultSize(tool);
        const c = this.viewCentre();
        Object.assign(op, { frame: null, x: snapUp(c.x - size.w / 2), y: snapUp(c.y - size.h / 2) });
      }
    }
    if (this.act([op], { label: `add ${tool}`, select: [id] })) this.created(id, tool);
    return true;
  }

  /** Save of the chart dialog. */
  createChart(chart: ChartProps) {
    const id = generateId("chart");
    const size = DEFAULT_SIZE.chart;
    const c = this.viewCentre();
    const op: SetOp = { op: "set", id, kind: "chart", ...this.placeNew({ x: c.x - size.w / 2, y: c.y - size.h / 2, ...size }), ...size, ...chart };
    if (this.act([op], { label: "add chart", select: [id], say: "Added a chart" })) this.focusDom(id);
    this.set({ dialog: null });
  }

  /** Save of the compare dialog: two stored images become one comparison. */
  createCompare(fields: { title: string; note: string; before: CompareSide; after: CompareSide; size: Size }) {
    const id = generateId("compare");
    const c = this.viewCentre();
    const { size, title, note, before, after } = fields;
    const op: SetOp = {
      op: "set",
      id,
      kind: "compare",
      ...this.placeNew({ x: c.x - size.w / 2, y: c.y - size.h / 2, ...size }),
      ...size,
      before,
      after,
      ...(title ? { title } : {}),
      ...(note ? { note } : {}),
    };
    if (this.act([op], { label: "add comparison", select: [id], say: "Added a comparison" })) this.focusDom(id);
    this.set({ dialog: null });
  }

  /** The frame under the centre of a new box, and its place there (8.5). */
  private placeNew(box: Box): { frame: string | null; x: number; y: number } {
    return placeIn(this.view, box, { guest: this.guest });
  }

  /** The transport's upload, for the compare dialog. Owner page only: a guest upload always creates an image element. */
  uploadAsset = async (file: File) => {
    const ready = await prepareImage(file, this.guest);
    return this.transport.upload(ready, { id: generateId("image"), alt: nameWithoutExtension(file.name), frame: null, x: 0, y: 0 });
  };

  // ── Connectors (8.5) ───────────────────────────────────────────────────────

  /** The element a connector can end on at this point: the topmost box, or a frame by its title bar or border. */
  targetAt(p: Point): string | null {
    const boxes = nodeBoxes(this.nodes);
    let best: CanvasNode | null = null;
    for (const n of this.nodes) {
      const b = boxes.get(n.id)!;
      if (n.type === "frame" || p.x < b.x || p.x > b.x + b.w || p.y < b.y || p.y > b.y + b.h) continue;
      if (!best || (n.zIndex ?? 0) >= (best.zIndex ?? 0)) best = n;
    }
    if (best) return best.id;
    const grip = 8 / this.snap.zoom;
    for (const n of [...this.nodes].reverse()) {
      if (n.type !== "frame") continue;
      const b = boxes.get(n.id)!;
      const within = p.x >= b.x - grip && p.x <= b.x + b.w + grip && p.y >= b.y - grip && p.y <= b.y + b.h + grip;
      const body = p.x > b.x + grip && p.x < b.x + b.w - grip && p.y > b.y + FRAME_HEADER && p.y < b.y + b.h - grip;
      if (within && !body) return n.id;
    }
    return null;
  }

  startConnect(from: string, reattach?: Connecting["reattach"]) {
    this.set({ connecting: { from, reattach, at: null, over: null }, menu: null });
  }

  moveConnect(p: Point) {
    const c = this.snap.connecting;
    if (!c) return;
    const over = this.targetAt(p);
    this.set({ connecting: { ...c, at: p, over: over === c.from ? null : over } });
  }

  cancelConnect = () => {
    if (this.snap.connecting) this.set({ connecting: null });
  };

  /** Ends the gesture on `target`, or on nothing. */
  finishConnect(target: string | null) {
    const c = this.snap.connecting;
    if (!c) return;
    this.set({ connecting: null });
    if (target === null || target === c.from) return;
    if (c.reattach) this.reattach(c.reattach.id, c.reattach.end, target);
    else this.connect(c.from, target);
    this.toolDone();
  }

  connect(from: string, to: string) {
    const view = this.view;
    if (from === to || !view.has(from) || !view.has(to)) return;
    for (const el of view.values()) {
      if (el.kind !== "connector" || el.from !== from || el.to !== to) continue;
      this.select([el.id]);
      this.host.toast("These two are already connected");
      return;
    }
    const id = generateId("connector");
    if (this.act([{ op: "set", id, kind: "connector", from, to }], { label: "connect", select: [id], say: "Connected" })) this.focusDom(id);
  }

  private reattach(id: string, end: "from" | "to", target: string) {
    const el = this.view.get(id);
    if (!el || el.kind !== "connector" || el[end] === target) return;
    // The element at the other end is no target.
    if ((end === "from" ? el.to : el.from) === target) return;
    this.act([{ op: "set", id, [end]: target }], { label: "connect" });
  }

  // ── Text (8.6) ─────────────────────────────────────────────────────────────

  /** The text an element edits in place, or null for a kind without one. */
  private textFieldOf(el: CanvasElement): TextField | null {
    return el.kind === "note" ? "text" : el.kind === "shape" || el.kind === "connector" ? "label" : el.kind === "frame" ? "title" : null;
  }

  beginEdit(id: string, preset = false): boolean {
    const sync = this.sync;
    const el = this.view.get(id);
    const field = el ? this.textFieldOf(el) : null;
    if (!sync || !el || !field || (this.guest && isFixed(el, this.view, true))) return false;
    this.flushBurst();
    const initial = ((el as unknown as Record<string, unknown>)[field] as string | undefined) ?? "";
    this.textCommit = beginText(sync, id, field);
    this.sync = hold(sync, [id]);
    this.draft = initial;
    this.set({ editing: { id, field, initial, preset }, menu: null });
    return true;
  }

  /** What is in the field right now, so a removal by someone else can keep it. */
  setDraft(text: string) {
    this.draft = text;
  }

  /** `height` is the rendered height of a note's new text, measured by its editor. */
  commitEdit(text: string, height?: number) {
    const editing = this.snap.editing;
    const sync = this.sync;
    if (!editing || !sync) return;
    this.sync = release(sync, [editing.id]);
    this.set({ editing: null });
    const view = viewOf(this.sync);
    const el = view.get(editing.id);
    const value = text.trim();
    if (!el || value === editing.initial.trim()) return this.refresh();
    if (editing.field === "title" && !value) return this.refresh();
    const op: SetOp = { op: "set", id: editing.id, [editing.field]: value };
    const ops: CanvasOp[] = [op];
    if (el.kind === "note" && height !== undefined && !el.locked) {
      const h = Math.min(NOTE_MAX_H, Math.max(el.h, Math.ceil(height)));
      op.h = h;
      // In a column frame the notes below move down by what this one grew (8.16).
      const frame = el.frame === null ? undefined : view.get(el.frame);
      const grew = h - el.h;
      if (grew > 0 && frame?.kind === "frame" && (frame.layout ?? "column") === "column") {
        const below = [...view.values()].filter((s) => s.frame === el.frame && s.id !== el.id && s.kind !== "connector" && s.y >= el.y + el.h && !s.locked);
        const grown = { x: el.x, y: el.y, w: el.w, h };
        if (below.some((s) => intersects(grown, s))) for (const s of below) ops.push({ op: "set", id: s.id, frame: s.frame, x: s.x, y: s.y + grew });
      }
    }
    const commit = this.textCommit ?? undefined;
    this.textCommit = null;
    this.act(ops, { label: "text", text: commit });
  }

  /** Enter, F2 or a double click on an element (8.6): edit its text, open its picture, or go to a chart's data. */
  activate(id: string) {
    const el = this.view.get(id);
    if (!el) return;
    if (el.kind === "image") this.set({ dialog: { kind: "lightbox", id }, menu: null });
    else if (el.kind === "compare") this.set({ dialog: { kind: "compareView", id }, menu: null });
    else if (el.kind === "chart") {
      this.select([id]);
      this.focusField("data");
    } else this.beginEdit(id);
  }

  cancelEdit = () => {
    const editing = this.snap.editing;
    if (!editing || !this.sync) return;
    this.sync = release(this.sync, [editing.id]);
    this.textCommit = null;
    this.refresh({ editing: null });
    this.focusDom(editing.id);
  };

  // ── Actions on the selection ───────────────────────────────────────────────

  /** Changes fields of elements: the inspector's route. With a `mergeKey` the changes join one undo step until `sealStep`. */
  patch(ids: readonly string[], fields: Record<string, unknown>, opts: { label?: string; mergeKey?: string } = {}) {
    const view = this.view;
    const ops = ids.filter((id) => view.has(id)).map((id): SetOp => ({ op: "set", id, ...fields }));
    return this.act(ops, { label: opts.label ?? "change", mergeKey: opts.mergeKey });
  }

  removeSelection = () => this.remove(this.snap.selected);

  remove(ids: readonly string[]) {
    const view = this.view;
    const removal = removalOf(view, ids, { guest: this.guest });
    const kept = keptText(removal.kept);
    if (removal.ops.length && this.act(removal.ops, { label: "delete" })) {
      const text = removalText(removal, view);
      if (text) this.host.toast({ title: text, description: kept ?? undefined, action: { label: "Undo", onAction: this.undo } });
      else if (kept) this.host.toast(kept);
      this.host.say(`Removed ${count(removal.removed.length, "element")}`);
      this.focusCanvas();
    } else if (kept) this.host.toast(kept);
  }

  layer(to: "front" | "back") {
    const view = this.view;
    const boxes = this.snap.selected.map((id) => view.get(id)).filter((el): el is CanvasElement => el !== undefined && el.kind !== "connector");
    const free = boxes.filter((el) => !isFixed(el, view, this.guest));
    // A locked element keeps its layer, by key as by menu (5.11).
    const kept = keptText(boxes.length - free.length);
    if (kept) this.host.toast(kept);
    this.act(layerOps(view, free.map((el) => el.id), to), { label: to === "front" ? "bring to front" : "send to back", say: to === "front" ? "Brought to front" : "Sent to back" });
  }

  setLocked(locked: boolean) {
    if (this.guest) return;
    const view = this.view;
    const ops = this.snap.selected.filter((id) => view.get(id)?.locked === !locked).map((id): SetOp => ({ op: "set", id, locked }));
    this.act(ops, { label: locked ? "lock" : "unlock", say: locked ? "Locked" : "Unlocked" });
  }

  /** "Move to frame": null makes the elements loose. They keep their place on the screen (8.6). */
  moveToFrame(ids: readonly string[], frame: string | null) {
    const view = this.view;
    const ops = ids
      .filter((id) => !isFixed(view.get(id) ?? ({ locked: true } as CanvasElement), view, this.guest))
      .map((id) => reframeOp(view, id, frame))
      .filter((op): op is SetOp => op !== null);
    this.act(ops, { label: "move to frame", say: frame === null ? "Moved out of its frame" : "Moved to the frame" });
    this.set({ dialog: null });
  }

  /** "Lay out again" for one frame, or "Tidy frames" without one. */
  layout(frame?: string) {
    const action = this.nextAction;
    // What it moved is known only from the answer, so that is when it is announced.
    if (this.act([frame === undefined ? { op: "layout" } : { op: "layout", frame }], { label: frame === undefined ? "tidy frames" : "lay out" }))
      this.layouts.set(action, frame === undefined ? "Frames tidied" : "Laid out again");
  }

  swapCompare(id: string) {
    const el = this.view.get(id);
    if (el?.kind !== "compare") return;
    this.act([{ op: "set", id, before: el.after, after: el.before }], { label: "swap", say: "Swapped before and after" });
  }

  /** The two selected images, the one further left then higher first, when exactly two are selected. */
  comparePair(): [ImageElement, ImageElement] | null {
    const view = this.view;
    const picked = this.snap.selected.map((id) => view.get(id));
    if (picked.length !== 2 || !picked.every((el): el is ImageElement => el?.kind === "image")) return null;
    const [a, b] = picked.map((el) => ({ el, box: absoluteBox(el, view) })).sort((p, q) => p.box.x - q.box.x || p.box.y - q.box.y);
    return [a.el, b.el];
  }

  /** "Make comparison" (8.5): a compare from two images, which are removed, in one batch. */
  makeComparison() {
    const pair = this.comparePair();
    const view = this.view;
    if (!pair || pair.some((el) => isFixed(el, view, this.guest))) return;
    const [before, after] = pair;
    const id = generateId("compare");
    const ops: CanvasOp[] = [
      { op: "set", id, kind: "compare", frame: before.frame, x: before.x, y: before.y, before: { asset: before.asset, alt: before.alt }, after: { asset: after.asset, alt: after.alt } },
      { op: "remove", ids: [before.id, after.id] },
    ];
    if (this.act(ops, { label: "make comparison", select: [id], say: "Made a comparison" })) this.focusDom(id);
  }

  putBack = (id: string) => {
    const sync = this.sync;
    const notice = sync?.notices.find((n) => n.id === id);
    if (!sync || !notice) return;
    const view = viewOf(sync);
    const action = this.nextAction++;
    const step = stepFor(view, { id: action, ops: recreateOps(notice.elements, view, { guest: this.guest }) }, { guest: this.guest, label: "put back" });
    const out = putBack(sync, id, action, Date.now(), { guest: this.guest });
    this.sync = out.state;
    this.handle(out.effects);
    if (out.accepted) this.stacks = record(this.stacks, step);
    this.refresh();
    if (out.accepted) {
      this.select([id]);
      this.host.say("Put back");
    }
    this.pump();
  };

  dismissNotice = (id: string) => {
    if (!this.sync) return;
    this.sync = dismissNotice(this.sync, id);
    this.refresh();
  };

  dismissLostTexts = () => this.set({ lostTexts: [] });
  setSeveral = (several: boolean) => {
    this.flow?.setMultiSelect(several);
    this.set({ several, menu: null });
  };
  showInspector = () => this.host.showInspector();
  requestExport = (ask: ExportAsk) => this.host.exportRequest(ask);
  requestAsk = () => this.host.askRequest();
  announce = (text: string) => this.host.say(text);
  backToContent = () => this.fitAll();

  /** Opens the inspector on one of its fields: a chart's data, an image's description. */
  focusField(name: string) {
    this.host.showInspector();
    this.set({ focusField: { name, n: ++this.focusCount } });
  }

  /** True when the image's description is still the file name it came with, or says too little (10.6). */
  weakAlt(el: ImageElement): boolean {
    const started = this.fileAlts.get(el.id);
    return started !== undefined ? el.alt === started : el.alt.trim().length < ALT_MIN;
  }

  async copyLinkTo(id: string) {
    const url = `${window.location.origin}${window.location.pathname}${window.location.search}#el=${encodeURIComponent(id)}`;
    try {
      await navigator.clipboard.writeText(url);
      this.host.toast({ title: "Link copied", tone: "success" });
      this.host.say("Link copied");
    } catch {
      this.host.toast({ title: "Copy this link", description: url, durationMs: 15000 });
    }
  }

  // ── Keys that repeat (8.12) ────────────────────────────────────────────────

  /** One arrow key press: the selection moves on screen now and is saved 400 ms after the last press, as one op and one step. */
  nudge(dx: number, dy: number, resize: boolean): boolean {
    if (!this.sync) return false;
    const kind = resize ? "resize" : "move";
    const targets = this.burst?.kind === kind ? this.burst.ids : this.movable().map((el) => el.id);
    if (!targets.length) return false;
    if (this.burst && this.burst.kind !== kind) this.flushBurst();
    if (!this.burst) this.sync = hold(this.sync, targets);
    else clearTimeout(this.burst.timer);
    const ids = new Set(targets);
    const view = this.view;
    this.nodes = this.nodes.map((n) => {
      if (!ids.has(n.id)) return n;
      if (resize) {
        const min = minSizeOf(view, n.id);
        return { ...n, width: Math.max(min.w, (n.width ?? 0) + dx), height: Math.max(min.h, (n.height ?? 0) + dy) };
      }
      const next = { x: n.position.x + dx, y: n.position.y + dy };
      return { ...n, position: n.parentId !== undefined && !this.freeKey ? clampToFrame(next) : next };
    });
    this.burst = { kind, ids: targets, timer: setTimeout(() => this.flushBurst(), BURST_MS) };
    this.set({ nodes: this.nodes });
    return true;
  }

  private flushBurst() {
    const burst = this.burst;
    if (!burst || !this.sync) return;
    clearTimeout(burst.timer);
    this.burst = null;
    const at = new Map(this.nodes.map((n) => [n.id, n]));
    const held = viewOf(this.sync);
    this.sync = release(this.sync, burst.ids);
    const view = viewOf(this.sync);
    let ops: SetOp[];
    if (burst.kind === "move") {
      const lead = at.get(burst.ids[0]);
      ops = lead ? moveOps(view, { id: lead.id, ...rebased(held, view, lead.id, lead.position) }, burst.ids, { snap: false, guest: this.guest, start: startOf(held, lead.id) }) : [];
    } else {
      ops = burst.ids
        .map((id) => {
          const n = at.get(id);
          return n ? resizeOp(view, id, { ...rebased(held, view, id, n.position), w: n.width ?? 0, h: n.height ?? 0 }, { snap: false }) : null;
        })
        .filter((op): op is SetOp => op !== null);
    }
    if (!this.act(ops, { label: burst.kind })) this.refresh();
    else if (burst.kind === "move") this.sayMoved(burst.ids[0]);
    else this.sayResized(burst.ids[0]);
  }

  private modifier(e: KeyboardEvent | null) {
    const free = !!e && (e.metaKey || e.ctrlKey);
    const snap = !(e && e.altKey);
    const shift = !!e && e.shiftKey;
    // Space is the pan key wherever it is not a key of its own: a text field types it, a button takes it as a press.
    let panning = !!e && this.snap.panning;
    if (e?.code === "Space") {
      const target = e.target instanceof Element ? e.target : null;
      const taken = target?.closest('input, textarea, select, button, a[href], summary, dialog, [contenteditable="true"], [role="menu"]') != null;
      const here = !target || target === document.body || this.root?.contains(target) === true;
      panning = e.type === "keydown" && !taken && here && !this.snap.editing;
    }
    if (e?.key === "Escape" && e.type === "keydown" && this.cancelDrag()) e.stopPropagation();
    if (snap !== this.snap.snap || shift !== this.snap.shift || panning !== this.snap.panning) this.set({ snap, shift, panning });
    if (free === this.freeKey) return;
    this.freeKey = free;
    // Only the selection can be dragged out, so only then are the nodes drawn again.
    if (this.sync && (this.snap.selected.length || this.drag)) this.refresh();
  }

  // ── Copy and paste (8.6) ───────────────────────────────────────────────────

  /** The selection as clipboard text, or null when nothing can be copied. */
  copyText(): string | null {
    const clip = clipOf(this.view, this.snap.selected, this.source);
    if (!clip) return null;
    const text = JSON.stringify(clip);
    this.lastClip = { clip, text, pastes: 0 };
    return text;
  }

  async copy() {
    const text = this.copyText();
    if (text === null) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // The copy stays in this tab, and Paste from the menu uses it.
    }
    this.host.say("Copied");
  }

  async cut() {
    if (this.copyText() === null) return;
    await this.copy();
    this.removeSelection();
  }

  duplicate() {
    const clip = clipOf(this.view, this.snap.selected, this.source);
    if (clip) this.pasteClip(clip, { x: PASTE_STEP, y: PASTE_STEP }, "duplicate");
  }

  /** Paste from the menu, which may read the clipboard only when the browser allows it. */
  async pasteFromMenu() {
    let text: string | null = null;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // Refused: fall back to the last copy made in this tab.
    }
    if (text !== null && this.pasteText(text)) return;
    if (this.lastClip) this.pasteTaken(this.lastClip.clip, this.lastClip.text);
    else this.host.toast(`Press ${isMac() ? "Cmd" : "Ctrl"}+V to paste`);
  }

  /** A paste event outside a text field: Taskhub elements first, then image files, then plain text (8.6). */
  pasteData(data: DataTransfer): boolean {
    const text = data.getData("text/plain");
    const clip = text ? parseClip(text) : null;
    if (clip) {
      this.pasteTaken(clip, text);
      return true;
    }
    const files = [...data.files].filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg|heic|heif|avif|bmp|tiff?)$/i.test(f.name));
    if (files.length) {
      void this.addImages(files, null);
      return true;
    }
    return text ? this.pasteText(text) : false;
  }

  private pasteText(text: string): boolean {
    const clip = parseClip(text);
    if (clip) {
      this.pasteTaken(clip, text);
      return true;
    }
    const value = text.trim();
    if (!value) return false;
    const cutAt = value.length > MAX_NOTE_TEXT;
    const size = DEFAULT_SIZE.note;
    const c = this.viewCentre();
    const id = generateId("note");
    const kept = value.slice(0, MAX_NOTE_TEXT);
    // A note made by hand is never taller than 800 px: past that it clips and shows "More" (8.16).
    const h = Math.min(NOTE_MAX_H, estimateNoteHeight(kept, size.w));
    const op: SetOp = { op: "set", id, kind: "note", ...this.placeNew({ x: c.x - size.w / 2, y: c.y - h / 2, w: size.w, h }), w: size.w, h, text: kept };
    this.act([op], { label: "paste", select: [id], say: "Pasted a note" });
    if (cutAt) this.host.toast(`The text was cut at ${MAX_NOTE_TEXT.toLocaleString("en-US")} characters, the most a note holds.`);
    return true;
  }

  /** A clip from the clipboard: beside its originals when they are in view on this canvas, otherwise centred, and 24 px further with each repeat. */
  private pasteTaken(clip: Clip, text: string) {
    if (this.lastClip?.text !== text) this.lastClip = { clip, text, pastes: 0 };
    const n = ++this.lastClip.pastes;
    const bounds = clipBounds(clip);
    const visible = this.visible();
    const here = clip.source === this.source && bounds && visible && intersects(bounds, visible);
    let shift = { x: PASTE_STEP * n, y: PASTE_STEP * n };
    if (!here && bounds) {
      const c = this.viewCentre();
      shift = { x: Math.round(c.x - bounds.x - bounds.w / 2) + PASTE_STEP * (n - 1), y: Math.round(c.y - bounds.y - bounds.h / 2) + PASTE_STEP * (n - 1) };
    }
    this.pasteClip(clip, shift, "paste");
  }

  private pasteClip(clip: Clip, shift: Point, label: "paste" | "duplicate") {
    const paste = pasteOps(clip, this.view, shift, { guest: this.guest });
    const foreign = clip.source !== this.source;
    // On an edit link an image pastes only inside its own canvas.
    if (foreign && this.guest && paste.images) {
      this.host.toast(`${count(paste.images, "image")} could not be pasted here.`);
      const kept = new Set(paste.withoutImages.map((op) => op.id));
      const ids = paste.ids.filter((id) => kept.has(id));
      if (this.act(paste.withoutImages, { label, select: ids, say: "Pasted" }) && ids.length) this.focusDom(ids[0]);
      return;
    }
    const action = this.nextAction;
    if (!this.act(paste.ops, { label, select: paste.ids, say: label === "paste" ? "Pasted" : "Duplicated" })) return;
    // The copy takes the focus with the selection, so Enter and F2 act on it and not on the original.
    if (paste.ids.length) this.focusDom(paste.ids[0]);
    if (foreign && paste.images) {
      const kept = new Set(paste.withoutImages.map((op) => op.id));
      this.pasteRetry.set(action, { ops: paste.withoutImages, images: paste.images, ids: paste.ids.filter((id) => kept.has(id)) });
    }
  }

  // ── Images (8.5) ───────────────────────────────────────────────────────────

  /**
   * Images from the picker, a paste or a drop. `at` is the drop point in canvas coordinates, or null
   * for the centre of the view. Each file shows at once at its final place, and the canvas is written
   * only when its upload has succeeded.
   */
  async addImages(files: readonly File[], at: Point | null) {
    const good: File[] = [];
    for (const file of files) {
      const problem = imageProblem(file, this.guest);
      if (problem) this.host.toast({ title: problem, tone: "error" });
      else good.push(file);
    }
    if (!good.length) return;
    const sizes = await Promise.all(good.map(async (file) => imageDefaultSize(await pixelSizeOf(file))));
    const start = at ?? this.viewCentre();
    const origin = at ? start : { x: start.x - sizes[0].w / 2, y: start.y - sizes[0].h / 2 };
    const places = rowPlaces(origin, sizes);
    const made: Upload[] = good.map((file, i) => {
      const key = this.uploadKey++;
      const box = { ...places[i], w: sizes[i].w, h: sizes[i].h };
      const place = this.placeNew(box);
      this.uploadFiles.set(key, { file, frame: place.frame, place: { x: place.x, y: place.y } });
      return { key, id: generateId("image"), name: file.name || "image", box: { ...box, x: snapUp(box.x), y: snapUp(box.y) }, status: "busy" };
    });
    this.set({ uploads: [...this.snap.uploads, ...made] });
    this.host.say(`Uploading ${count(made.length, "image")}`);
    const done = await Promise.all(made.map((u) => this.runUpload(u)));
    const ids = done.filter((id): id is string => id !== null);
    if (ids.length) {
      this.select(ids);
      this.focusCanvas();
      this.host.say(`Added ${count(ids.length, "image")}`);
    }
  }

  private async runUpload(upload: Upload): Promise<string | null> {
    const held = this.uploadFiles.get(upload.key);
    if (!held || !this.sync) return null;
    const alt = nameWithoutExtension(upload.name);
    const fail = (error: string) => {
      this.set({ uploads: this.snap.uploads.map((u) => (u.key === upload.key ? { ...u, status: "failed" as const, error } : u)) });
      return null;
    };
    try {
      if (this.guest && this.name && !this.name.answered && !this.awaitingName && this.name.askOnce()) this.awaitingName = true;
      await this.nameAnswered();
      const ready = await prepareImage(held.file, this.guest);
      const placement = { id: upload.id, alt, frame: held.frame, ...held.place };
      const result = await this.transport.upload(ready, placement);
      if (!this.sync) return null;
      this.fileAlts.set(upload.id, alt);
      if (result.response) {
        // An edit link's upload has made the element already: take it in, with an undo step of its own.
        this.sync = absorb(this.sync, result.response);
        const el = result.response.elements?.find((e) => e.id === upload.id);
        if (el) this.stacks = record(this.stacks, { parts: [{ action: this.nextAction++, undo: [{ op: "remove", ids: [upload.id] }], redo: [createOp(el, { guest: true })], grown: [] }], label: "add image" });
        this.finishUpload(upload.key);
        this.refresh();
        return upload.id;
      }
      const size = imageDefaultSize(result.width && result.height ? { width: result.width, height: result.height } : null);
      const op: SetOp = { op: "set", id: upload.id, kind: "image", asset: result.asset, alt, frame: held.frame, ...held.place, w: upload.box.w, h: upload.box.h, ...(size.fit ? { fit: size.fit } : {}) };
      this.finishUpload(upload.key);
      return this.act([op], { label: "add image" }) ? upload.id : null;
    } catch (e) {
      return fail(uploadProblem(e, this.guest));
    }
  }

  /** Resolves once the name dialog of an edit link has been answered, so the upload carries the name. */
  private nameAnswered(): Promise<void> {
    if (!this.awaitingName) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => (this.awaitingName && !this.stopped ? setTimeout(check, 150) : resolve());
      check();
    });
  }

  private finishUpload(key: number) {
    this.uploadFiles.delete(key);
    this.set({ uploads: this.snap.uploads.filter((u) => u.key !== key) });
  }

  retryUpload = (key: number) => {
    const upload = this.snap.uploads.find((u) => u.key === key);
    if (!upload) return;
    const busy: Upload = { ...upload, status: "busy", error: undefined };
    this.set({ uploads: this.snap.uploads.map((u) => (u.key === key ? busy : u)) });
    void this.runUpload(busy).then((id) => id && this.select([id]));
  };

  removeUpload = (key: number) => this.finishUpload(key);

  /** Replaces the picture of an image, or of one side of a comparison, with a new upload. Owner page only. */
  async replaceImage(id: string, file: File, side?: "before" | "after") {
    const problem = imageProblem(file, this.guest);
    if (problem) return this.host.toast({ title: problem, tone: "error" });
    try {
      const result = await this.uploadAsset(file);
      const el = this.view.get(id);
      if (el?.kind === "image") this.act([{ op: "set", id, asset: result.asset }], { label: "replace image", say: "Image replaced" });
      else if (el?.kind === "compare" && side) this.act([{ op: "set", id, [side]: { ...el[side], asset: result.asset } }], { label: "replace image", say: "Image replaced" });
    } catch (e) {
      this.host.toast({ title: uploadProblem(e, this.guest), tone: "error" });
    }
  }

  /** The image types the picker offers. SVG on the owner page only. */
  get accept(): string {
    return IMAGE_TYPES.filter((t) => !this.guest || t !== "image/svg+xml").join(",");
  }

  // ── Keyboard order (10.2) ──────────────────────────────────────────────────

  /** The id Tab, Home, End, Page Up or Page Down goes to from `current`, or null to leave the canvas. */
  nextFocus(current: string | null, move: "next" | "previous" | "first" | "last" | "nextFrame" | "previousFrame"): string | null {
    const view = this.view;
    const order = focusOrder(view).filter((id) => {
      const el = view.get(id)!;
      // A connector that lacks an end is not drawn.
      return el.kind !== "connector" || (view.has(el.from) && view.has(el.to));
    });
    if (!order.length) return null;
    if (move === "first") return order[0];
    if (move === "last") return order[order.length - 1];
    if (move === "next" || move === "previous") {
      const i = current === null ? -1 : order.indexOf(current);
      if (i === -1) return move === "next" ? order[0] : null;
      return order[i + (move === "next" ? 1 : -1)] ?? null;
    }
    const frames = frameOrder(view);
    if (!frames.length) return null;
    const el = current === null ? undefined : view.get(current);
    const own = !el ? null : el.kind === "frame" ? el.id : el.frame;
    const i = own === null ? -1 : frames.indexOf(own);
    if (i === -1) return move === "nextFrame" ? frames[0] : frames[frames.length - 1];
    return frames[clamp(i + (move === "nextFrame" ? 1 : -1), 0, frames.length - 1)];
  }

  /**
   * Tab past the last element (10.2): focus leaves the canvas for the first control after it on the
   * page, which is the inspector when that is open. With nothing after the canvas it starts again at
   * the top of the page, as Tab does at the end of a document.
   */
  leaveCanvas(): boolean {
    const root = this.root;
    if (!root) return false;
    const all = [...document.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')].filter(
      (el) => !root.contains(el) && el.getClientRects().length > 0 && el.closest("[inert]") === null,
    );
    const next = all.find((el) => (root.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) ?? all[0];
    next?.focus();
    return next !== undefined;
  }

  /** Moves focus to an element, bringing it into view first. */
  focusOn(id: string) {
    this.bringIntoView(id);
    this.focusDom(id);
  }
}

export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
