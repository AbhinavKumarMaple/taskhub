/**
 * Stored elements to React Flow nodes and edges, and a gesture on a node back to ops
 * (docs/canvas/SPEC.md 8.1, 8.6 and 10.7). React Flow's own format never reaches the database or the
 * API, and this is the only file that knows the library's types. Pure functions: the library is
 * imported for its types alone.
 */
import type { Edge, Node } from "@xyflow/react";
import { absoluteBox, outlineOf, readingOrder, type Box, type ConnectorEnd, type ConnectorGeometry, type Point, type Size } from "@/lib/canvas/geometry";
import { FRAME_HEADER, GRID, MIN_SIZE } from "@/lib/canvas/limits";
import type { CanvasElement, CanvasOp, ConnectorElement, ElementKind, FrameElement, SetOp } from "@/lib/canvas/types";
import type { CanvasRow } from "../canvas-view";
import { layoutConnectors } from "../elements/connector-path";
import { connectionLabel, cut, elementLabel, elementText, KIND_NAMES, SHAPE_NAMES } from "../elements/labels";
import { canvasLayout, CONNECTOR_Z, stackingOf } from "../elements/layout";
import { cascadeOf, clampToFrame, fitSize, frameChildren, type Elements } from "./local-ops";

type Placed = Exclude<CanvasElement, ConnectorElement>;

export type CanvasNodeData = { element: Placed };
export type CanvasNode = Node<CanvasNodeData, Exclude<ElementKind, "connector">>;
export type CanvasEdgeData = { element: ConnectorElement };
export type CanvasEdge = Edge<CanvasEdgeData, "connector">;

/** The one edge type. A node's type is its kind. Both are fixed strings, because React Flow writes them into a `class`. */
export const EDGE_TYPE = "connector";
/** A child cannot be dragged left of its frame or above the end of the title bar (8.6). Without it, Cmd/Ctrl frees the drag. */
export const CHILD_EXTENT: [[number, number], [number, number]] = [
  [0, FRAME_HEADER],
  [Infinity, Infinity],
];
/** The class of the parts a frame is dragged by: its title bar and its border. The selector is the frame node's `dragHandle`. */
export const FRAME_GRIP_CLASS = "cv-frame-grip";
/** The clickable width of a connector, in screen px (8.5). */
export const EDGE_HIT_WIDTH = 20;
/** `ariaLabelConfig["node.a11yDescription.default"]` (10.7). */
export const NODE_DESCRIPTION = "Enter to select, arrow keys to move, Shift+F10 for actions";
/** `ariaLabelConfig["edge.a11yDescription.default"]`: the library's own sentence names Space, which is the pan key here. */
export const EDGE_DESCRIPTION = "Enter to select, Delete to remove, Shift+F10 for actions";

// ── Names (10.7) ─────────────────────────────────────────────────────────────

/** "Shape, diamond: Card valid?, in frame Checkout", "Image: <alt>", "Frame: Checkout, 6 elements". A locked element adds ", locked". */
export function nodeName(el: Placed, elements: Elements): string {
  const kind = el.kind === "shape" ? `Shape, ${SHAPE_NAMES[el.shape ?? "rect"].toLowerCase()}` : KIND_NAMES[el.kind];
  const text = cut(elementText(el)) || el.id;
  let name = `${kind}: ${text}`;
  if (el.kind === "frame") {
    // Everything in the frame, connectors too: the number its row in the outline shows.
    let count = 0;
    for (const e of elements.values()) if (e.kind !== "frame" && e.frame === el.id) count++;
    name += `, ${count} ${count === 1 ? "element" : "elements"}`;
  } else {
    const frame = el.frame === null ? undefined : elements.get(el.frame);
    if (frame?.kind === "frame") name += `, in frame ${cut(frame.title)}`;
  }
  return el.locked ? `${name}, locked` : name;
}

/** "Connector: Cart to Card valid?, yes" */
export function edgeName(el: ConnectorElement, elements: Elements): string {
  return `Connector: ${connectionLabel(el, elements)}${el.locked ? ", locked" : ""}`;
}

/** The live message after a key move, in canvas coordinates: "Moved Card valid? to 260, 96". For `ariaLabelConfig["node.a11yDescription.ariaLiveMessage"]`. */
export function movedMessage(label: string, x: number, y: number): string {
  return `Moved ${label} to ${Math.round(x)}, ${Math.round(y)}`;
}

/** The live message after a resize: "Resized Card valid? to 176 by 96". */
export function resizedMessage(label: string, w: number, h: number): string {
  return `Resized ${label} to ${Math.round(w)} by ${Math.round(h)}`;
}

// ── Elements to nodes and edges (8.1) ────────────────────────────────────────

/** True when this person cannot move, resize or remove the element: it is locked, or for a guest its frame is. */
export function isFixed(el: CanvasElement, elements: Elements, guest = false): boolean {
  if (el.locked) return true;
  if (!guest || el.frame === null) return false;
  return elements.get(el.frame)?.locked === true;
}

/**
 * The nodes and edges of a canvas. Nodes are in reading order with each frame before its children,
 * so the DOM order is the reading order. `zIndex` comes from the paint order and never from `z`.
 * A child whose frame is not there is drawn loose, and a connector that lacks an end is left out.
 */
export function toFlow(elements: Elements, opts: { guest?: boolean } = {}): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const list = [...elements.values()];
  const stacking = stackingOf(list);
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  for (const el of readingOrder(list)) {
    if (el.kind === "connector") {
      const from = elements.get(el.from);
      const to = elements.get(el.to);
      if (!from || !to || from.kind === "connector" || to.kind === "connector") continue;
      edges.push({
        id: el.id,
        type: EDGE_TYPE,
        source: el.from,
        target: el.to,
        zIndex: CONNECTOR_Z,
        interactionWidth: EDGE_HIT_WIDTH,
        ariaLabel: edgeName(el, elements),
        deletable: false,
        data: { element: el },
      });
      continue;
    }
    const inFrame = el.kind !== "frame" && el.frame !== null && elements.get(el.frame)?.kind === "frame";
    nodes.push({
      id: el.id,
      type: el.kind,
      position: { x: el.x, y: el.y },
      ...(inFrame ? { parentId: el.frame!, extent: CHILD_EXTENT } : {}),
      ...(el.kind === "frame" ? { dragHandle: `.${FRAME_GRIP_CLASS}` } : {}),
      width: el.w,
      height: el.h,
      zIndex: stacking.get(el.id) ?? 0,
      draggable: !isFixed(el, elements, opts.guest),
      deletable: false,
      ariaLabel: nodeName(el, elements),
      data: { element: el },
    });
  }
  return { nodes, edges };
}

const sameExtent = (a: CanvasNode["extent"], b: CanvasNode["extent"]) => a === b || (Array.isArray(a) && Array.isArray(b) && a.flat().every((n, i) => n === b.flat()[i]));

/**
 * The next nodes with what React Flow itself keeps on a node carried over from the current ones:
 * the selection, the measured size and the drag and resize flags. A node in `live`, the ids in a
 * gesture, also keeps its position, size and extent, so a poll never moves what the person is
 * dragging. A node that did not change is the same object as before, so React Flow does not draw it again.
 */
export function mergeNodes(current: readonly CanvasNode[], next: readonly CanvasNode[], live: ReadonlySet<string> = new Set()): CanvasNode[] {
  const byId = new Map(current.map((n) => [n.id, n]));
  return next.map((n) => {
    const cur = byId.get(n.id);
    if (!cur) return n;
    const keep = live.has(n.id);
    const position = keep ? cur.position : n.position;
    const width = keep ? cur.width : n.width;
    const height = keep ? cur.height : n.height;
    const extent = keep ? cur.extent : n.extent;
    const same =
      cur.data.element === n.data.element &&
      cur.type === n.type &&
      cur.position.x === position.x &&
      cur.position.y === position.y &&
      cur.width === width &&
      cur.height === height &&
      cur.parentId === n.parentId &&
      sameExtent(cur.extent, extent) &&
      cur.zIndex === n.zIndex &&
      cur.draggable === n.draggable &&
      cur.ariaLabel === n.ariaLabel;
    if (same) return cur;
    const merged: CanvasNode = { ...n, position, width, height, extent };
    if (extent === undefined) delete merged.extent;
    for (const key of ["selected", "dragging", "resizing", "measured"] as const) if (cur[key] !== undefined) Object.assign(merged, { [key]: cur[key] });
    return merged;
  });
}

/** The next edges with the selection carried over, and an unchanged edge as the same object. */
export function mergeEdges(current: readonly CanvasEdge[], next: readonly CanvasEdge[]): CanvasEdge[] {
  const byId = new Map(current.map((e) => [e.id, e]));
  return next.map((e) => {
    const cur = byId.get(e.id);
    if (!cur) return e;
    if (cur.data?.element === e.data?.element && cur.source === e.source && cur.target === e.target && cur.ariaLabel === e.ariaLabel) return cur;
    return cur.selected === undefined ? e : { ...e, selected: cur.selected };
  });
}

// ── Geometry of what is on screen ────────────────────────────────────────────

/** The box of every node in canvas coordinates, from the nodes as React Flow holds them now, so it follows a drag. */
export function nodeBoxes(nodes: readonly CanvasNode[]): Map<string, Box> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, Box>();
  for (const n of nodes) {
    const parent = n.parentId === undefined ? undefined : byId.get(n.parentId);
    out.set(n.id, {
      x: n.position.x + (parent?.position.x ?? 0),
      y: n.position.y + (parent?.position.y ?? 0),
      w: n.width ?? n.measured?.width ?? n.data.element.w,
      h: n.height ?? n.measured?.height ?? n.data.element.h,
    });
  }
  return out;
}

/** The path and label point of every edge, by the same function the static view uses, from the nodes as they are now. */
export function edgeGeometry(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]): Map<string, ConnectorGeometry> {
  const boxes = nodeBoxes(nodes);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const endOf = (id: string): ConnectorEnd | null => {
    const box = boxes.get(id);
    const node = byId.get(id);
    return box && node ? { ...box, id, outline: outlineOf(node.data.element) } : null;
  };
  const obstacles = nodes.filter((n) => n.type !== "frame").map((n) => ({ id: n.id, ...boxes.get(n.id)! }));
  return layoutConnectors(
    edges.flatMap((e) => (e.data ? [e.data.element] : [])),
    endOf,
    obstacles,
  );
}

/** The rows of the outline panel, in reading order, as the static view's script reads them from its HTML. */
export function outlineRows(elements: Elements): CanvasRow[] {
  const list = [...elements.values()];
  const layout = canvasLayout(list);
  const frameKey = (id: string): string | null => {
    const el = elements.get(id);
    if (!el) return null;
    if (el.kind === "frame") return el.id;
    return el.frame !== null && elements.get(el.frame)?.kind === "frame" ? el.frame : null;
  };
  return readingOrder(list).map((el) => {
    let box: Box;
    if (el.kind === "connector") {
      const ends = [elements.get(el.from), elements.get(el.to)].filter((e): e is CanvasElement => e !== undefined).map((e) => layout.boxOf(e));
      const left = Math.min(...ends.map((b) => b.x), Infinity);
      const top = Math.min(...ends.map((b) => b.y), Infinity);
      box = ends.length ? { x: left, y: top, w: Math.max(...ends.map((b) => b.x + b.w)) - left, h: Math.max(...ends.map((b) => b.y + b.h)) - top } : { x: 0, y: 0, w: 0, h: 0 };
    } else box = layout.boxOf(el);
    return {
      id: el.id,
      kind: el.kind,
      frame: el.kind === "frame" ? null : el.kind === "connector" ? frameKey(el.from) : frameKey(el.id),
      label: elementLabel(el, elements),
      locked: el.locked,
      seq: el.seq,
      by: el.updatedBy,
      box,
    };
  });
}

/** Every element id in reading order: the order of Tab, Home and End on the canvas (10.2). */
export function focusOrder(elements: Elements): string[] {
  return readingOrder([...elements.values()]).map((e) => e.id);
}

/** The frame ids in reading order: the order of Page Down and Page Up (10.2). */
export function frameOrder(elements: Elements): string[] {
  return readingOrder([...elements.values()].filter((e) => e.kind === "frame")).map((e) => e.id);
}

// ── Frames under a point ─────────────────────────────────────────────────────

const byZ = (a: CanvasElement, b: CanvasElement) =>
  a.z - b.z || (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const inside = (p: Point, b: Box) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const centreOf = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const snapTo = (n: number, snap: boolean) => (snap ? Math.round(n / GRID) * GRID : Math.round(n)) + 0;

/**
 * The frame under a point in canvas coordinates, the topmost when frames overlap, or null. This is
 * the one rule that picks the frame of a new or dropped element (8.5): the frame under its centre.
 * A locked frame is no target for a guest. `boxes` gives frames that are moving their new boxes.
 */
export function frameAt(elements: Elements, point: Point, opts: { guest?: boolean; boxes?: ReadonlyMap<string, Box> } = {}): FrameElement | null {
  let best: FrameElement | null = null;
  for (const el of elements.values()) {
    if (el.kind !== "frame" || (opts.guest && el.locked)) continue;
    if (inside(point, opts.boxes?.get(el.id) ?? el) && (!best || byZ(best, el) < 0)) best = el;
  }
  return best;
}

/** Where a box given in canvas coordinates goes: the frame under its centre and the place inside it, on the grid unless `snap` is false. */
export function placeIn(elements: Elements, box: Box, opts: { guest?: boolean; snap?: boolean } = {}): { frame: string | null; x: number; y: number } {
  const frame = frameAt(elements, centreOf(box), opts);
  const snap = opts.snap !== false;
  if (!frame) return { frame: null, x: snapTo(box.x, snap), y: snapTo(box.y, snap) };
  return { frame: frame.id, ...clampToFrame({ x: snapTo(box.x - frame.x, snap), y: snapTo(box.y - frame.y, snap) }) };
}

// ── Selection ────────────────────────────────────────────────────────────────

/**
 * The selection as gestures act on it (8.6): when a frame is selected its children and their
 * connectors are dropped, because move, copy, duplicate and delete act on the frame with everything
 * in it. Ids that are not on the canvas are dropped too.
 */
export function selectionRoots(elements: Elements, ids: Iterable<string>): string[] {
  const all = [...new Set(ids)].filter((id) => elements.has(id));
  const frames = new Set(all.filter((id) => elements.get(id)!.kind === "frame"));
  return all.filter((id) => {
    const el = elements.get(id)!;
    return el.frame === null || !frames.has(el.frame);
  });
}

// ── A gesture back to ops ────────────────────────────────────────────────────

export type MoveOptions = {
  /** False while Alt is held: the place is a whole number, off the grid. */
  snap?: boolean;
  /** True while Cmd/Ctrl is held: a child is free of its frame and may leave it. */
  free?: boolean;
  guest?: boolean;
  /**
   * Where the lead was on the canvas when the gesture began (`startOf`). Without it, where `elements`
   * has it now, which is another place when someone moved it under the gesture.
   */
  start?: Point;
};

/** The frame a node is drawn in: the element's frame when that is a frame on the canvas, as `toFlow` decides it. */
const parentOf = (elements: Elements, id: string): CanvasElement | undefined => {
  const el = elements.get(id);
  const frame = el && el.kind !== "frame" && el.frame !== null ? elements.get(el.frame) : undefined;
  return frame?.kind === "frame" ? frame : undefined;
};

/** The top left of an element on the canvas, as the screen had it. For `MoveOptions.start`. */
export function startOf(elements: Elements, id: string): Point | undefined {
  const el = elements.get(id);
  if (!el) return undefined;
  const parent = parentOf(elements, id);
  return { x: (parent?.x ?? 0) + el.x, y: (parent?.y ?? 0) + el.y };
}

/**
 * A node's position at the end of a gesture, for the frame the element is in now (9.3). React Flow
 * reports it relative to the frame the screen drew the element in, which is the frame it had when the
 * gesture began (`held`). Someone may have moved it to another frame meanwhile (`now`): the numbers of
 * one frame must never be written into another, so the place under the pointer is worked out on the
 * canvas and given relative to the new frame.
 */
export function rebased(held: Elements, now: Elements, id: string, position: Point): Point {
  const was = parentOf(held, id);
  const is = parentOf(now, id);
  return { x: position.x + (was?.x ?? 0) - (is?.x ?? 0), y: position.y + (was?.y ?? 0) - (is?.y ?? 0) };
}

/**
 * The ops of a finished drag or key move (8.6, 9.3). `lead` is the node under the pointer with the
 * position React Flow reports for it, which is relative to its frame for a child. Its top left snaps
 * to the 8 px grid of its parent, and the other selected elements keep their offsets to it. A loose
 * element whose centre is over a frame moves into that frame. A child stays inside its frame unless
 * `free` is set, and then joins the frame under its centre or becomes loose. Every op carries
 * `frame`, `x` and `y` together. Elements that did not move, and those this person may not move, get no op.
 */
export function moveOps(elements: Elements, lead: { id: string; x: number; y: number }, ids: Iterable<string>, opts: MoveOptions = {}): SetOp[] {
  const leadEl = elements.get(lead.id);
  if (!leadEl || leadEl.kind === "connector") return [];
  const snap = opts.snap !== false;
  const moving = selectionRoots(elements, [lead.id, ...ids])
    .map((id) => elements.get(id)!)
    .filter((el): el is Placed => el.kind !== "connector" && !isFixed(el, elements, opts.guest));
  if (!moving.includes(leadEl)) return [];

  const origin = (frame: string | null, boxes?: ReadonlyMap<string, Box>): Point => {
    const f = frame === null ? undefined : (boxes?.get(frame) ?? elements.get(frame));
    return f ? { x: f.x, y: f.y } : { x: 0, y: 0 };
  };
  const targetOf = (el: Placed, box: Box, boxes: ReadonlyMap<string, Box>): string | null => {
    if (el.kind === "frame") return null;
    if (el.frame !== null && !opts.free && elements.get(el.frame)?.kind === "frame") return el.frame;
    return frameAt(elements, centreOf(box), { guest: opts.guest, boxes })?.id ?? null;
  };

  // The lead first: its drop decides how far everything moved.
  const was = absoluteBox(leadEl, elements);
  const from = origin(leadEl.kind === "frame" ? null : leadEl.frame);
  const dropped: Box = { x: from.x + lead.x, y: from.y + lead.y, w: leadEl.w, h: leadEl.h };
  const none = new Map<string, Box>();
  const leadFrame = targetOf(leadEl, dropped, none);
  const at = origin(leadFrame);
  let rel = { x: snapTo(dropped.x - at.x, snap), y: snapTo(dropped.y - at.y, snap) };
  if (leadFrame !== null) rel = clampToFrame(rel);
  // How far the pointer took it: from where the gesture began, which is where it is unless someone moved it meanwhile.
  const start = opts.start ?? was;
  const dx = at.x + rel.x - start.x;
  const dy = at.y + rel.y - start.y;

  // Frames that move take their new boxes into the test for what lands in them.
  const boxes = new Map<string, Box>();
  for (const el of moving) if (el.kind === "frame") boxes.set(el.id, { x: el.x + dx, y: el.y + dy, w: el.w, h: el.h });

  const ops: SetOp[] = [];
  for (const el of moving) {
    let frame: string | null;
    let place: Point;
    if (el === leadEl) {
      frame = leadFrame;
      place = rel;
    } else {
      const old = absoluteBox(el, elements);
      const now = { x: old.x + dx, y: old.y + dy, w: el.w, h: el.h };
      frame = targetOf(el, now, boxes);
      // A frame that moved in this gesture carries its origin with it.
      const o = origin(frame, boxes);
      place = { x: Math.round(now.x - o.x), y: Math.round(now.y - o.y) };
      if (frame !== null) place = clampToFrame(place);
    }
    if (frame !== el.frame || place.x !== el.x || place.y !== el.y) ops.push({ op: "set", id: el.id, frame, x: place.x, y: place.y });
  }
  return ops;
}

/** The smallest size an element may have: the minimum of its kind, and for a frame what its children need (8.6). */
export function minSizeOf(elements: Elements, id: string): Size {
  const el = elements.get(id);
  if (!el) return { w: 0, h: 0 };
  const min = MIN_SIZE[el.kind];
  return el.kind === "frame" ? fitSize(min, frameChildren(elements, id)) : { ...min };
}

/**
 * The op of a finished resize. `box` is the node's position and size as React Flow reports them,
 * relative to its frame for a child. Each edge that moved snaps to the grid, the size stays at or
 * above the minimum, and a child stays inside its frame. Null when nothing changed.
 */
export function resizeOp(elements: Elements, id: string, box: Box, opts: { snap?: boolean } = {}): SetOp | null {
  const el = elements.get(id);
  if (!el || el.kind === "connector") return null;
  const snap = opts.snap !== false;
  const min = minSizeOf(elements, id);
  const child = el.kind !== "frame" && el.frame !== null;
  const edge = (was: number, now: number) => (Math.round(now) === was ? was : snapTo(now, snap));
  let left = edge(el.x, box.x);
  let top = edge(el.y, box.y);
  let right = edge(el.x + el.w, box.x + box.w);
  let bottom = edge(el.y + el.h, box.y + box.h);
  if (child) {
    left = Math.max(0, left);
    top = Math.max(FRAME_HEADER, top);
  }
  // The edge that moved gives way to the minimum size.
  if (right - left < min.w) {
    if (left !== el.x && right === el.x + el.w) left = right - min.w;
    else right = left + min.w;
  }
  if (bottom - top < min.h) {
    if (top !== el.y && bottom === el.y + el.h) top = bottom - min.h;
    else bottom = top + min.h;
  }
  const next = { x: left, y: top, w: right - left, h: bottom - top };
  if (next.x === el.x && next.y === el.y && next.w === el.w && next.h === el.h) return null;
  return { op: "set", id, frame: el.frame, ...next };
}

/**
 * "Move to frame" (8.6): the element keeps its place on the screen, so its coordinates are converted
 * and sent with the frame. An element that is nowhere over the frame it moves to has no place there
 * to keep: it goes without coordinates and the frame's layout places it, where keeping its place
 * would stretch the frame across the canvas. `frame` null makes it loose. Null when it is there
 * already or cannot move.
 */
export function reframeOp(elements: Elements, id: string, frame: string | null): SetOp | null {
  const el = elements.get(id);
  if (!el || el.kind === "frame" || el.kind === "connector" || el.frame === frame) return null;
  const target = frame === null ? null : elements.get(frame);
  if (frame !== null && target?.kind !== "frame") return null;
  const abs = absoluteBox(el, elements);
  if (!target) return { op: "set", id, frame, x: Math.round(abs.x), y: Math.round(abs.y) };
  const over = abs.x < target.x + target.w && target.x < abs.x + abs.w && abs.y < target.y + target.h && target.y < abs.y + abs.h;
  if (!over) return { op: "set", id, frame };
  return { op: "set", id, frame, ...clampToFrame({ x: Math.round(abs.x - target.x), y: Math.round(abs.y - target.y) }) };
}

/**
 * "Bring to front" and "Send to back" (5.4): the highest `z` among the siblings plus 1, or the
 * lowest minus 1. Several elements keep their order among themselves. Connectors have no layer.
 */
export function layerOps(elements: Elements, ids: Iterable<string>, to: "front" | "back"): SetOp[] {
  const picked = [...new Set(ids)].map((id) => elements.get(id)).filter((e): e is Placed => e !== undefined && e.kind !== "connector");
  const chosen = new Set(picked.map((e) => e.id));
  const groupOf = (e: CanvasElement) => (e.kind === "frame" || e.frame === null ? null : e.frame);
  const ops: SetOp[] = [];
  for (const group of new Set(picked.map(groupOf))) {
    const mine = picked.filter((e) => groupOf(e) === group).sort(byZ);
    const others = [...elements.values()].filter((e) => e.kind !== "connector" && groupOf(e) === group && !chosen.has(e.id)).map((e) => e.z);
    const start = to === "front" ? Math.max(0, ...others) + 1 : Math.min(0, ...others) - mine.length;
    mine.forEach((e, i) => {
      if (e.z !== start + i) ops.push({ op: "set", id: e.id, z: start + i });
    });
  }
  return ops;
}

export type Removal = {
  /** One `remove` op, or none. */
  ops: CanvasOp[];
  /** The elements named in the op. */
  roots: string[];
  /** Everything that goes: the roots, the children of the frames among them, and the connectors that lose an end. */
  removed: string[];
  /** How many of `removed` are connectors. */
  connectors: number;
  /** Selected elements that stay because they, or something they would take with them, are locked (edge case 134). */
  kept: number;
};

/**
 * The removal of a selection (8.6 Delete). The editor lets nobody delete a locked element (5.11), so
 * an element stays when it is locked, when removing it would take a locked element with it, or, for a
 * guest, when its frame is locked.
 */
export function removalOf(elements: Elements, ids: Iterable<string>, opts: { guest?: boolean } = {}): Removal {
  const selected = selectionRoots(elements, ids);
  const roots = selected.filter((id) => cascadeOf(elements, [id]).every((gone) => !isFixed(elements.get(gone)!, elements, opts.guest)));
  const removed = cascadeOf(elements, roots);
  return {
    ops: roots.length ? [roots.length === 1 ? { op: "remove", id: roots[0] } : { op: "remove", ids: roots }] : [],
    roots,
    removed,
    connectors: removed.filter((id) => elements.get(id)!.kind === "connector").length,
    kept: selected.length - roots.length,
  };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * The toast for a delete that removed more than one row (8.13): "Removed frame Checkout with 12
 * elements and 3 connectors". Null when one row went, which needs no toast. Call it with the
 * elements as they were before the removal.
 */
export function removalText(removal: Removal, elements: Elements): string | null {
  if (removal.removed.length < 2) return null;
  const boxes = removal.removed.length - removal.connectors;
  const connectors = removal.connectors ? count(removal.connectors, "connector") : "";
  const root = removal.roots.length === 1 ? elements.get(removal.roots[0]) : undefined;
  if (root?.kind === "frame") {
    const inside = [boxes > 1 ? count(boxes - 1, "element") : "", connectors].filter(Boolean).join(" and ");
    return `Removed frame ${cut(root.title)}${inside ? ` with ${inside}` : ""}`;
  }
  return `Removed ${[boxes ? count(boxes, "element") : "", connectors].filter(Boolean).join(" and ")}`;
}

/** "1 locked element was kept." (edge case 134), or null when nothing was kept. */
export function keptText(kept: number): string | null {
  return kept ? `${count(kept, "locked element")} ${kept === 1 ? "was" : "were"} kept.` : null;
}
