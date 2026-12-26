/**
 * What an export draws and the box it covers (docs/canvas/SPEC.md 8.19). Pure: the dialog uses it for
 * the size line, the exporter for the drawing.
 */
import { absoluteBox, contentBounds, type Box } from "../geometry";
import type { CanvasElement } from "../types";

/** The room kept around the content of a selection, a frame or the whole canvas. */
export const EXPORT_PADDING = 24;
/** The smallest area that can be exported, in canvas pixels a side. */
export const MIN_EXPORT_SIDE = 8;

export type ExportScope =
  | { kind: "all" }
  /** The selected elements. A selected frame brings what is in it. */
  | { kind: "selection"; ids: readonly string[] }
  /** One frame and everything in it. */
  | { kind: "frame"; id: string }
  /** A rectangle in canvas coordinates. Everything that touches it is drawn and cut at its edge. */
  | { kind: "area"; box: Box };

export type ExportPlan = {
  /** The ids to draw: the connectors among them have both ends among them, except in an area. */
  only: ReadonlySet<string>;
  bounds: Box;
};

export const intersects = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const pad = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + 2 * by, h: b.h + 2 * by });

function union(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  return { x: left, y: top, w: Math.max(...boxes.map((b) => b.x + b.w)) - left, h: Math.max(...boxes.map((b) => b.y + b.h)) - top };
}

/** A box with whole numbers that still covers `b`, so a line on its edge is not cut in half. */
const whole = (b: Box): Box => {
  const x = Math.floor(b.x);
  const y = Math.floor(b.y);
  return { x, y, w: Math.ceil(b.x + b.w) - x, h: Math.ceil(b.y + b.h) - y };
};

/**
 * The elements a scope draws and the box of the picture, or null when there is nothing to draw: an
 * empty canvas, a selection of connectors alone, a frame that is gone, an area smaller than 8 px.
 *
 * - Whole canvas: everything, with 24 px around the content.
 * - Selection: the selected elements and what is in a selected frame, with the connectors whose two
 *   ends are both among them, whether the connector itself was selected or not. 24 px around them.
 * - Frame: the frame, its children and the connectors between them. 24 px around them.
 * - Area: every element whose box touches the rectangle, and every connector whose two ends span it.
 *   The picture is the rectangle itself.
 */
export function planExport(elements: readonly CanvasElement[], scope: ExportScope): ExportPlan | null {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const boxOf = (e: CanvasElement) => absoluteBox(e, byId);
  const placed = elements.filter((e) => e.kind !== "connector");
  const connectors = elements.filter((e) => e.kind === "connector");

  if (scope.kind === "area") {
    const box = whole(scope.box);
    if (!(box.w >= MIN_EXPORT_SIDE) || !(box.h >= MIN_EXPORT_SIDE) || !Number.isFinite(box.x + box.y + box.w + box.h)) return null;
    const only = new Set(placed.filter((e) => intersects(boxOf(e), box)).map((e) => e.id));
    for (const c of connectors) {
      const from = byId.get(c.from);
      const to = byId.get(c.to);
      if (!from || !to || from.kind === "connector" || to.kind === "connector") continue;
      // A connector runs inside the box around its two ends, give or take the spread of its siblings.
      const span = union([boxOf(from), boxOf(to)]);
      if (span && intersects(pad(span, EXPORT_PADDING), box)) only.add(c.id);
    }
    return { only, bounds: box };
  }

  let picked: Set<string>;
  if (scope.kind === "all") picked = new Set(placed.map((e) => e.id));
  else {
    const roots = scope.kind === "frame" ? [scope.id] : scope.ids;
    picked = new Set(roots.filter((id) => byId.get(id) !== undefined && byId.get(id)!.kind !== "connector"));
    if (scope.kind === "frame" && byId.get(scope.id)?.kind !== "frame") return null;
    for (const e of placed) if (e.frame !== null && picked.has(e.frame) && byId.get(e.frame)?.kind === "frame") picked.add(e.id);
  }
  const bounds = scope.kind === "all" ? contentBounds(elements) : union(placed.filter((e) => picked.has(e.id)).map(boxOf));
  if (!bounds || !picked.size) return null;
  for (const c of connectors) if (picked.has(c.from) && picked.has(c.to)) picked.add(c.id);
  return { only: picked, bounds: whole(pad(bounds, EXPORT_PADDING)) };
}

/** The frames of a canvas for the dialog's list, in reading order: left to right, then top to bottom. */
export function exportFrames(elements: readonly CanvasElement[]): { id: string; title: string }[] {
  return elements
    .filter((e) => e.kind === "frame")
    .sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1))
    .map((f) => ({ id: f.id, title: f.title }));
}
