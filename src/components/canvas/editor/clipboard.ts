/**
 * Copy, paste and duplicate (docs/canvas/SPEC.md 8.6). The selection goes on the system clipboard as
 * a JSON text marked `taskhubCanvas`, and comes back as `set` ops with new ids. Pure functions.
 */
import { absoluteBox, type Box, type Point } from "@/lib/canvas/geometry";
import { generateId } from "@/lib/canvas/ids";
import { ELEMENT_KINDS, type CanvasElement, type SetOp } from "@/lib/canvas/types";
import { createOp, type Elements } from "./local-ops";
import { placeIn, selectionRoots } from "./mapping";

export type Clip = {
  taskhubCanvas: 1;
  /** The canvas ref, or the share id on an edit link. */
  source: string;
  /** Roots carry canvas coordinates and no frame. A frame's children keep the place inside their frame. */
  elements: CanvasElement[];
};

/** How far a paste lands from its original, and from the paste before it. */
export const PASTE_STEP = 24;

/**
 * The selection as a clip: each selected element, the children of the selected frames, and the
 * connectors that have both ends among them. Null when nothing can be copied.
 */
export function clipOf(elements: Elements, ids: Iterable<string>, source: string): Clip | null {
  const roots = selectionRoots(elements, ids).filter((id) => elements.get(id)!.kind !== "connector");
  const taken = new Map<string, CanvasElement>();
  for (const id of roots) {
    const el = elements.get(id)!;
    taken.set(id, { ...el, ...absoluteBox(el, elements), frame: null });
    if (el.kind !== "frame") continue;
    for (const child of elements.values()) if (child.frame === id && child.kind !== "connector") taken.set(child.id, child);
  }
  if (!taken.size) return null;
  for (const el of elements.values()) if (el.kind === "connector" && taken.has(el.from) && taken.has(el.to)) taken.set(el.id, el);
  return { taskhubCanvas: 1, source, elements: [...taken.values()] };
}

/** The clip in a clipboard text, or null when the text is something else. */
export function parseClip(text: string): Clip | null {
  if (!text.startsWith("{") || !text.includes('"taskhubCanvas"')) return null;
  try {
    const clip = JSON.parse(text) as Partial<Clip> | null;
    if (!clip || clip.taskhubCanvas !== 1 || typeof clip.source !== "string" || !Array.isArray(clip.elements)) return null;
    const ok = clip.elements.every(
      (e) => e && typeof e === "object" && typeof e.id === "string" && (ELEMENT_KINDS as readonly string[]).includes(e.kind) && [e.x, e.y, e.w, e.h].every(Number.isFinite),
    );
    return ok ? (clip as Clip) : null;
  } catch {
    return null;
  }
}

/** The box around the roots of a clip, in canvas coordinates. */
export function clipBounds(clip: Clip): Box | null {
  const inClip = new Set(clip.elements.map((e) => e.id));
  const roots = clip.elements.filter((e) => e.kind !== "connector" && (e.frame === null || !inClip.has(e.frame)));
  if (!roots.length) return null;
  const left = Math.min(...roots.map((e) => e.x));
  const top = Math.min(...roots.map((e) => e.y));
  return { x: left, y: top, w: Math.max(...roots.map((e) => e.x + e.w)) - left, h: Math.max(...roots.map((e) => e.y + e.h)) - top };
}

export type Paste = {
  ops: SetOp[];
  /** The new ids of what has a box, for the selection. */
  ids: string[];
  /** The ops without images and comparisons, for a canvas whose Space does not hold their assets. */
  withoutImages: SetOp[];
  images: number;
};

/**
 * The ops that paste a clip, moved by `shift`: every element gets a new id, a root joins the frame
 * under its centre, and a connector follows its two ends. `task` and `locked` do not come along on an
 * edit link, and a copy is never locked.
 */
export function pasteOps(clip: Clip, view: Elements, shift: Point, opts: { guest?: boolean } = {}): Paste {
  const rank = (e: CanvasElement) => (e.kind === "frame" ? 0 : e.kind === "connector" ? 2 : 1);
  const list = [...clip.elements].sort((a, b) => rank(a) - rank(b));
  const ids = new Map(list.map((e) => [e.id, generateId(e.kind)]));
  const made: { op: SetOp; image: boolean; needs: string[] }[] = [];
  for (const el of list) {
    const op = createOp(el, opts);
    op.id = ids.get(el.id)!;
    delete op.z;
    delete op.locked;
    const needs: string[] = [];
    if (el.kind === "connector") {
      op.from = ids.get(el.from);
      op.to = ids.get(el.to);
      needs.push(op.from as string, op.to as string);
    } else if (el.frame !== null && ids.has(el.frame)) {
      op.frame = ids.get(el.frame);
      needs.push(op.frame as string);
    } else {
      const box = { x: el.x + shift.x, y: el.y + shift.y, w: el.w, h: el.h };
      Object.assign(op, el.kind === "frame" ? { x: Math.round(box.x), y: Math.round(box.y) } : placeIn(view, box, { guest: opts.guest, snap: false }));
    }
    made.push({ op, image: el.kind === "image" || el.kind === "compare", needs });
  }
  // Without its images a clip may leave connectors with one end: they go too.
  const gone = new Set(made.filter((m) => m.image).map((m) => m.op.id as string));
  const withoutImages = made.filter((m) => !m.image && !m.needs.some((id) => gone.has(id))).map((m) => m.op);
  return {
    ops: made.map((m) => m.op),
    ids: made.filter((m) => m.op.kind !== "connector").map((m) => m.op.id as string),
    withoutImages,
    images: gone.size,
  };
}
