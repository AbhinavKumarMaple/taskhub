/**
 * What ops do to the elements, as the browser predicts it (docs/canvas/SPEC.md 5.3, 5.4 and 9.2). The
 * editor shows a change before the server confirms it, so this file mirrors the parts of the server's
 * `set` and `remove` that decide what is on screen: the field merge, the cascades of a removal, the
 * place and size of a new element, and frame fit. The server stays the authority: its answer replaces
 * whatever was predicted here.
 *
 * Pure functions over a `Map` keyed by id. Nothing is mutated: a changed element is a new object and
 * an unchanged one keeps its identity.
 */
import { textHeightOf } from "@/lib/canvas/estimate";
import type { Box, Point, Size } from "@/lib/canvas/geometry";
import {
  CHILD_GAP,
  DEFAULT_SHAPE_SIZE,
  DEFAULT_SIZE,
  FRAME_GAP,
  FRAME_HEADER,
  FRAME_PADDING,
  FRAME_ROW_WRAP,
  GRID,
  READING_ROW,
} from "@/lib/canvas/limits";
import {
  KIND_FIELDS,
  SERVER_FIELDS,
  type CanvasElement,
  type CanvasOp,
  type ElementKind,
  type FrameLayout,
  type RemoveOp,
  type SetOp,
  type ShapeName,
} from "@/lib/canvas/types";

export type Elements = ReadonlyMap<string, CanvasElement>;

/** Who and when, for the stamps of an element the browser made or changed before the server answered. */
export type Stamp = { actor: string; at: string };

type Loose = Record<string, unknown>;
const NOT_FIELDS = new Set<string>(["op", "id", "kind", ...SERVER_FIELDS]);
/** The column fields an op can set on anything but a connector, whose geometry and frame are derived. */
const GEOMETRY = ["frame", "x", "y", "w", "h", "z"] as const;

/** Deep equality of JSON values. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameValue((a as Loose)[k], (b as Loose)[k]));
}

/** A value with every string in it trimmed, as the server stores it (3.7). */
export function trimStrings<T>(value: T): T {
  if (typeof value === "string") return value.trim() as T;
  if (Array.isArray(value)) return value.map(trimStrings) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimStrings(v)])) as T;
}

/** The ids a `remove` op names, each once. */
export function removeIds(op: RemoveOp): string[] {
  return [...new Set([...(op.id === undefined ? [] : [op.id]), ...(op.ids ?? [])])];
}

/** Every id an op names: the element of a `set`, the ids of a `remove`, the frame of a `layout` or `graph`. */
export function opIds(op: CanvasOp): string[] {
  if (op.op === "set") return typeof op.id === "string" ? [op.id] : [];
  if (op.op === "remove") return removeIds(op);
  return op.frame === undefined ? [] : [op.frame];
}

/** The fields a `set` op sends, without `op`, `id`, `kind` and the stamps the server ignores. */
export function setFields(op: SetOp): string[] {
  return Object.keys(op).filter((k) => !NOT_FIELDS.has(k));
}

/** The children of a frame that have a box. Connectors are not among them. */
export function frameChildren(elements: Elements, frame: string): CanvasElement[] {
  const out: CanvasElement[] = [];
  for (const e of elements.values()) if (e.frame === frame && e.kind !== "connector" && e.kind !== "frame") out.push(e);
  return out;
}

/**
 * What a removal takes with it (5.3): the ids given, the children of each frame among them, and every
 * connector that loses an end. In that order, each id once, and only ids that are there.
 */
export function cascadeOf(elements: Elements, ids: Iterable<string>): string[] {
  const doomed = new Set<string>();
  for (const id of ids) if (elements.has(id)) doomed.add(id);
  for (const id of [...doomed]) {
    if (elements.get(id)!.kind !== "frame") continue;
    for (const e of elements.values()) if (e.frame === id && e.kind !== "connector") doomed.add(e.id);
  }
  for (const e of elements.values()) if (e.kind === "connector" && (doomed.has(e.from) || doomed.has(e.to))) doomed.add(e.id);
  return [...doomed];
}

// ── Frame fit (5.4) ──────────────────────────────────────────────────────────

/** The size a frame needs to hold these children with its padding, never smaller than `frame`. */
export function fitSize(frame: Size, children: readonly Box[]): Size {
  let { w, h } = frame;
  for (const c of children) {
    w = Math.max(w, c.x + c.w + FRAME_PADDING);
    h = Math.max(h, c.y + c.h + FRAME_PADDING);
  }
  return { w, h };
}

/** True when a frame of this size holds the children without growing. */
export function childrenFit(size: Size, children: readonly Box[]): boolean {
  const need = fitSize(size, children);
  return need.w === size.w && need.h === size.h;
}

/** A child's place held inside its frame: not left of it and not above the end of the title bar. */
export function clampToFrame(p: Point): Point {
  return { x: Math.max(0, p.x), y: Math.max(FRAME_HEADER, p.y) };
}

// ── Placement of an element that came without coordinates (5.5) ───────────────

const ceilGrid = (n: number) => Math.ceil(n / GRID) * GRID + 0;
const GRID_MIN_WIDTH = 960;

const byCreation = (a: CanvasElement, b: CanvasElement) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function placeFrame(frames: readonly Box[], size: Size): Point {
  if (!frames.length) return { x: 0, y: 0 };
  const newest = frames[frames.length - 1];
  const row = frames.filter((f) => f.y >= newest.y);
  const x = ceilGrid(Math.max(...row.map((f) => f.x + f.w)) + FRAME_GAP);
  if (x + size.w > FRAME_ROW_WRAP) return { x: 0, y: ceilGrid(Math.max(...frames.map((f) => f.y + f.h)) + FRAME_GAP) };
  return { x, y: ceilGrid(Math.min(...row.map((f) => f.y))) };
}

function placeChild(layout: FrameLayout, frame: Size, children: readonly Box[], size: Size): Point {
  const origin = { x: FRAME_PADDING, y: FRAME_HEADER + CHILD_GAP };
  if (!children.length) return origin;
  if (layout === "row") return { x: ceilGrid(Math.max(...children.map((c) => c.x + c.w)) + CHILD_GAP), y: origin.y };
  if (layout === "grid") {
    const lastTop = Math.max(...children.map((c) => c.y));
    const row = children.filter((c) => lastTop - c.y <= READING_ROW);
    const x = ceilGrid(Math.max(...row.map((c) => c.x + c.w)) + CHILD_GAP);
    if (x + size.w <= Math.max(frame.w, GRID_MIN_WIDTH) - FRAME_PADDING) return { x, y: ceilGrid(Math.min(...row.map((c) => c.y))) };
  }
  return { x: origin.x, y: ceilGrid(Math.max(...children.map((c) => c.y + c.h)) + CHILD_GAP) };
}

/** The elements that share a stacking order and a placement with `el`: its frame's children, or the frames and loose elements. */
function siblings(elements: Elements, el: { id: string; kind: ElementKind; frame: string | null }): CanvasElement[] {
  const top = el.kind === "frame" || el.frame === null;
  const out: CanvasElement[] = [];
  for (const e of elements.values()) {
    if (e.id === el.id || e.kind === "connector") continue;
    if (top ? e.kind === "frame" || e.frame === null : e.kind !== "frame" && e.frame === el.frame) out.push(e);
  }
  return out;
}

/**
 * Where the server puts an element that came without `x` and `y`: a frame beside the others, a child
 * by its frame's layout, a loose element under everything.
 */
export function placeNew(elements: Elements, el: { id: string; kind: ElementKind; frame: string | null; w: number; h: number }): Point {
  const others = siblings(elements, el);
  if (el.kind === "frame") return placeFrame(others.filter((e) => e.kind === "frame").sort(byCreation), el);
  const frame = el.frame === null ? undefined : elements.get(el.frame);
  if (frame?.kind === "frame") return placeChild(frame.layout ?? "column", frame, others, el);
  return others.length ? { x: 0, y: ceilGrid(Math.max(...others.map((b) => b.y + b.h)) + FRAME_GAP) } : { x: 0, y: 0 };
}

/** The `z` that puts an element above its siblings (5.4). */
export function topZ(elements: Elements, el: { id: string; kind: ElementKind; frame: string | null }): number {
  return Math.max(0, ...siblings(elements, el).map((e) => e.z)) + 1;
}

function defaultSize(kind: ElementKind, props: Loose): Size {
  if (kind === "shape") return DEFAULT_SHAPE_SIZE[(props.shape as ShapeName | undefined) ?? "rect"] ?? DEFAULT_SHAPE_SIZE.rect;
  if (kind === "connector") return { w: 0, h: 0 };
  return DEFAULT_SIZE[kind];
}

// ── Applying ops ─────────────────────────────────────────────────────────────

const whole = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : undefined);

function applySet(out: Map<string, CanvasElement>, op: SetOp, stamp: Stamp, moved: Set<string>, fit: Set<string>): void {
  if (typeof op.id !== "string") return;
  const stored = out.get(op.id);
  const kind = stored?.kind ?? op.kind;
  // An unknown id without a kind and a change of kind are both refused by the server.
  if (!kind || (stored && op.kind !== undefined && op.kind !== stored.kind)) return;

  const next: Loose = stored
    ? { ...stored }
    : { id: op.id, kind, frame: null, x: 0, y: 0, w: 0, h: 0, z: 0, locked: false, seq: 0, createdBy: stamp.actor, createdAt: stamp.at };
  for (const key of KIND_FIELDS[kind] as readonly string[]) {
    if (!Object.hasOwn(op, key)) continue;
    // `null` removes an optional field, so its default applies again.
    if (op[key] == null) delete next[key];
    else next[key] = trimStrings(op[key]);
  }
  if (typeof op.locked === "boolean") next.locked = op.locked;

  if (kind !== "connector") {
    const x = whole(op.x);
    const y = whole(op.y);
    const w = whole(op.w);
    const h = whole(op.h);
    const z = typeof op.z === "number" && Number.isFinite(op.z) ? op.z : undefined;
    const position = x !== undefined && y !== undefined ? { x, y } : null;
    const textChanged = (kind === "note" && next.text !== (stored as Loose | undefined)?.text) || (kind === "shape" && next.label !== (stored as Loose | undefined)?.label);

    let reframed = false;
    if (kind !== "frame" && Object.hasOwn(op, "frame")) {
      // A frame that is not there is refused by the server, so the element stays where it is.
      const target = op.frame === null ? null : typeof op.frame === "string" && out.get(op.frame)?.kind === "frame" ? op.frame : undefined;
      if (target !== undefined && target !== next.frame) {
        next.frame = target;
        reframed = true;
      }
    }
    if (!stored) {
      const size = defaultSize(kind, next);
      next.w = w ?? size.w;
      next.h = h ?? Math.max(size.h, textHeightOf(kind, next, next.w as number) ?? 0);
    } else {
      if (w !== undefined) next.w = w;
      if (h !== undefined) next.h = h;
      // The server raises the height to the text and never lowers it. A locked element keeps its size.
      else if (textChanged && !next.locked) next.h = Math.max(next.h as number, textHeightOf(kind, next, next.w as number) ?? 0);
    }
    const placed = next as { id: string; kind: ElementKind; frame: string | null; w: number; h: number };
    if (z !== undefined) next.z = z;
    else if (!stored || reframed) next.z = topZ(out, placed);
    if (position) Object.assign(next, position);
    else if (!stored || reframed) Object.assign(next, placeNew(out, placed));

    const changed = !stored || GEOMETRY.some((k) => next[k] !== (stored as Loose)[k]);
    if (changed) {
      moved.add(op.id);
      if (typeof next.frame === "string") fit.add(next.frame);
      if (kind === "frame" && (w !== undefined || h !== undefined)) fit.add(op.id);
    }
  }

  if (stored && Object.keys(next).length === Object.keys(stored).length && Object.keys(next).every((k) => sameValue(next[k], (stored as Loose)[k]))) return;
  next.updatedBy = stamp.actor;
  next.updatedAt = stamp.at;
  out.set(op.id, next as CanvasElement);
}

/** A connector's `frame` is derived (5.6): the frame of its `from`, or `from` itself when that is a frame. */
function deriveConnectorFrames(out: Map<string, CanvasElement>): void {
  for (const e of out.values()) {
    if (e.kind !== "connector") continue;
    const from = out.get(e.from);
    const frame = !from ? e.frame : from.kind === "frame" ? from.id : from.frame;
    if (frame !== e.frame) out.set(e.id, { ...e, frame });
  }
}

/**
 * Frame shift (5.4): a frame grew by `d` along `axis`, so every frame that starts at or past its old
 * far edge and overlaps it on the other axis moves by `d`, and so on from each moved frame. Locked frames stay.
 */
function shiftNeighbours(out: Map<string, CanvasElement>, source: string, old: Box, d: number, axis: "x" | "y"): void {
  const seen = new Set([source]);
  const queue: Box[] = [old];
  for (let s = queue.shift(); s; s = queue.shift()) {
    for (const f of [...out.values()]) {
      if (f.kind !== "frame" || seen.has(f.id) || f.locked) continue;
      const past = axis === "x" ? f.x >= s.x + s.w : f.y >= s.y + s.h;
      const beside = axis === "x" ? f.y < s.y + s.h && f.y + f.h > s.y : f.x < s.x + s.w && f.x + f.w > s.x;
      if (!past || !beside) continue;
      seen.add(f.id);
      queue.push({ x: f.x, y: f.y, w: f.w, h: f.h });
      out.set(f.id, { ...f, [axis]: f[axis] + d });
    }
  }
}

function fitFrames(out: Map<string, CanvasElement>, fit: ReadonlySet<string>, moved: ReadonlySet<string>, shift: boolean): void {
  const grown: { id: string; old: Box; dw: number; dh: number }[] = [];
  for (const key of fit) {
    const frame = out.get(key);
    if (frame?.kind !== "frame") continue;
    const children = frameChildren(out, key).map((c) => {
      if (!moved.has(c.id) || (c.x >= 0 && c.y >= FRAME_HEADER)) return c;
      const held = { ...c, ...clampToFrame(c) };
      out.set(c.id, held);
      return held;
    });
    const size = fitSize(frame, children);
    if (size.w === frame.w && size.h === frame.h) continue;
    grown.push({ id: key, old: { x: frame.x, y: frame.y, w: frame.w, h: frame.h }, dw: size.w - frame.w, dh: size.h - frame.h });
    out.set(key, { ...frame, ...size });
  }
  if (!shift) return;
  for (const g of grown) {
    if (g.dw > 0) shiftNeighbours(out, g.id, g.old, g.dw, "x");
    if (g.dh > 0) shiftNeighbours(out, g.id, g.old, g.dh, "y");
  }
}

/**
 * The elements after the ops, in order, as the server would leave them: `set` patches or creates,
 * `remove` takes its cascade, and frames then hold their children. `layout` and `graph` change
 * nothing here, because only the server can lay a frame out. An op the server would refuse (an unknown
 * id without a kind, a change of kind, a frame that is not there) changes nothing either. `stamp` is
 * who and when for what the ops create or change, one for all or one per op. With `shift`, the
 * neighbours of a frame that grew move out of its way, as the server moves them: the view asks for
 * that, and the undo step of an action does not, because it sets back only the frame's own size (8.12).
 */
export function applyOps(
  elements: Elements,
  ops: readonly CanvasOp[],
  stamp: Stamp | ((index: number) => Stamp),
  opts: { shift?: boolean } = {},
): Map<string, CanvasElement> {
  const out = new Map(elements);
  const moved = new Set<string>();
  const fit = new Set<string>();
  ops.forEach((op, i) => {
    if (op.op === "set") applySet(out, op, typeof stamp === "function" ? stamp(i) : stamp, moved, fit);
    else if (op.op === "remove") for (const id of cascadeOf(out, removeIds(op))) out.delete(id);
  });
  deriveConnectorFrames(out);
  fitFrames(out, fit, moved, opts.shift === true);
  return out;
}

// ── Ops made from elements ───────────────────────────────────────────────────

/**
 * The `set` op that creates this element again as it is: its kind and every field it holds. A
 * connector carries no geometry. `locked` goes along only when set, and never from a guest, who may
 * not send it. A guest's op carries no `task` either (5.14).
 */
export function createOp(el: CanvasElement, opts: { guest?: boolean } = {}): SetOp {
  const op: SetOp = { op: "set", id: el.id, kind: el.kind };
  if (el.kind !== "connector") {
    if (el.kind !== "frame") op.frame = el.frame;
    Object.assign(op, { x: el.x, y: el.y, w: el.w, h: el.h, z: el.z });
  }
  for (const key of KIND_FIELDS[el.kind] as readonly string[]) {
    const value = (el as Loose)[key];
    if (value != null && !(opts.guest && key === "task")) op[key] = value;
  }
  if (el.locked && !opts.guest) op.locked = true;
  return op;
}

/**
 * Ops that bring removed elements back (8.12 undo of a delete, 9.4 "Put back"): frames first, then
 * what has a box, then connectors, because reviving a frame does not revive its children. An element
 * that could not exist is left out: a child whose frame is neither live nor in the list, and a
 * connector that would lack an end. An id that is live again is left out too.
 */
export function recreateOps(copies: readonly CanvasElement[], live: Elements, opts: { guest?: boolean } = {}): SetOp[] {
  const rank = (e: CanvasElement) => (e.kind === "frame" ? 0 : e.kind === "connector" ? 2 : 1);
  const back = new Map<string, CanvasElement>();
  const has = (id: string) => live.has(id) || back.has(id);
  const isFrame = (id: string) => (live.get(id) ?? back.get(id))?.kind === "frame";
  for (const el of [...copies].sort((a, b) => rank(a) - rank(b))) {
    if (has(el.id)) continue;
    if (el.kind === "connector" ? !has(el.from) || !has(el.to) || el.from === el.to : el.frame !== null && !isFrame(el.frame)) continue;
    back.set(el.id, el);
  }
  return [...back.values()].map((el) => createOp(el, opts));
}

/**
 * Waiting ops with neighbours merged (9.3): a `set` joins an earlier `set` on the same id when every
 * op between the two is a patch of another element. A removal, a create, a `layout` or a `graph`
 * between them keeps them apart, so a remove followed by a create keeps its order, and a child never
 * moves ahead of the frame it was just put into. `sources[i]` lists the positions in `ops` that
 * became `ops[i]` of the result.
 */
export function coalesceOps(ops: readonly CanvasOp[]): { ops: CanvasOp[]; sources: number[][] } {
  const out: CanvasOp[] = [];
  const sources: number[][] = [];
  /** Where the open `set` of an id sits in `out`. Cleared by anything it may not be merged across. */
  const open = new Map<string, number>();
  ops.forEach((op, i) => {
    if (op.op !== "set" || typeof op.id !== "string") {
      open.clear();
      out.push(op);
      sources.push([i]);
      return;
    }
    const at = open.get(op.id);
    if (at !== undefined) {
      out[at] = { ...out[at], ...op } as SetOp;
      sources[at].push(i);
      // A merged create is still one op on that id, and later patches of other ids may not cross it either.
      if (op.kind !== undefined) open.clear();
      return;
    }
    if (op.kind !== undefined) open.clear();
    open.set(op.id, out.length);
    out.push(op);
    sources.push([i]);
  });
  return { ops: out, sources };
}
