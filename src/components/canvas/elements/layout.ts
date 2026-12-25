/**
 * Where each element is drawn and how it stacks (docs/canvas/SPEC.md 5.4 and 8.1). The static view
 * and the editor's mapping use the same numbers, so the swap between them moves nothing.
 */
import { absoluteBox, contentBounds, type Box } from "@/lib/canvas/geometry";
import type { CanvasElement } from "@/lib/canvas/types";

type Ordered = { id: string; z: number; createdAt: string };
const byZ = (a: Ordered, b: Ordered) =>
  a.z - b.z || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Every connector is drawn at this level: above all frame backgrounds, below everything else. */
export const CONNECTOR_Z = 10000;
/** Connector labels are drawn above every element, so a label is never hidden behind a shape its line passes. */
export const CONNECTOR_LABEL_Z = 9_000_000;
const CONTENT_Z = 20000;
const CONTENT_STEP = 2000;

/**
 * The CSS `z-index` of every element, from the paint order and never from `z`, which can be negative
 * or a fraction. A frame's background gets its rank among frames and loose elements. A loose element
 * gets 20000 + rank * 2000, and a child gets its frame's value on that scale plus its rank among its
 * siblings plus 1.
 */
export function stackingOf(elements: readonly CanvasElement[]): Map<string, number> {
  const frames = new Set(elements.filter((e) => e.kind === "frame").map((e) => e.id));
  const isTop = (e: CanvasElement) => e.kind === "frame" || e.frame === null || !frames.has(e.frame);
  const out = new Map<string, number>();
  const base = new Map<string, number>();
  elements
    .filter((e) => e.kind !== "connector" && isTop(e))
    .sort(byZ)
    .forEach((e, rank) => {
      if (e.kind === "frame") {
        out.set(e.id, rank);
        base.set(e.id, CONTENT_Z + rank * CONTENT_STEP);
      } else out.set(e.id, CONTENT_Z + rank * CONTENT_STEP);
    });
  const children = new Map<string, CanvasElement[]>();
  for (const e of elements) {
    if (e.kind === "connector") out.set(e.id, CONNECTOR_Z);
    else if (!isTop(e)) children.set(e.frame!, [...(children.get(e.frame!) ?? []), e]);
  }
  for (const [frame, list] of children) list.sort(byZ).forEach((e, rank) => out.set(e.id, base.get(frame)! + rank + 1));
  return out;
}

export type CanvasLayout = {
  /** The box around all content in canvas coordinates, or null for an empty canvas. */
  bounds: Box | null;
  byId: Map<string, CanvasElement>;
  stacking: Map<string, number>;
  /** The element's box measured from the top left of `bounds`. Connectors have none. */
  boxOf(el: CanvasElement): Box;
};

export function canvasLayout(elements: readonly CanvasElement[]): CanvasLayout {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const bounds = contentBounds(elements);
  const ox = bounds?.x ?? 0;
  const oy = bounds?.y ?? 0;
  return {
    bounds,
    byId,
    stacking: stackingOf(elements),
    boxOf(el) {
      const b = absoluteBox(el, byId);
      return { x: b.x - ox, y: b.y - oy, w: b.w, h: b.h };
    },
  };
}
