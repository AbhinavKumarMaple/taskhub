import { describe, expect, it } from "vitest";
import { connectorPath } from "@/lib/canvas/geometry";
import {
  CHILD_EXTENT,
  edgeGeometry,
  edgeName,
  focusOrder,
  frameAt,
  frameOrder,
  keptText,
  layerOps,
  mergeEdges,
  mergeNodes,
  minSizeOf,
  moveOps,
  movedMessage,
  nodeBoxes,
  nodeName,
  outlineRows,
  placeIn,
  rebased,
  reframeOp,
  removalOf,
  removalText,
  resizeOp,
  selectionRoots,
  startOf,
  toFlow,
} from "./mapping";
import { canvas, connector, frame, image, note, shape } from "./test-helpers";

const flow = frame("checkout-flow", { title: "Checkout", x: 1040, y: 0, z: 1 });
const t12 = frame("T-12", { title: "T-12 Checkout page", x: 0, y: 0, z: 0 });
const cart = shape("co-cart", { frame: "checkout-flow", x: 24, y: 56, label: "Cart", z: 1 });
const valid = shape("co-valid", { frame: "checkout-flow", x: 260, y: 96, label: "Card valid?", shape: "diamond", w: 176, h: 96, z: 2 });
const why = note("n1", { frame: "T-12", x: 24, y: 56, text: "**Why**: the old button was below the fold." });
const logo = image("logo", { x: 2200, y: 40, alt: "Logo sketch, a shopping bag with a tick", z: 2 });
const yes = connector("co-cart-co-valid", "co-cart", "co-valid", { frame: "checkout-flow", label: "yes" });
const all = canvas(logo, yes, valid, why, cart, flow, t12);

describe("toFlow", () => {
  const { nodes, edges } = toFlow(all);

  it("makes a node of everything but a connector, in reading order with each frame before its children", () => {
    expect(nodes.map((n) => n.id)).toEqual(["T-12", "n1", "checkout-flow", "co-cart", "co-valid", "logo"]);
    expect(focusOrder(all)).toEqual(["T-12", "n1", "checkout-flow", "co-cart", "co-valid", "co-cart-co-valid", "logo"]);
    expect(frameOrder(all)).toEqual(["T-12", "checkout-flow"]);
  });

  it("maps the fields of 8.1: type, position, parent, extent and size", () => {
    const node = nodes.find((n) => n.id === "co-valid")!;
    expect(node).toMatchObject({ type: "shape", position: { x: 260, y: 96 }, parentId: "checkout-flow", extent: CHILD_EXTENT, width: 176, height: 96, draggable: true, deletable: false });
    expect(node.data.element).toBe(valid);
    expect(CHILD_EXTENT).toEqual([[0, 40], [Infinity, Infinity]]);
    const frameNode = nodes.find((n) => n.id === "T-12")!;
    expect(frameNode).toMatchObject({ type: "frame", position: { x: 0, y: 0 }, width: 960, height: 540, dragHandle: ".cv-frame-grip" });
    expect(frameNode).not.toHaveProperty("parentId");
    expect(frameNode).not.toHaveProperty("extent");
    expect(nodes.find((n) => n.id === "logo")).not.toHaveProperty("parentId");
  });

  it("takes zIndex from the paint order and never from z", () => {
    const z = Object.fromEntries(nodes.map((n) => [n.id, n.zIndex]));
    // Frames and loose elements share one order: T-12, checkout-flow, logo.
    expect(z).toEqual({ "T-12": 0, n1: 20001, "checkout-flow": 1, "co-cart": 22001, "co-valid": 22002, logo: 24000 });
    expect(edges.map((e) => e.zIndex)).toEqual([10000]);
    // A negative or fractional z changes the order and not the kind of number.
    const odd = toFlow(canvas(shape("a", { z: -3.5 }), shape("b", { z: 0.25 }), shape("c", { z: -1e6 })));
    expect(Object.fromEntries(odd.nodes.map((n) => [n.id, n.zIndex]))).toEqual({ c: 20000, a: 22000, b: 24000 });
  });

  it("maps a connector to an edge of the one type, named for a screen reader", () => {
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ id: "co-cart-co-valid", type: "connector", source: "co-cart", target: "co-valid", interactionWidth: 20, ariaLabel: "Connector: Cart to Card valid?, yes" });
    expect(edges[0].data!.element).toBe(yes);
  });

  it("leaves out a connector that lacks an end and draws a child of a missing frame loose", () => {
    const odd = toFlow(canvas(shape("a", { frame: "gone", x: 8, y: 48 }), connector("a-x", "a", "x")));
    expect(odd.edges).toEqual([]);
    expect(odd.nodes[0]).not.toHaveProperty("parentId");
  });

  it("names nodes as the outline names its rows, with kind and frame (10.7)", () => {
    expect(nodeName(valid, all)).toBe("Shape, diamond: Card valid?, in frame Checkout");
    expect(nodeName(logo, all)).toBe("Image: Logo sketch, a shopping bag with a tick");
    // The count of the frame's row in the outline: its two shapes and their connector.
    expect(nodeName(flow, all)).toBe("Frame: Checkout, 3 elements");
    expect(nodeName(shape("co-x1", { locked: true }), all)).toBe("Shape, rectangle: co-x1, locked");
    expect(nodeName(why, all)).toBe("Note: Why: the old button was below the fold., in frame T-12 Checkout page");
    expect(edgeName({ ...yes, locked: true }, all)).toBe("Connector: Cart to Card valid?, yes, locked");
    expect(movedMessage("Card valid?", 1300.4, 96)).toBe("Moved Card valid? to 1300, 96");
  });

  it("makes a locked element fixed, and for a guest everything in a locked frame", () => {
    const locked = canvas({ ...flow, locked: true }, cart, { ...valid, locked: true });
    const forOwner = toFlow(locked).nodes;
    expect(Object.fromEntries(forOwner.map((n) => [n.id, n.draggable]))).toEqual({ "checkout-flow": false, "co-cart": true, "co-valid": false });
    const forGuest = toFlow(locked, { guest: true }).nodes;
    expect(forGuest.every((n) => n.draggable === false)).toBe(true);
  });

  it("works with ids that are names on Object.prototype", () => {
    const odd = toFlow(canvas(frame("constructor"), shape("toString", { frame: "constructor", x: 24, y: 56 }), shape("valueOf"), connector("hasOwnProperty", "toString", "valueOf")));
    expect(odd.nodes.map((n) => n.id)).toEqual(["constructor", "toString", "valueOf"]);
    expect(odd.nodes[1].parentId).toBe("constructor");
    expect(odd.edges[0]).toMatchObject({ source: "toString", target: "valueOf" });
  });
});

describe("merging into what React Flow holds", () => {
  it("keeps an unchanged node as the same object and carries the selection over", () => {
    const first = toFlow(all).nodes.map((n) => (n.id === "co-cart" ? { ...n, selected: true, measured: { width: 160, height: 72 } } : n));
    const moved = canvas(logo, yes, valid, why, { ...cart, x: 48 }, flow, t12);
    const next = mergeNodes(first, toFlow(moved).nodes);
    expect(next.find((n) => n.id === "co-valid")).toBe(first.find((n) => n.id === "co-valid"));
    expect(next.find((n) => n.id === "co-cart")).toMatchObject({ position: { x: 48, y: 56 }, selected: true, measured: { width: 160, height: 72 } });
    expect(mergeNodes(first, toFlow(all).nodes)).toEqual(first);
  });

  it("does not move or resize a node that is in a gesture", () => {
    const dragging = toFlow(all).nodes.map((n) => (n.id === "co-cart" ? { ...n, position: { x: 500, y: 300 }, dragging: true } : n));
    const remote = canvas(logo, yes, valid, why, { ...cart, x: 48, label: "Basket" }, flow, t12);
    const next = mergeNodes(dragging, toFlow(remote).nodes, new Set(["co-cart"]));
    const node = next.find((n) => n.id === "co-cart")!;
    expect(node).toMatchObject({ position: { x: 500, y: 300 }, dragging: true });
    // What it shows still follows the canvas.
    expect(node.data.element).toMatchObject({ label: "Basket" });
  });

  it("drops nodes that are gone and adds new ones", () => {
    const first = toFlow(all).nodes;
    const next = mergeNodes(first, toFlow(canvas(t12, why, shape("new"))).nodes);
    expect(next.map((n) => n.id)).toEqual(["T-12", "n1", "new"]);
  });

  it("keeps an unchanged edge and its selection", () => {
    const first = toFlow(all).edges.map((e) => ({ ...e, selected: true }));
    expect(mergeEdges(first, toFlow(all).edges)[0]).toBe(first[0]);
    const relabelled = canvas(logo, { ...yes, label: "no" }, valid, why, cart, flow, t12);
    expect(mergeEdges(first, toFlow(relabelled).edges)[0]).toMatchObject({ selected: true, ariaLabel: "Connector: Cart to Card valid?, no" });
  });
});

describe("geometry from the nodes on screen", () => {
  it("gives boxes in canvas coordinates and follows a drag", () => {
    const { nodes, edges } = toFlow(all);
    expect(nodeBoxes(nodes).get("co-valid")).toEqual({ x: 1300, y: 96, w: 176, h: 96 });
    const dragged = nodes.map((n) => (n.id === "checkout-flow" ? { ...n, position: { x: 2000, y: 400 } } : n));
    expect(nodeBoxes(dragged).get("co-valid")).toEqual({ x: 2260, y: 496, w: 176, h: 96 });
    // The same path the static view draws.
    const expected = connectorPath({ id: "co-cart", x: 1064, y: 56, w: 160, h: 72, outline: "box" }, { id: "co-valid", x: 1300, y: 96, w: 176, h: 96, outline: "diamond" }, "elbow", 0, 1);
    expect(edgeGeometry(nodes, edges).get("co-cart-co-valid")).toEqual(expected);
  });

  it("lists the rows of the outline with their frame, label and box from the top left of the content", () => {
    const rows = outlineRows(canvas(...[...all.values()].map((e) => (e.id === "T-12" ? { ...e, x: -200, y: -100 } : e))));
    expect(rows.map((r) => [r.id, r.kind, r.frame])).toEqual([
      ["T-12", "frame", null],
      ["n1", "note", "T-12"],
      ["checkout-flow", "frame", null],
      ["co-cart", "shape", "checkout-flow"],
      ["co-valid", "shape", "checkout-flow"],
      ["co-cart-co-valid", "connector", "checkout-flow"],
      ["logo", "image", null],
    ]);
    expect(rows[0]).toMatchObject({ label: "T-12 Checkout page", box: { x: 0, y: 0, w: 960, h: 540 }, by: "claude:shop", seq: 1, locked: false });
    expect(rows[1].box).toEqual({ x: 24, y: 56, w: 280, h: 64 });
    expect(rows[5]).toMatchObject({ label: "Cart to Card valid?, yes", box: { x: 1264, y: 156, w: 412, h: 136 } });
  });
});

describe("the frame under a point", () => {
  it("picks the frame under the centre, the topmost when two overlap, and none for a guest when it is locked", () => {
    const over = frame("over", { x: 800, y: 0, z: 5 });
    const els = canvas(t12, over, { ...flow, locked: true });
    expect(frameAt(els, { x: 100, y: 100 })?.id).toBe("T-12");
    expect(frameAt(els, { x: 900, y: 100 })?.id).toBe("over");
    expect(frameAt(els, { x: 5000, y: 100 })).toBeNull();
    expect(frameAt(els, { x: 1900, y: 100 })?.id).toBe("checkout-flow");
    expect(frameAt(els, { x: 1900, y: 100 }, { guest: true })).toBeNull();
  });

  it("places a new box in the frame under its centre, on the grid and below the title bar", () => {
    expect(placeIn(all, { x: 1143, y: 211, w: 160, h: 72 })).toEqual({ frame: "checkout-flow", x: 104, y: 208 });
    expect(placeIn(all, { x: 1143, y: 211, w: 160, h: 72 }, { snap: false })).toEqual({ frame: "checkout-flow", x: 103, y: 211 });
    expect(placeIn(all, { x: 1050, y: 4, w: 160, h: 72 })).toEqual({ frame: "checkout-flow", x: 8, y: 40 });
    expect(placeIn(all, { x: 3003, y: 1001, w: 280, h: 44 })).toEqual({ frame: null, x: 3000, y: 1000 });
  });
});

describe("a drag back to ops", () => {
  it("moves a child inside its frame, snapped to the frame's grid, with frame, x and y together", () => {
    expect(moveOps(all, { id: "co-cart", x: 101, y: 203 }, [])).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 104, y: 200 }]);
    // Alt turns snapping off.
    expect(moveOps(all, { id: "co-cart", x: 101.4, y: 203 }, [], { snap: false })).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 101, y: 203 }]);
  });

  it("writes nothing for a drag that ends where it began", () => {
    expect(moveOps(all, { id: "co-cart", x: 25, y: 57 }, [])).toEqual([]);
  });

  it("keeps a child inside its frame: not past the left edge and not above the title bar", () => {
    expect(moveOps(all, { id: "co-cart", x: -60, y: 10 }, [])).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 0, y: 40 }]);
  });

  it("moves a loose element whose centre is over a frame into that frame, in one op (edge case 214)", () => {
    // The centre of the image lands at 1340, 320, which is over checkout-flow.
    expect(moveOps(all, { id: "logo", x: 1180, y: 200 }, [])).toEqual([{ op: "set", id: "logo", frame: "checkout-flow", x: 144, y: 200 }]);
    // Its corner over the frame is not enough.
    expect(moveOps(all, { id: "logo", x: 1900, y: 200 }, [])).toEqual([{ op: "set", id: "logo", frame: null, x: 1904, y: 200 }]);
  });

  it("drops an element where the pointer is when someone changed its frame under the drag (9.3)", () => {
    // The screen still has the image loose, as it was when the drag began. A chat has put it into T-12 meanwhile.
    const held = all;
    const now = canvas(...[...all.values()].map((e) => (e.id === "logo" ? { ...logo, frame: "T-12", x: 24, y: 184 } : e)));
    // React Flow reports the drop in the coordinates the screen drew it in: loose, at 2260, 0.
    const at = rebased(held, now, "logo", { x: 2260, y: 0 });
    expect(at).toEqual({ x: 2260, y: 0 });
    // Without the start of the gesture the loose numbers would be read as T-12's, and T-12 would stretch to hold them.
    expect(moveOps(now, { id: "logo", x: 2260, y: 0 }, [])).toEqual([{ op: "set", id: "logo", frame: "T-12", x: 2264, y: 40 }]);
    // A frame that changed under the drag does not hold the element: it lands under the pointer, loose here.
    const ops = moveOps(now, { id: "logo", ...at }, ["logo", "co-cart"], { free: true, start: startOf(held, "logo") });
    expect(ops[0]).toEqual({ op: "set", id: "logo", frame: null, x: 2264, y: 0 });
    // The other selected element moved as far as the pointer did, 64 right and 40 up, not as far as the chat's change.
    expect(ops[1]).toEqual({ op: "set", id: "co-cart", frame: "checkout-flow", x: 88, y: 40 });

    // The other way round: the screen drew a child of checkout-flow, which a chat made loose meanwhile.
    const loose = canvas(...[...all.values()].map((e) => (e.id === "co-cart" ? { ...cart, frame: null, x: 500, y: 500 } : e)));
    const dropped = rebased(all, loose, "co-cart", { x: 104, y: 200 });
    expect(dropped).toEqual({ x: 1144, y: 200 });
    expect(startOf(all, "co-cart")).toEqual({ x: 1064, y: 56 });
    expect(moveOps(loose, { id: "co-cart", ...dropped }, [], { start: startOf(all, "co-cart") })).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 104, y: 200 }]);
  });

  it("lets a child leave its frame only with Cmd or Ctrl held: loose, or into the frame under it", () => {
    const away = { id: "co-cart", x: 1500, y: 700 };
    expect(moveOps(all, away, [])).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 1504, y: 704 }]);
    expect(moveOps(all, away, [], { free: true })).toEqual([{ op: "set", id: "co-cart", frame: null, x: 2544, y: 704 }]);
    // Dropped over the other frame: the position is converted to that frame.
    expect(moveOps(all, { id: "co-cart", x: -900, y: 100 }, [], { free: true })).toEqual([{ op: "set", id: "co-cart", frame: "T-12", x: 144, y: 104 }]);
    // Free, and dropped back inside its own frame.
    expect(moveOps(all, { id: "co-cart", x: 100, y: 100 }, [], { free: true })).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 104, y: 104 }]);
  });

  it("moves a frame with one op and leaves its children alone", () => {
    expect(moveOps(all, { id: "checkout-flow", x: 1203, y: 99 }, ["co-cart", "co-valid"])).toEqual([{ op: "set", id: "checkout-flow", frame: null, x: 1200, y: 96 }]);
  });

  it("moves a selection by what the element under the pointer moved, each inside its own frame", () => {
    const off = canvas(...[...all.values()].map((e) => (e.id === "co-valid" ? { ...e, x: 263, y: 99 } : e)));
    // The lead snaps, the others keep their offsets to it, also across frames.
    expect(moveOps(off, { id: "co-cart", x: 60, y: 70 }, ["co-valid", "n1", "logo"])).toEqual([
      { op: "set", id: "co-cart", frame: "checkout-flow", x: 64, y: 72 },
      { op: "set", id: "co-valid", frame: "checkout-flow", x: 303, y: 115 },
      { op: "set", id: "n1", frame: "T-12", x: 64, y: 72 },
      { op: "set", id: "logo", frame: null, x: 2240, y: 56 },
    ]);
  });

  it("drops a loose element into a frame that moved in the same gesture, in that frame's new coordinates", () => {
    const els = canvas(t12, note("loose", { x: 100, y: 100 }));
    // Both are selected and the frame leads: the note keeps its place over the frame.
    expect(moveOps(els, { id: "T-12", x: 400, y: 0 }, ["loose"])).toEqual([
      { op: "set", id: "T-12", frame: null, x: 400, y: 0 },
      { op: "set", id: "loose", frame: "T-12", x: 100, y: 100 },
    ]);
  });

  it("moves nothing that is locked, and for a guest nothing in a locked frame", () => {
    const locked = canvas({ ...flow, locked: true }, cart, { ...valid, locked: true }, logo);
    expect(moveOps(locked, { id: "co-valid", x: 400, y: 200 }, [])).toEqual([]);
    expect(moveOps(locked, { id: "co-cart", x: 104, y: 200 }, ["co-valid"])).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 104, y: 200 }]);
    expect(moveOps(locked, { id: "co-cart", x: 104, y: 200 }, [], { guest: true })).toEqual([]);
    // A guest cannot drop into a locked frame either.
    expect(moveOps(locked, { id: "logo", x: 1180, y: 200 }, [], { guest: true })).toEqual([{ op: "set", id: "logo", frame: null, x: 1184, y: 200 }]);
  });

  it("ignores a connector and an id that is not there", () => {
    expect(moveOps(all, { id: "co-cart-co-valid", x: 5, y: 5 }, [])).toEqual([]);
    expect(moveOps(all, { id: "ghost", x: 5, y: 5 }, ["co-cart"])).toEqual([]);
  });
});

describe("resize, layer, frame and delete", () => {
  it("snaps the edge that moved and keeps the others", () => {
    const odd = canvas(flow, { ...cart, x: 27, y: 59 });
    // The bottom right corner was dragged.
    expect(resizeOp(odd, "co-cart", { x: 27, y: 59, w: 203, h: 99 })).toEqual({ op: "set", id: "co-cart", frame: "checkout-flow", x: 27, y: 59, w: 205, h: 101 });
    // The top left corner was dragged.
    expect(resizeOp(all, "co-cart", { x: 11, y: 45, w: 173, h: 83 })).toEqual({ op: "set", id: "co-cart", frame: "checkout-flow", x: 8, y: 48, w: 176, h: 80 });
    expect(resizeOp(all, "co-cart", { x: 24, y: 56, w: 160, h: 72 })).toBeNull();
  });

  it("never goes below the minimum of the kind, giving way on the edge that moved", () => {
    expect(resizeOp(all, "co-cart", { x: 24, y: 56, w: 10, h: 10 })).toEqual({ op: "set", id: "co-cart", frame: "checkout-flow", x: 24, y: 56, w: 48, h: 32 });
    expect(resizeOp(all, "co-cart", { x: 180, y: 120, w: 4, h: 8 })).toEqual({ op: "set", id: "co-cart", frame: "checkout-flow", x: 136, y: 96, w: 48, h: 32 });
  });

  it("does not make a frame smaller than its children need", () => {
    expect(minSizeOf(all, "checkout-flow")).toEqual({ w: 260 + 176 + 24, h: 96 + 96 + 24 });
    expect(minSizeOf(all, "T-12")).toEqual({ w: 328, h: 144 });
    expect(minSizeOf(canvas(frame("empty")), "empty")).toEqual({ w: 200, h: 120 });
    expect(resizeOp(all, "checkout-flow", { x: 1040, y: 0, w: 300, h: 100 })).toEqual({ op: "set", id: "checkout-flow", frame: null, x: 1040, y: 0, w: 460, h: 216 });
  });

  it("keeps an element's place on the screen when it moves to another frame or out of all frames", () => {
    expect(reframeOp(all, "co-valid", null)).toEqual({ op: "set", id: "co-valid", frame: null, x: 1300, y: 96 });
    const over = new Map(all).set("logo", { ...logo, x: 1900, y: 40 });
    expect(reframeOp(over, "logo", "checkout-flow")).toEqual({ op: "set", id: "logo", frame: "checkout-flow", x: 860, y: 40 });
    // Over the frame's left edge it is brought inside, as the server would.
    const edge = new Map(all).set("logo", { ...logo, x: 900, y: 16 });
    expect(reframeOp(edge, "logo", "checkout-flow")).toEqual({ op: "set", id: "logo", frame: "checkout-flow", x: 0, y: 40 });
    // Nowhere over the frame: it goes without coordinates, and the frame's layout places it.
    expect(reframeOp(all, "logo", "checkout-flow")).toEqual({ op: "set", id: "logo", frame: "checkout-flow" });
    expect(reframeOp(all, "n1", "checkout-flow")).toEqual({ op: "set", id: "n1", frame: "checkout-flow" });
    expect(reframeOp(all, "co-valid", "checkout-flow")).toBeNull();
    expect(reframeOp(all, "co-valid", "co-cart")).toBeNull();
    expect(reframeOp(all, "T-12", "checkout-flow")).toBeNull();
  });

  it("brings to front and sends to back among the siblings, keeping the order of several", () => {
    const third = shape("co-charge", { frame: "checkout-flow", x: 600, y: 56, z: 3 });
    const els = canvas(flow, cart, valid, third, t12, logo);
    expect(layerOps(els, ["co-cart"], "front")).toEqual([{ op: "set", id: "co-cart", z: 4 }]);
    expect(layerOps(els, ["co-charge"], "front")).toEqual([]);
    expect(layerOps(els, ["co-valid", "co-charge"], "back")).toEqual([
      { op: "set", id: "co-valid", z: -2 },
      { op: "set", id: "co-charge", z: -1 },
    ]);
    // A frame is ordered among the frames and the loose elements.
    expect(layerOps(els, ["T-12"], "front")).toEqual([{ op: "set", id: "T-12", z: 3 }]);
  });

  it("acts on a selected frame and not on its children as well", () => {
    expect(selectionRoots(all, ["co-cart", "checkout-flow", "co-cart-co-valid", "n1", "ghost", "n1"])).toEqual(["checkout-flow", "n1"]);
  });

  it("removes a selection in one op and counts what goes with it", () => {
    expect(removalOf(all, ["checkout-flow", "co-cart", "logo"])).toEqual({
      ops: [{ op: "remove", ids: ["checkout-flow", "logo"] }],
      roots: ["checkout-flow", "logo"],
      removed: ["checkout-flow", "logo", "co-valid", "co-cart", "co-cart-co-valid"],
      connectors: 1,
      kept: 0,
    });
    expect(removalOf(all, ["co-cart"]).ops).toEqual([{ op: "remove", id: "co-cart" }]);
  });

  it("words the toast of a delete that removed more than one row", () => {
    expect(removalText(removalOf(all, ["checkout-flow"]), all)).toBe("Removed frame Checkout with 2 elements and 1 connector");
    expect(removalText(removalOf(all, ["T-12"]), all)).toBe("Removed frame T-12 Checkout page with 1 element");
    expect(removalText(removalOf(all, ["co-cart"]), all)).toBe("Removed 1 element and 1 connector");
    expect(removalText(removalOf(all, ["logo", "n1"]), all)).toBe("Removed 2 elements");
    expect(removalText(removalOf(all, ["logo"]), all)).toBeNull();
    expect(keptText(1)).toBe("1 locked element was kept.");
    expect(keptText(3)).toBe("3 locked elements were kept.");
    expect(keptText(0)).toBeNull();
  });

  it("keeps a locked element when Delete is pressed on a selection (edge case 134)", () => {
    const els = canvas(flow, cart, { ...valid, locked: true }, logo);
    const r = removalOf(els, ["co-valid", "logo"]);
    expect(r.ops).toEqual([{ op: "remove", id: "logo" }]);
    expect(r.kept).toBe(1);
    // A frame that holds a locked element stays, and so does an element a locked connector ends on.
    expect(removalOf(els, ["checkout-flow"])).toMatchObject({ ops: [], kept: 1 });
    const tied = canvas(cart, logo, connector("c", "co-cart", "logo", { locked: true }));
    expect(removalOf(tied, ["logo"])).toMatchObject({ ops: [], kept: 1 });
    // For a guest a locked frame protects what is in it.
    const guarded = canvas({ ...flow, locked: true }, cart);
    expect(removalOf(guarded, ["co-cart"]).kept).toBe(0);
    expect(removalOf(guarded, ["co-cart"], { guest: true })).toMatchObject({ ops: [], kept: 1 });
  });
});
