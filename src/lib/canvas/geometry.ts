/**
 * Canvas geometry shared by the static view, the editor and the server (docs/canvas/SPEC.md 5.4, 5.6, 8.3).
 */
import { READING_ROW } from "./limits";
import type { CanvasElement, LineStyle } from "./types";

export type Size = { w: number; h: number };
export type Point = { x: number; y: number };
export type Box = Point & Size;

/** What a connector is clipped against: the box, or the real outline of an ellipse or a diamond. */
export type OutlineShape = "box" | "ellipse" | "diamond";
/** One end of a connector, in canvas coordinates. The id decides the side two opposite connectors shift to. */
export type ConnectorEnd = Box & { id: string; outline: OutlineShape };
/**
 * `path` is empty when the two boxes are stacked and there is nothing to draw. `room` is the width
 * the label has before it runs over the two elements, or absent when nothing limits it.
 */
export type ConnectorGeometry = { path: string; label: Point; room?: number };
/** The side of its box an elbow connector leaves or arrives on. */
export type BoxSide = "left" | "right" | "top" | "bottom";
/**
 * Where on that side an elbow connector meets each element, in px from the middle of the side. Used
 * when several connectors of different pairs share one side of one element, so they do not start or
 * end as one line.
 */
export type ConnectorPorts = { from?: number; to?: number };

export type Viewport = { x: number; y: number; zoom: number };

/** Sideways distance between two connectors that join the same pair. */
export const CONNECTOR_SPREAD = 24;

const num = (n: number) => String(Math.round(n * 10) / 10 + 0);
const pt = (p: Point) => `${num(p.x)},${num(p.y)}`;
const centre = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Where the ray from the centre of `end` toward `target` leaves the outline of `end`. */
function clip(end: ConnectorEnd, target: Point): Point {
  const c = centre(end);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  const a = end.w / 2;
  const b = end.h / 2;
  if ((dx === 0 && dy === 0) || a <= 0 || b <= 0) return c;
  let t: number;
  if (end.outline === "ellipse") t = 1 / Math.sqrt((dx / a) ** 2 + (dy / b) ** 2);
  else if (end.outline === "diamond") t = 1 / (Math.abs(dx) / a + Math.abs(dy) / b);
  else t = Math.min(dx === 0 ? Infinity : a / Math.abs(dx), dy === 0 ? Infinity : b / Math.abs(dy));
  return { x: c.x + dx * t, y: c.y + dy * t };
}

/** Half the width of the outline of `end` at `off` px above or below its centre (or half its height, with the axes swapped). */
function halfSpan(outline: OutlineShape, half: number, crossHalf: number, off: number): number {
  const t = crossHalf > 0 ? Math.min(1, Math.abs(off) / crossHalf) : 0;
  if (outline === "ellipse") return half * Math.sqrt(1 - t * t);
  if (outline === "diamond") return half * (1 - t);
  return half;
}

/** An elbow meets a side no closer to its end than this, and an ellipse or a diamond no closer to its tip than a quarter of the side. */
const SIDE_INSET = 6;

/** `off` held to the part of a side a line can meet. */
function onSide(end: ConnectorEnd, crossHalf: number, off: number): number {
  const max = Math.max(0, end.outline === "box" ? crossHalf - SIDE_INSET : crossHalf * 0.75);
  return Math.min(max, Math.max(-max, off));
}

/** The sides an elbow between the two elements uses: the pair lies more across than down, or the other way. */
export function elbowSides(from: Box, to: Box): { from: BoxSide; to: BoxSide } {
  const c1 = centre(from);
  const c2 = centre(to);
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx > 0 ? { from: "right", to: "left" } : { from: "left", to: "right" };
  return dy > 0 ? { from: "bottom", to: "top" } : { from: "top", to: "bottom" };
}

/**
 * The SVG path of a connector between two boxes and the point for its label. `i` is the connector's
 * index among the `n` live connectors that join the same two elements in either direction, by id.
 * `ports` moves the two ends of an elbow along their sides.
 */
export function connectorPath(from: ConnectorEnd, to: ConnectorEnd, line: LineStyle, i: number, n: number, ports: ConnectorPorts = {}): ConnectorGeometry {
  const c1 = centre(from);
  const c2 = centre(to);
  const p1 = clip(from, c2);
  const p2 = clip(to, c1);
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  // Stacked boxes: the part of the centre line outside both outlines is empty.
  if ((p2.x - p1.x) * dx + (p2.y - p1.y) * dy <= 0) return { path: "", label: { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 } };

  // The offset is measured against the direction from the smaller id to the other, so two opposite
  // connectors move to different sides.
  const offset = n > 1 ? (i - (n - 1) / 2) * CONNECTOR_SPREAD : 0;
  const flip = from.id <= to.id ? 1 : -1;
  const length = Math.hypot(dx, dy);
  const normal = { x: (-dy / length) * flip, y: (dx / length) * flip };
  const shift = (p: Point, by = offset): Point => ({ x: p.x + normal.x * by, y: p.y + normal.y * by });

  if (line === "straight") {
    const a = shift(p1);
    const b = shift(p2);
    return { path: `M ${pt(a)} L ${pt(b)}`, label: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  const horizontal = Math.abs(dx) >= Math.abs(dy);
  if (line === "curve") {
    // A curve keeps its ends and bows by the offset. Control points 4/3 out put its middle there.
    const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    const k1 = shift(horizontal ? { x: mid.x, y: p1.y } : { x: p1.x, y: mid.y }, (offset * 4) / 3);
    const k2 = shift(horizontal ? { x: mid.x, y: p2.y } : { x: p2.x, y: mid.y }, (offset * 4) / 3);
    const label = { x: (p1.x + 3 * k1.x + 3 * k2.x + p2.x) / 8, y: (p1.y + 3 * k1.y + 3 * k2.y + p2.y) / 8 };
    return { path: `M ${pt(p1)} C ${pt(k1)} ${pt(k2)} ${pt(p2)}`, label };
  }

  // Elbow: leave and arrive on a side, with one pair of turns half way. Each end lies on the real
  // outline at its own height, so a shifted line still starts on a diamond or an ellipse. The turn
  // moves with the ports, so lines that share a side of one element do not run over each other.
  const fromPort = ports.from ?? 0;
  const toPort = ports.to ?? 0;
  if (horizontal) {
    const side = Math.sign(normal.y || 1) * offset;
    const fromOff = onSide(from, from.h / 2, side + fromPort);
    const toOff = onSide(to, to.h / 2, side + toPort);
    const sy = c1.y + fromOff;
    const ey = c2.y + toOff;
    const sx = c1.x + Math.sign(dx) * halfSpan(from.outline, from.w / 2, from.h / 2, fromOff);
    const ex = c2.x - Math.sign(dx) * halfSpan(to.outline, to.w / 2, to.h / 2, toOff);
    const mx = (sx + ex) / 2 + side - (fromPort + toPort) * Math.sign(ey - sy) * Math.sign(dx);
    return {
      path: `M ${num(sx)},${num(sy)} L ${num(mx)},${num(sy)} L ${num(mx)},${num(ey)} L ${num(ex)},${num(ey)}`,
      label: { x: mx, y: (sy + ey) / 2 },
      room: Math.abs(ex - sx),
    };
  }
  const side = Math.sign(normal.x || 1) * offset;
  const fromOff = onSide(from, from.w / 2, side + fromPort);
  const toOff = onSide(to, to.w / 2, side + toPort);
  const sx = c1.x + fromOff;
  const ex = c2.x + toOff;
  const sy = c1.y + Math.sign(dy) * halfSpan(from.outline, from.h / 2, from.w / 2, fromOff);
  const ey = c2.y - Math.sign(dy) * halfSpan(to.outline, to.h / 2, to.w / 2, toOff);
  const my = (sy + ey) / 2 + side - (fromPort + toPort) * Math.sign(ex - sx) * Math.sign(dy);
  return { path: `M ${num(sx)},${num(sy)} L ${num(sx)},${num(my)} L ${num(ex)},${num(my)} L ${num(ex)},${num(ey)}`, label: { x: (sx + ex) / 2, y: my } };
}

export function outlineOf(element: CanvasElement): OutlineShape {
  if (element.kind !== "shape") return "box";
  return element.shape === "ellipse" ? "ellipse" : element.shape === "diamond" ? "diamond" : "box";
}

/** The element's box in canvas coordinates: a child's position is relative to its frame. */
export function absoluteBox(element: CanvasElement, byId: ReadonlyMap<string, CanvasElement>): Box {
  const frame = element.frame === null ? undefined : byId.get(element.frame);
  return { x: element.x + (frame?.x ?? 0), y: element.y + (frame?.y ?? 0), w: element.w, h: element.h };
}

/** The box around every element, or null for an empty canvas. */
export function contentBounds(elements: readonly CanvasElement[]): Box | null {
  const byId = new Map(elements.map((e) => [e.id, e]));
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const e of elements) {
    if (e.kind === "connector") continue;
    const b = absoluteBox(e, byId);
    left = Math.min(left, b.x);
    top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.w);
    bottom = Math.max(bottom, b.y + b.h);
  }
  return left === Infinity ? null : { x: left, y: top, w: right - left, h: bottom - top };
}

type Ordered = { id: string; x: number; y: number; z: number; createdAt: string };

const byCreation = (a: Ordered, b: Ordered) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const byZ = (a: Ordered, b: Ordered) => a.z - b.z || byCreation(a, b);

/** By `y` then `x`, where tops within 16 px count as one row. */
export function rowOrder<E extends Ordered>(items: readonly E[]): E[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x || byCreation(a, b));
  const out: E[] = [];
  for (let i = 0; i < sorted.length; ) {
    let j = i + 1;
    while (j < sorted.length && sorted[j].y - sorted[i].y <= READING_ROW) j++;
    out.push(...sorted.slice(i, j).sort((a, b) => a.x - b.x || a.y - b.y || byCreation(a, b)));
    i = j;
  }
  return out;
}

/**
 * Reading order (5.4): frames by `x` then `y`, each followed by its children by `y` then `x` with
 * tops within 16 px counted as one row, then loose elements. Ties by `createdAt`, then `id`.
 * Connectors come after the other elements of their frame, in creation order.
 */
export function readingOrder<E extends CanvasElement>(elements: readonly E[]): E[] {
  const frames = elements.filter((e) => e.kind === "frame").sort((a, b) => a.x - b.x || a.y - b.y || byCreation(a, b));
  const groups = new Map<string | null, E[]>();
  for (const e of elements) {
    if (e.kind === "frame") continue;
    const list = groups.get(e.frame);
    if (list) list.push(e);
    else groups.set(e.frame, [e]);
  }
  const group = (key: string | null): E[] => {
    const list = groups.get(key) ?? [];
    groups.delete(key);
    return [...rowOrder(list.filter((e) => e.kind !== "connector")), ...list.filter((e) => e.kind === "connector").sort(byCreation)];
  };
  const out: E[] = [];
  for (const f of frames) out.push(f, ...group(f.id));
  // Children whose frame is not in the list, as in a filtered read.
  for (const key of [...groups.keys()].filter((k): k is string => k !== null).sort()) out.push(...group(key));
  out.push(...group(null));
  return out;
}

/** Paint order (5.4): frame backgrounds by `z`, then connectors, then each frame's children or the loose element. */
export function paintOrder<E extends CanvasElement>(elements: readonly E[]): E[] {
  const top = elements.filter((e) => e.kind !== "connector" && (e.kind === "frame" || e.frame === null)).sort(byZ);
  const children = new Map<string, E[]>();
  for (const e of elements) {
    if (e.kind === "connector" || e.kind === "frame" || e.frame === null) continue;
    const list = children.get(e.frame);
    if (list) list.push(e);
    else children.set(e.frame, [e]);
  }
  const out: E[] = top.filter((e) => e.kind === "frame");
  out.push(...elements.filter((e) => e.kind === "connector").sort(byCreation));
  for (const e of top) {
    if (e.kind !== "frame") out.push(e);
    else out.push(...(children.get(e.id) ?? []).sort(byZ));
    children.delete(e.id);
  }
  for (const list of children.values()) out.push(...list.sort(byZ));
  return out;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
const VIEW_PADDING = 24;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The view that shows `box` in the area at a zoom held between `min` and `max`. A box that does not fit shows its top left. */
function fit(box: Box, area: Size, min: number, max: number): Viewport {
  const zoom = clamp(
    Math.min((area.w - 2 * VIEW_PADDING) / Math.max(box.w, 1), (area.h - 2 * VIEW_PADDING) / Math.max(box.h, 1)),
    Math.max(min, MIN_ZOOM),
    Math.min(max, MAX_ZOOM),
  );
  const along = (start: number, size: number, room: number) =>
    size * zoom > room - 2 * VIEW_PADDING ? VIEW_PADDING - start * zoom : room / 2 - (start + size / 2) * zoom;
  return { x: along(box.x, box.w, area.w), y: along(box.y, box.h, area.h), zoom };
}

/**
 * The view a canvas opens with (8.3): the hash target, else the saved view when its centre is still
 * inside the content, else the most recently changed frame fitted between 50 and 100 percent, else
 * all content between 25 and 100 percent. The zoom never leaves 10 to 400 percent.
 */
export function initialViewport(
  bounds: Box | null,
  areaSize: Size,
  opts: { target?: Box | null; saved?: Viewport | null; newestFrame?: Box | null } = {},
): Viewport {
  if (opts.target) return fit(opts.target, areaSize, MIN_ZOOM, 1);
  const saved = opts.saved;
  if (saved && bounds && Number.isFinite(saved.x) && Number.isFinite(saved.y) && saved.zoom > 0) {
    const cx = (areaSize.w / 2 - saved.x) / saved.zoom;
    const cy = (areaSize.h / 2 - saved.y) / saved.zoom;
    if (cx >= bounds.x && cx <= bounds.x + bounds.w && cy >= bounds.y && cy <= bounds.y + bounds.h)
      return { x: saved.x, y: saved.y, zoom: clamp(saved.zoom, MIN_ZOOM, MAX_ZOOM) };
  }
  if (opts.newestFrame) return fit(opts.newestFrame, areaSize, 0.5, 1);
  if (bounds) return fit(bounds, areaSize, 0.25, 1);
  return { x: 0, y: 0, zoom: 1 };
}
