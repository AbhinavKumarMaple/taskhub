/**
 * Automatic placement, frame shift and the flowchart layout (docs/canvas/SPEC.md 5.4 and 5.5). Pure
 * functions that the ops code calls on its working copy.
 */
import { Graph, layout as dagreLayout } from "@dagrejs/dagre";
import type { Box, Point, Size } from "@/lib/canvas/geometry";
import { CHILD_GAP, FRAME_GAP, FRAME_HEADER, FRAME_PADDING, FRAME_ROW_WRAP, GRID, READING_ROW } from "@/lib/canvas/limits";
import type { FlowDirection, FrameLayout } from "@/lib/types";

export type FlowNode = Size & { id: string };
export type FlowEdge = { from: string; to: string };
/** Top-left corners inside the frame, already shifted by the frame padding and header, and the graph's size. */
export type FlowLayout = Size & { positions: Map<string, Point> };

/** Where the first child of a frame goes. */
export const CHILD_ORIGIN: Point = { x: FRAME_PADDING, y: FRAME_HEADER + CHILD_GAP };
/** A grid frame wraps at its own width, or at this width when it is narrower. */
const GRID_MIN_WIDTH = 960;

/** Positions the server computes are rounded up to the grid the editor snaps to. */
export function ceilGrid(n: number): number {
  return Math.ceil(n / GRID) * GRID + 0;
}

const snap = (p: Point): Point => ({ x: ceilGrid(p.x), y: ceilGrid(p.y) });

/** How far two boxes overlap on each axis, or null when they do not. */
export function overlapOf(a: Box, b: Box): Size | null {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? { w, h } : null;
}

/** dagre with `rankdir` = `direction`, `nodesep` 40 and `ranksep` 64. Positions are rounded up to the grid. */
export function layoutFlow(nodes: readonly FlowNode[], edges: readonly FlowEdge[], direction: FlowDirection): FlowLayout {
  const positions = new Map<string, Point>();
  if (!nodes.length) return { positions, w: 0, h: 0 };
  const g = new Graph();
  g.setGraph({ rankdir: direction, nodesep: 40, ranksep: 64 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.id, { width: n.w, height: n.h });
  const ids = new Set(nodes.map((n) => n.id));
  for (const e of edges) if (ids.has(e.from) && ids.has(e.to) && e.from !== e.to) g.setEdge(e.from, e.to);
  dagreLayout(g);

  // dagre returns centres. Its own origin can sit off zero, so the corners are measured from the smallest.
  const corners = nodes.map((n) => {
    const at = g.node(n.id) as { x: number; y: number };
    return { n, x: at.x - n.w / 2, y: at.y - n.h / 2 };
  });
  const left = Math.min(...corners.map((c) => c.x));
  const top = Math.min(...corners.map((c) => c.y));
  let w = 0;
  let h = 0;
  for (const c of corners) {
    const p = snap({ x: c.x - left + CHILD_ORIGIN.x, y: c.y - top + CHILD_ORIGIN.y });
    positions.set(c.n.id, p);
    w = Math.max(w, p.x + c.n.w - CHILD_ORIGIN.x);
    h = Math.max(h, p.y + c.n.h - CHILD_ORIGIN.y);
  }
  return { positions, w, h };
}

/** Where a new frame goes: right of the bottom row, or on a new row past `FRAME_ROW_WRAP`. Frames are in creation order. */
export function placeFrame(frames: readonly Box[], size: Size): Point {
  if (!frames.length) return { x: 0, y: 0 };
  const newest = frames[frames.length - 1];
  const row = frames.filter((f) => f.y >= newest.y);
  const x = ceilGrid(Math.max(...row.map((f) => f.x + f.w)) + FRAME_GAP);
  if (x + size.w > FRAME_ROW_WRAP) return { x: 0, y: ceilGrid(Math.max(...frames.map((f) => f.y + f.h)) + FRAME_GAP) };
  return { x, y: ceilGrid(Math.min(...row.map((f) => f.y))) };
}

const gridLimit = (frame: Size) => Math.max(frame.w, GRID_MIN_WIDTH) - FRAME_PADDING;

/** Where a new child goes in a frame, by the frame's layout. `free` and `flow` stack like `column`. */
export function placeChild(layout: FrameLayout, frame: Size, children: readonly Box[], size: Size): Point {
  if (!children.length) return { ...CHILD_ORIGIN };
  const bottom = Math.max(...children.map((c) => c.y + c.h));
  if (layout === "row") return snap({ x: Math.max(...children.map((c) => c.x + c.w)) + CHILD_GAP, y: CHILD_ORIGIN.y });
  if (layout === "grid") {
    const lastTop = Math.max(...children.map((c) => c.y));
    const row = children.filter((c) => lastTop - c.y <= READING_ROW);
    const x = ceilGrid(Math.max(...row.map((c) => c.x + c.w)) + CHILD_GAP);
    if (x + size.w <= gridLimit(frame)) return { x, y: ceilGrid(Math.min(...row.map((c) => c.y))) };
  }
  return snap({ x: CHILD_ORIGIN.x, y: bottom + CHILD_GAP });
}

/** Where a new loose element goes: under everything. */
export function placeLoose(boxes: readonly Box[]): Point {
  if (!boxes.length) return { x: 0, y: 0 };
  return { x: 0, y: ceilGrid(Math.max(...boxes.map((b) => b.y + b.h)) + FRAME_GAP) };
}

export type Stackable = Size & { id: string };

/** A column from `top` down, 16 px apart. Boxes in `fixed` keep their place and the column steps past them. */
export function stackColumn(items: readonly Stackable[], top: number, fixed: readonly Box[] = []): Map<string, Point> {
  const out = new Map<string, Point>();
  let y = ceilGrid(top);
  for (const item of items) {
    for (let moved = true; moved; ) {
      moved = false;
      for (const f of fixed) {
        if (overlapOf({ x: CHILD_ORIGIN.x, y, w: item.w, h: item.h }, f)) {
          y = ceilGrid(f.y + f.h + CHILD_GAP);
          moved = true;
        }
      }
    }
    out.set(item.id, { x: CHILD_ORIGIN.x, y });
    y = ceilGrid(y + item.h + CHILD_GAP);
  }
  return out;
}

/**
 * Places every child of a `column`, `row` or `grid` frame again, in the order given. Boxes in `fixed`
 * (locked children) keep their place and the others go around them.
 */
export function restack(layout: "column" | "row" | "grid", frame: Size, items: readonly Stackable[], fixed: readonly Box[] = []): Map<string, Point> {
  if (layout === "column") return stackColumn(items, CHILD_ORIGIN.y, fixed);
  const out = new Map<string, Point>();
  const limit = layout === "grid" ? gridLimit(frame) : Infinity;
  let x = CHILD_ORIGIN.x;
  let y = CHILD_ORIGIN.y;
  let rowHeight = 0;
  for (const item of items) {
    // Bounded: each pass either wraps to a new row or steps past one fixed box.
    for (let guard = 0; guard < 4 * (fixed.length + 2); guard++) {
      if (x > CHILD_ORIGIN.x && x + item.w > limit) {
        x = CHILD_ORIGIN.x;
        y = ceilGrid(y + rowHeight + CHILD_GAP);
        rowHeight = 0;
        continue;
      }
      const hit = fixed.find((f) => overlapOf({ x, y, w: item.w, h: item.h }, f));
      if (!hit) break;
      x = ceilGrid(hit.x + hit.w + CHILD_GAP);
    }
    out.set(item.id, { x, y });
    rowHeight = Math.max(rowHeight, item.h);
    x = ceilGrid(x + item.w + CHILD_GAP);
  }
  return out;
}

export type FrameBox = Box & { id: string; locked: boolean };

/** Lines frames up in the order given, 80 px apart, wrapping like new frames do. Locked frames stay. */
export function lineUpFrames(frames: readonly FrameBox[]): Map<string, Point> {
  const out = new Map<string, Point>();
  const fixed = frames.filter((f) => f.locked);
  let x = 0;
  let y = 0;
  let bottom = 0;
  for (const f of frames) {
    if (f.locked) continue;
    for (let guard = 0; guard < 4 * (fixed.length + 2); guard++) {
      if (x > 0 && x + f.w > FRAME_ROW_WRAP) {
        x = 0;
        y = ceilGrid(bottom + FRAME_GAP);
        continue;
      }
      const hit = fixed.find((l) => overlapOf({ x, y, w: f.w, h: f.h }, l));
      if (!hit) break;
      x = ceilGrid(hit.x + hit.w + FRAME_GAP);
    }
    out.set(f.id, { x, y });
    bottom = Math.max(bottom, y + f.h);
    x = ceilGrid(x + f.w + FRAME_GAP);
  }
  return out;
}

/**
 * Frame shift (5.4): a frame grew by `d` along `axis`, so every frame that starts at or past its old
 * far edge and overlaps it on the other axis moves by `d`, and so on from each moved frame. Locked
 * frames stay. Mutates the boxes and returns the ids that moved.
 */
export function shiftNeighbours(frames: FrameBox[], sourceId: string, old: Box, d: number, axis: "x" | "y"): string[] {
  const moved: string[] = [];
  const seen = new Set([sourceId]);
  const queue: Box[] = [old];
  for (let s = queue.shift(); s; s = queue.shift()) {
    for (const f of frames) {
      if (seen.has(f.id) || f.locked) continue;
      const past = axis === "x" ? f.x >= s.x + s.w : f.y >= s.y + s.h;
      const beside = axis === "x" ? f.y < s.y + s.h && f.y + f.h > s.y : f.x < s.x + s.w && f.x + f.w > s.x;
      if (!past || !beside) continue;
      seen.add(f.id);
      queue.push({ x: f.x, y: f.y, w: f.w, h: f.h });
      f[axis] += d;
      moved.push(f.id);
    }
  }
  return moved;
}
