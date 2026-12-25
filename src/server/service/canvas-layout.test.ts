import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as svc from ".";
import { FRAME_ROW_WRAP } from "@/lib/canvas/limits";
import type { CanvasElement } from "@/lib/types";
import { layoutFlow, lineUpFrames, overlapOf, placeChild, placeFrame, placeLoose, restack, shiftNeighbours } from "./canvas-layout";
import { insertAsset, liveById, makeCanvas, ops } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });
const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const shape = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "shape", label: id, ...extra });
const at = (live: Map<string, CanvasElement>, id: string) => [live.get(id)!.x, live.get(id)!.y];
const box = (e: CanvasElement) => ({ x: e.x, y: e.y, w: e.w, h: e.h });
const onGrid = (e: CanvasElement) => e.x % 8 === 0 && e.y % 8 === 0;

describe("placement rules", () => {
  it("puts a new frame right of the bottom row, and on a new row past the wrap", () => {
    const size = { w: 960, h: 540 };
    expect(placeFrame([], size)).toEqual({ x: 0, y: 0 });
    expect(placeFrame([{ x: 0, y: 0, w: 1216, h: 656 }], size)).toEqual({ x: 1296, y: 0 });
    const row = [
      { x: 0, y: 0, w: 960, h: 700 },
      { x: 1040, y: 0, w: FRAME_ROW_WRAP - 1040 - 500, h: 540 },
    ];
    expect(placeFrame(row, size)).toEqual({ x: 0, y: 784 });
    // The bottom row is what sits at or below the newest frame.
    expect(placeFrame([...row, { x: 0, y: 784, w: 960, h: 540 }], size)).toEqual({ x: 1040, y: 784 });
  });

  it("places a child by the layout of its frame, on the 8 px grid", () => {
    const f = { w: 960, h: 540 };
    const size = { w: 280, h: 44 };
    for (const layout of ["column", "row", "grid", "flow", "free"] as const) expect(placeChild(layout, f, [], size)).toEqual({ x: 24, y: 56 });
    const one = [{ x: 24, y: 56, w: 280, h: 44 }];
    expect(placeChild("column", f, one, size)).toEqual({ x: 24, y: 120 });
    expect(placeChild("free", f, one, size)).toEqual({ x: 24, y: 120 });
    expect(placeChild("flow", f, one, size)).toEqual({ x: 24, y: 120 });
    expect(placeChild("row", f, one, size)).toEqual({ x: 320, y: 56 });
    expect(placeChild("grid", f, one, size)).toEqual({ x: 320, y: 56 });
    // A grid row is full when the next element would pass the frame's width minus the padding.
    const full = [...one, { x: 320, y: 56, w: 280, h: 100 }, { x: 616, y: 56, w: 280, h: 44 }];
    expect(placeChild("grid", f, full, size)).toEqual({ x: 24, y: 176 });
    expect(placeChild("grid", { w: 1600, h: 540 }, full, size)).toEqual({ x: 912, y: 56 });
    expect(placeLoose([])).toEqual({ x: 0, y: 0 });
    expect(placeLoose([{ x: 0, y: 0, w: 1216, h: 656 }, { x: 2024, y: 0, w: 960, h: 540 }])).toEqual({ x: 0, y: 736 });
  });

  it("restacks a row and a grid around locked children", () => {
    const items = [
      { id: "a", w: 280, h: 44 },
      { id: "b", w: 280, h: 100 },
      { id: "c", w: 280, h: 44 },
      { id: "d", w: 280, h: 44 },
    ];
    expect([...restack("row", { w: 960, h: 540 }, items)]).toEqual([
      ["a", { x: 24, y: 56 }],
      ["b", { x: 320, y: 56 }],
      ["c", { x: 616, y: 56 }],
      ["d", { x: 912, y: 56 }],
    ]);
    expect([...restack("grid", { w: 960, h: 540 }, items)]).toEqual([
      ["a", { x: 24, y: 56 }],
      ["b", { x: 320, y: 56 }],
      ["c", { x: 616, y: 56 }],
      ["d", { x: 24, y: 176 }],
    ]);
    const locked = [{ x: 24, y: 56, w: 200, h: 200 }];
    const column = restack("column", { w: 960, h: 540 }, items.slice(0, 2), locked);
    expect(column.get("a")).toEqual({ x: 24, y: 272 });
    for (const p of restack("grid", { w: 960, h: 540 }, items, locked).values()) expect(overlapOf({ ...p, w: 280, h: 44 }, locked[0])).toBeNull();
  });

  it("lines frames up in the order given and leaves locked ones", () => {
    const frames = [
      { id: "a", x: 500, y: 900, w: 960, h: 540, locked: false },
      { id: "b", x: -40, y: 12, w: 1216, h: 656, locked: false },
      { id: "l", x: 1000, y: 0, w: 960, h: 540, locked: true },
      { id: "c", x: 7, y: 7, w: FRAME_ROW_WRAP - 100, h: 540, locked: false },
    ];
    const places = lineUpFrames(frames);
    expect(places.has("l")).toBe(false);
    expect(places.get("a")).toEqual({ x: 0, y: 0 });
    // b would land on the locked frame, so it goes past it.
    expect(places.get("b")).toEqual({ x: 2040, y: 0 });
    expect(places.get("c")).toEqual({ x: 0, y: 736 });
  });

  it("shifts the frames beside a frame that grew, and those beside them", () => {
    const frames = [
      { id: "a", x: 0, y: 0, w: 960, h: 540, locked: false },
      { id: "b", x: 1040, y: 0, w: 960, h: 540, locked: false },
      { id: "c", x: 2080, y: 100, w: 960, h: 540, locked: false },
      { id: "other-row", x: 1040, y: 700, w: 960, h: 540, locked: false },
      { id: "left", x: -1040, y: 0, w: 960, h: 540, locked: false },
    ];
    expect(shiftNeighbours(frames, "a", { x: 0, y: 0, w: 960, h: 540 }, 300, "x")).toEqual(["b", "c"]);
    expect(frames.map((f) => f.x)).toEqual([0, 1340, 2380, 1040, -1040]);
    expect(shiftNeighbours(frames, "b", { x: 1340, y: 0, w: 960, h: 540 }, 200, "y")).toEqual(["other-row"]);
    expect(frames[3].y).toBe(900);
  });

  it("lays a graph out with dagre: ranks 64 apart, nodes 40 apart, nothing on top of anything", () => {
    const nodes = [
      { id: "cart", w: 120, h: 56 },
      { id: "valid", w: 136, h: 96 },
      { id: "charge", w: 120, h: 56 },
      { id: "refund", w: 120, h: 56 },
    ];
    const edges = [
      { from: "cart", to: "valid" },
      { from: "valid", to: "charge" },
      { from: "valid", to: "refund" },
      { from: "valid", to: "cart" },
    ];
    const lr = layoutFlow(nodes, edges, "LR");
    const boxes = nodes.map((n) => ({ ...lr.positions.get(n.id)!, w: n.w, h: n.h }));
    for (const b of boxes) expect(b.x % 8 === 0 && b.y % 8 === 0 && b.x >= 24 && b.y >= 56).toBe(true);
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlapOf(boxes[i], boxes[j])).toBeNull();
    expect(lr.positions.get("cart")!.x).toBe(24);
    expect(lr.positions.get("valid")!.x).toBe(24 + 120 + 64);
    expect(lr.positions.get("charge")!.x).toBe(lr.positions.get("refund")!.x);
    expect(Math.abs(lr.positions.get("charge")!.y - lr.positions.get("refund")!.y)).toBeGreaterThanOrEqual(56 + 40);
    expect(lr.w).toBe(Math.max(...boxes.map((b) => b.x + b.w)) - 24);

    const tb = layoutFlow(nodes, edges, "TB");
    expect(tb.positions.get("cart")!.y).toBe(56);
    expect(tb.positions.get("valid")!.y).toBe(56 + 56 + 64);
    expect(layoutFlow([], [], "LR")).toEqual({ positions: new Map(), w: 0, h: 0 });
  });
});

describe("placement through ops", () => {
  it("places the first frame at 0, 0, the next beside it, and loose elements under everything [64]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("first"), frame("second"), note("loose"), note("loose-2")]);
    const live = await liveById(ref);
    expect(at(live, "first")).toEqual([0, 0]);
    expect(at(live, "second")).toEqual([1040, 0]);
    expect(at(live, "loose")).toEqual([0, 624]);
    expect(at(live, "loose-2")).toEqual([0, 752]);
    // z rises with each new sibling.
    expect(["first", "second", "loose", "loose-2"].map((id) => live.get(id)!.z)).toEqual([1, 2, 3, 4]);
  });

  it("stacks several elements of one batch in op order [63]", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [frame("f"), ...["a", "b", "c", "d", "e"].map((id, i) => note(id, { frame: "f", text: "line\n".repeat(i).trim() }))]);
    expect(res.warnings).toEqual([]);
    const live = await liveById(ref);
    const stack = ["a", "b", "c", "d", "e"].map((id) => live.get(id)!);
    expect(stack.map((e) => e.x)).toEqual([24, 24, 24, 24, 24]);
    expect(stack[0].y).toBe(56);
    for (let i = 1; i < stack.length; i++) {
      expect(stack[i].y - (stack[i - 1].y + stack[i - 1].h)).toBeGreaterThanOrEqual(16);
      expect(stack[i].y - (stack[i - 1].y + stack[i - 1].h)).toBeLessThan(24);
    }
    expect(stack.every(onGrid)).toBe(true);
    expect(stack.map((e) => e.z)).toEqual([1, 2, 3, 4, 5]);
  });

  it("places by row, grid and free, and places again after a move to another frame", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [
      frame("row", { layout: "row" }),
      frame("grid", { layout: "grid" }),
      frame("free", { layout: "free" }),
      ...["r1", "r2"].map((id) => note(id, { frame: "row" })),
      ...["g1", "g2", "g3", "g4"].map((id) => note(id, { frame: "grid" })),
      ...["x1", "x2"].map((id) => note(id, { frame: "free" })),
    ]);
    let live = await liveById(ref);
    expect([at(live, "r1"), at(live, "r2")]).toEqual([[24, 56], [320, 56]]);
    expect(["g1", "g2", "g3", "g4"].map((id) => at(live, id))).toEqual([[24, 56], [320, 56], [616, 56], [24, 120]]);
    expect([at(live, "x1"), at(live, "x2")]).toEqual([[24, 56], [24, 120]]);

    // Without x and y the element is placed as if it were new. With them they are used as given.
    await ops(claude, ref, [{ op: "set", id: "g4", frame: "row" }, { op: "set", id: "x2", frame: "row", x: 40, y: 300 }, { op: "set", id: "x1", frame: null }]);
    live = await liveById(ref);
    expect(live.get("g4")).toMatchObject({ frame: "row", x: 616, y: 56 });
    expect(live.get("x2")).toMatchObject({ frame: "row", x: 40, y: 300 });
    expect(live.get("x1")).toMatchObject({ frame: null, x: 0, y: 624 });
    // The same frame again is not a move.
    expect((await ops(claude, ref, [{ op: "set", id: "g4", frame: "row" }])).updated).toEqual([]);
  });

  it("wraps 100 compare frames into rows, and the 101st fails on the frame limit [163]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const before = await insertAsset(space.id);
    const after = await insertAsset(space.id);
    for (let i = 0; i < 100; i++) {
      await svc.setCompare(claude, ref, { frame: `change-${i}`, before: { asset: before, alt: "Checkout before" }, after: { asset: after, alt: "Checkout after" } }, { outline: false });
    }
    const frames = [...(await liveById(ref)).values()].filter((e) => e.kind === "frame");
    expect(frames).toHaveLength(100);
    expect(new Set(frames.map((f) => f.y)).size).toBeGreaterThan(1);
    for (const f of frames) expect(f.x >= 0 && f.x + f.w <= FRAME_ROW_WRAP).toBe(true);
    for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) expect(overlapOf(box(frames[i]), box(frames[j]))).toBeNull();
    await expect(
      svc.setCompare(claude, ref, { frame: "change-100", before: { asset: before, alt: "Checkout before" }, after: { asset: after, alt: "Checkout after" } }),
    ).rejects.toMatchObject({ status: 400, message: `${ref} already has 100 frames (the limit).` });
  }, 120_000);
});

describe("frame fit", () => {
  it("brings a child back inside and grows the frame to hold it [60, 61]", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [frame("f"), note("in", { frame: "f", x: -40, y: 10 }), note("far", { frame: "f", x: 1000, y: 600 })]);
    expect(res.warnings.filter((w) => w.code === "clamped").map((w) => w.id)).toEqual(["in"]);
    const live = await liveById(ref);
    expect(at(live, "in")).toEqual([0, 40]);
    expect(live.get("f")).toMatchObject({ w: 1000 + 280 + 24, h: 600 + 44 + 24 });

    // A later child that pushes the edge lists the frame as updated.
    const grow = await ops(claude, ref, [note("lower", { frame: "f", x: 24, y: 700 })]);
    expect(grow.created).toEqual(["lower"]);
    expect(grow.updated).toEqual(["f"]);
    expect((await liveById(ref)).get("f")).toMatchObject({ h: 768, updatedBy: "claude:shop" });
  });

  it("never shrinks a frame, and corrects a resize that is too small [62]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [frame("f", { w: 2000, h: 1000 }), note("n", { frame: "f", x: 1000, y: 500 })]);
    await ops(OWNER, ref, [{ op: "remove", id: "n" }, note("small", { frame: "f", x: 24, y: 56 })]);
    expect((await liveById(ref)).get("f")).toMatchObject({ w: 2000, h: 1000 });
    await ops(OWNER, ref, [note("corner", { frame: "f", x: 900, y: 400 })]);
    await ops(OWNER, ref, [{ op: "set", id: "f", w: 300, h: 200 }]);
    expect((await liveById(ref)).get("f")).toMatchObject({ w: 900 + 280 + 24, h: 400 + 44 + 24 });
  });

  it("refuses a frame that would pass 20,000 px [165]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("T-12"), note("deep", { frame: "T-12", x: 24, y: 19_000 })]);
    await expect(ops(claude, ref, [note("a"), note("deeper", { frame: "T-12", x: 24, y: 20_272 })])).rejects.toMatchObject({
      status: 400,
      message: `op 2 (set "deeper"): frame "T-12" would be 20,340 px tall; the limit is 20,000. Put this in a new frame.`,
      extra: { rule: "frame_too_large", op: 2 },
    });
    await expect(ops(claude, ref, [note("wide", { frame: "T-12", x: 19_900, y: 56 })])).rejects.toMatchObject({ message: expect.stringContaining("px wide; the limit is 20,000") });
  });

  it("shifts the neighbours of a frame that grew, and warns when a locked one stays [164]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("a"), frame("b"), frame("c"), frame("below", { x: 0, y: 620 })]);
    const res = await ops(claude, ref, [note("wide", { frame: "a", x: 24, y: 56, w: 1212 })]);
    expect(res.updated.sort()).toEqual(["a", "b", "c"]);
    expect(res.warnings).toEqual([]);
    let live = await liveById(ref);
    expect(live.get("a")).toMatchObject({ w: 1260 });
    expect([at(live, "b"), at(live, "c"), at(live, "below")]).toEqual([[1340, 0], [2380, 0], [0, 620]]);
    // The shifted frames moved because of someone else's change, so their last editor stays.
    expect(live.get("b")).toMatchObject({ seq: 2, updatedBy: "claude:shop" });

    await ops(OWNER, ref, [{ op: "set", id: "b", locked: true }]);
    const blocked = await ops(OWNER, ref, [{ op: "set", id: "wide", w: 1512 }]);
    // c also starts past the old right edge of a, so it shifts. Only the locked frame stays.
    expect(blocked.updated.sort()).toEqual(["a", "c", "wide"]);
    expect(blocked.warnings).toMatchObject([{ code: "frame_overlap", id: "a", message: expect.stringContaining(`frame "b"`) }]);
    live = await liveById(ref);
    expect([at(live, "b"), at(live, "c")]).toEqual([[1340, 0], [2680, 0]]);

    // Growth in height moves what is below.
    const down = await ops(OWNER, ref, [note("tall", { frame: "a", x: 24, y: 600 })]);
    expect(down.updated.sort()).toEqual(["a", "below"]);
    expect(at(await liveById(ref), "below")).toEqual([0, 748]);
  });
});

describe("graph", () => {
  const checkout = {
    op: "graph",
    frame: "checkout-flow",
    title: "Checkout",
    nodes: [
      { id: "co-cart", label: "Cart" },
      { id: "co-valid", label: "Card valid?", shape: "diamond", color: "amber" },
      { id: "co-charge", label: "Charge" },
    ],
    edges: [["co-cart", "co-valid"], ["co-valid", "co-charge", "yes"], { from: "co-valid", to: "co-cart", label: "no", dash: true }],
  };

  it("creates the frame, the shapes and the connectors, laid out without overlap", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [checkout]);
    expect(res.created).toEqual(["checkout-flow", "co-cart", "co-valid", "co-charge", "co-cart-co-valid", "co-valid-co-charge", "co-valid-co-cart"]);
    expect(res.warnings).toEqual([]);
    expect(res.version).toBeNull();
    const live = await liveById(ref);
    expect(live.get("checkout-flow")).toMatchObject({ kind: "frame", title: "Checkout", layout: "flow", x: 0, y: 0 });
    expect(live.get("checkout-flow")).not.toHaveProperty("direction");
    expect(live.get("co-valid")).toMatchObject({ kind: "shape", frame: "checkout-flow", shape: "diamond", color: "amber", label: "Card valid?", w: 136, h: 96 });
    expect(live.get("co-cart")).toMatchObject({ w: 120, h: 56 });
    expect(live.get("co-valid-co-cart")).toMatchObject({ kind: "connector", frame: "checkout-flow", from: "co-valid", to: "co-cart", label: "no", dash: true });
    const shapes = ["co-cart", "co-valid", "co-charge"].map((id) => live.get(id)!);
    expect(shapes.every(onGrid)).toBe(true);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(overlapOf(box(shapes[i]), box(shapes[j]))).toBeNull();
    expect(shapes.map((s) => s.x)).toEqual([24, 208, 408]);
    // The frame holds the graph with its padding, and never shrinks below its default.
    expect(live.get("checkout-flow")!.w).toBeGreaterThanOrEqual(408 + 120 + 24);
    expect(res.outline).toContain('co-valid -> co-cart "no" dashed');
  });

  it("moves nothing on a repeat, and keeps a box the owner placed through a label change [48]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [checkout]);
    const again = await ops(claude, ref, [checkout]);
    expect(again).toMatchObject({ seq: 1, created: [], updated: [], removed: [], frames: ["checkout-flow"] });

    await ops(OWNER, ref, [{ op: "set", id: "co-charge", frame: "checkout-flow", x: 600, y: 300 }]);
    const relabel = structuredClone(checkout);
    relabel.nodes[0].label = "Shopping cart";
    const res = await ops(claude, ref, [relabel]);
    expect(res.updated).toEqual(["co-cart"]);
    // The graph changed a row of a frame that held elements, so a version was taken first.
    expect(res.version).toMatchObject({ reason: "graph_replace" });
    const live = await liveById(ref);
    expect(live.get("co-charge")).toMatchObject({ x: 600, y: 300 });
    expect(live.get("co-cart")).toMatchObject({ label: "Shopping cart", w: 136 });
    // Repeats took none.
    expect(await svc.listVersions(OWNER, ref)).toHaveLength(1);

    // A new node, or relayout, lays the listed boxes out again, with a version first.
    const relaid = await ops(claude, ref, [{ ...relabel, relayout: true }]);
    expect(relaid.version).toMatchObject({ reason: "graph_replace" });
    expect(relaid.updated).toContain("co-charge");
    expect((await liveById(ref)).get("co-charge")!.y).toBeLessThan(300);

    await ops(OWNER, ref, [{ op: "set", id: "co-charge", frame: "checkout-flow", x: 600, y: 300 }]);
    const grown = structuredClone(relabel);
    grown.nodes.push({ id: "co-done", label: "Done" });
    grown.edges.push(["co-charge", "co-done"]);
    const more = await ops(claude, ref, [grown]);
    expect(more.created).toEqual(["co-done", "co-charge-co-done"]);
    expect(more.version).toMatchObject({ reason: "graph_replace" });
    expect((await liveById(ref)).get("co-charge")!.y).toBeLessThan(300);
  });

  it("removes what the graph no longer lists, keeps a person's shapes for a chat, and stacks other children below", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [checkout]);
    await ops(claude, ref, [note("addr-note", { frame: "checkout-flow", text: "Address check added in T-19." })]);
    await ops(OWNER, ref, [shape("owner-box", { frame: "checkout-flow", x: 24, y: 300 }), { op: "set", id: "owner-arrow", kind: "connector", from: "owner-box", to: "co-charge" }]);

    const smaller = { ...checkout, nodes: checkout.nodes.slice(0, 2), edges: checkout.edges.slice(0, 1) };
    const res = await ops(claude, ref, [smaller]);
    expect(res.removed.sort()).toEqual(["co-charge", "co-valid-co-cart", "co-valid-co-charge", "owner-arrow"].sort());
    // The owner's box was kept and then stacked below the graph with the other children.
    expect(res.warnings.map((w) => w.code).sort()).toEqual(["kept_person_elements", "overwrote_person_edit", "person_connector_removed"]);
    expect(res.warnings.find((w) => w.code === "kept_person_elements")?.message).toContain("owner-box");
    const live = await liveById(ref);
    expect(live.has("owner-box")).toBe(true);
    expect(live.has("addr-note")).toBe(true);
    // The note and the owner's box sit below the graph, 16 px apart.
    const bottom = Math.max(...["co-cart", "co-valid"].map((id) => live.get(id)!.y + live.get(id)!.h));
    const below = [live.get("addr-note")!, live.get("owner-box")!].sort((a, b) => a.y - b.y);
    expect(below[0].y).toBe(bottom + 16);
    // 16 px apart, then up to the next grid line.
    expect(below[1].y - (below[0].y + below[0].h)).toBeGreaterThanOrEqual(16);
    expect(below[1].y - (below[0].y + below[0].h)).toBeLessThan(24);
    // The owner's graph removes them all.
    const owner = await ops(OWNER, ref, [smaller]);
    expect(owner.removed).toEqual(["owner-box"]);
  });

  it("assigns edge ids in order, with a number for a repeat and a hash for a long id [170, 171]", async () => {
    const { ref, claude } = await makeCanvas();
    const long = "n".repeat(40);
    const graph = {
      op: "graph",
      frame: "ids",
      nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }, { id: "a-b", label: "A-B" }, { id: long, label: "Long" }, { id: `${long}2`, label: "Long 2" }],
      edges: [["a", "b"], ["a", "b", "again"], ["b", "a"], [long, `${long}2`]],
    };
    const res = await ops(claude, ref, [graph]);
    const hash = `e-${createHash("sha256").update(`${long}\n${long}2\n1`).digest("hex").slice(0, 10)}`;
    expect(res.created.slice(6)).toEqual(["a-b-2", "a-b-3", "b-a", hash]);
    expect((await liveById(ref)).get("a-b-3")).toMatchObject({ from: "a", to: "b", label: "again" });
    // The frame title defaults to its key.
    expect((await liveById(ref)).get("ids")).toMatchObject({ title: "ids" });
    // The same ids on every run.
    expect(await ops(claude, ref, [graph])).toMatchObject({ seq: 1, created: [], updated: [], removed: [] });
    expect(res.warnings.map((w) => [w.code, w.id])).toEqual([["duplicate_connector", "a-b-3"]]);
  });

  it("refuses a node id used elsewhere and an edge to something that is not a node [47, 49]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("signup-flow"), shape("start", { frame: "signup-flow" }), note("why", { frame: "signup-flow" }), frame("flow"), note("n", { frame: "flow" })]);
    const graph = (nodes: unknown[], edges: unknown[] = []) => [{ op: "graph", frame: "flow", nodes, edges }];
    await expect(ops(claude, ref, graph([{ id: "start", label: "Start" }]))).rejects.toMatchObject({
      status: 409,
      message: `op 1 (graph "flow"): id "start" is already used in frame "signup-flow". Choose another id.`,
      extra: { rule: "id_other_frame", op: 1, id: "flow" },
    });
    await expect(ops(claude, ref, graph([{ id: "n", label: "N" }]))).rejects.toMatchObject({ status: 409, message: expect.stringContaining("by a note in this frame") });
    await expect(ops(claude, ref, graph([{ id: "a", label: "A" }], [["a", "refund"]]))).rejects.toMatchObject({
      status: 400,
      message: `op 1 (graph "flow"): edge 1: "refund" is not a node of this graph.`,
    });
    await expect(ops(claude, ref, [{ op: "graph", frame: "why", nodes: [] }])).rejects.toMatchObject({ status: 409 });
    await expect(ops(claude, ref, graph(Array.from({ length: 101 }, (_, i) => ({ id: `n${i}`, label: "x" }))))).rejects.toMatchObject({ message: `op 1 (graph "flow"): at most 100 nodes.` });
  });

  it("gives a node with a long label a taller box, again when the label changes", async () => {
    const { ref, claude } = await makeCanvas();
    const graph = (label: string) => [{ op: "graph", frame: "f", nodes: [{ id: "a", label }, { id: "b", label: "B" }], edges: [["a", "b"]] }];
    await ops(claude, ref, graph("Short"));
    expect((await liveById(ref)).get("a")).toMatchObject({ w: 120, h: 56 });
    const long = "A much longer label that will not fit on a single line of a box that is at most 280 px wide";
    await ops(claude, ref, graph(long));
    const a = (await liveById(ref)).get("a")!;
    expect(a.w).toBe(280);
    // 31 characters fit on a line of a box 280 px wide.
    expect(a.h).toBe(Math.ceil(long.length / 31) * 20 + 32);
    expect(a.h).toBeGreaterThan(56);
  });

  it("links a frame keyed by a task ref, with the task's title [166]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Address check" });
    await ops(claude, ref, [{ op: "graph", frame: t.ref, nodes: [{ id: "a", label: "A" }] }]);
    expect((await liveById(ref)).get(t.ref)).toMatchObject({ title: `${t.ref} Address check`, task: t.ref, layout: "flow" });
    expect((await svc.getTask(OWNER, t.ref)).canvases).toMatchObject([{ ref, frame: t.ref }]);
  });
});

describe("layout", () => {
  it("restacks a column, a row and a grid in reading order, and takes a version first [50]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [
      frame("col"),
      note("c1", { frame: "col", x: 300, y: 400 }),
      note("c2", { frame: "col", x: 100, y: 90 }),
      note("c3", { frame: "col", x: 500, y: 96 }),
      frame("grid", { layout: "grid" }),
      ...["g1", "g2", "g3", "g4"].map((id, i) => note(id, { frame: "grid", x: 24, y: 56 + i * 100 })),
      frame("free", { layout: "free" }),
    ]);
    const res = await ops(claude, ref, [{ op: "layout", frame: "col" }, { op: "layout", frame: "grid" }]);
    expect(res.version).toMatchObject({ reason: "layout" });
    const live = await liveById(ref);
    // c2 and c3 are one row, read left to right.
    expect(["c2", "c3", "c1"].map((id) => at(live, id))).toEqual([[24, 56], [24, 120], [24, 184]]);
    // A moved row whose text was never read keeps it.
    expect(live.get("c1")).toMatchObject({ text: "Why", updatedBy: "claude:shop", seq: 2 });
    expect(["g1", "g2", "g3", "g4"].map((id) => at(live, id))).toEqual([[24, 56], [320, 56], [616, 56], [24, 120]]);

    // Nothing moves the second time, so no version is taken.
    const again = await ops(claude, ref, [{ op: "layout", frame: "col" }]);
    expect(again).toMatchObject({ seq: 2, updated: [], version: null });
    await expect(ops(claude, ref, [{ op: "layout", frame: "free" }])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (layout "free"): frame "free" has layout free, so there is nothing to lay out.`,
    });
    await expect(ops(claude, ref, [{ op: "layout", frame: "nope" }])).rejects.toMatchObject({ status: 400, extra: { rule: "frame_missing" } });
  });

  it("leaves locked children where they are", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("col"), note("a", { frame: "col", x: 400, y: 300 }), note("b", { frame: "col", x: 24, y: 56 }), note("c", { frame: "col", x: 24, y: 60 + 44 })]);
    await ops(OWNER, ref, [{ op: "set", id: "b", locked: true }]);
    await ops(claude, ref, [{ op: "layout", frame: "col" }]);
    const live = await liveById(ref);
    expect(at(live, "b")).toEqual([24, 56]);
    expect([at(live, "c"), at(live, "a")]).toEqual([[24, 120], [24, 184]]);
  });

  it("lays a flow frame out again, with other children below the graph", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [
      frame("flow", { layout: "flow", direction: "TB" }),
      shape("a", { frame: "flow", x: 500, y: 500 }),
      shape("b", { frame: "flow", x: 30, y: 60 }),
      { op: "set", id: "a-b", kind: "connector", from: "a", to: "b" },
      note("n", { frame: "flow", x: 700, y: 80 }),
    ]);
    const res = await ops(claude, ref, [{ op: "layout", frame: "flow" }]);
    expect(res.version).toMatchObject({ reason: "layout" });
    const live = await liveById(ref);
    expect(at(live, "a")).toEqual([24, 56]);
    expect(at(live, "b")).toEqual([24, 56 + 72 + 64]);
    expect(at(live, "n")).toEqual([24, 192 + 72 + 16]);
  });

  it("refuses a flow frame with more than 100 shapes [156]", async () => {
    const { ref } = await makeCanvas();
    const shapes = Array.from({ length: 120 }, (_, i) => shape(`s${i}`, { frame: "x", x: 24 + (i % 10) * 180, y: 56 + Math.floor(i / 10) * 90 }));
    await ops(OWNER, ref, [frame("x", { layout: "flow" }), ...shapes], {}, { outline: false });
    await ops(OWNER, ref, Array.from({ length: 120 }, (_, i) => shape(`t${i}`, { frame: "x", x: 24 + (i % 10) * 180, y: 1200 + Math.floor(i / 10) * 90 })), {}, { outline: false });
    await expect(ops(OWNER, ref, [{ op: "layout", frame: "x" }])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (layout "x"): frame "x" has 240 shapes; layout handles at most 100.`,
      extra: { rule: "layout_limit" },
    });
  });

  it("lines up all frames in creation order and leaves locked frames and loose elements [167]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(OWNER, ref, [frame("one", { x: 4000, y: 900 }), frame("two", { x: -500, y: 30 }), frame("pinned", { x: 3000, y: 2000, locked: true }), note("loose", { x: 77, y: 5000 })]);
    await ops(OWNER, ref, [frame("three", { x: 100, y: 100 })]);
    const res = await ops(claude, ref, [{ op: "layout" }]);
    expect(res.version).toMatchObject({ reason: "layout" });
    expect(res.updated.sort()).toEqual(["one", "three", "two"]);
    expect(res.frames.sort()).toEqual(["one", "pinned", "three", "two"]);
    const live = await liveById(ref);
    expect([at(live, "one"), at(live, "two"), at(live, "three")]).toEqual([[0, 0], [1040, 0], [2080, 0]]);
    expect(at(live, "pinned")).toEqual([3000, 2000]);
    expect(at(live, "loose")).toEqual([77, 5000]);
    expect((await ops(claude, ref, [{ op: "layout" }])).version).toBeNull();
  });
});

describe("warnings", () => {
  it("reports overlap, clipped text, a shape outside the flowchart, and nothing for the owner [65, 66]", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [
      frame("flow", { layout: "flow" }),
      shape("co-refund", { frame: "flow" }),
      note("why", { frame: "flow" }),
      frame("free", { layout: "free" }),
      note("a", { frame: "free", x: 24, y: 56 }),
      note("b", { frame: "free", x: 264, y: 88 }),
      note("near", { frame: "free", x: 24, y: 200 }),
      shape("tight", { frame: "free", x: 500, y: 300, h: 32, label: "A label that needs more than one line to show" }),
    ]);
    expect(res.warnings.map((w) => [w.code, w.id])).toEqual([
      ["not_in_layout", "co-refund"],
      ["text_may_clip", "tight"],
      ["overlap", "b"],
    ]);
    expect(res.warnings[0].message).toBe(
      `co-refund was placed below the flowchart. Send x and y, or {"op":"layout","frame":"flow"} to lay the whole flowchart out again (this moves boxes placed by hand).`,
    );
    expect(res.warnings[2].message).toBe("b overlaps a by 40 x 12 px");
    expect(res.outline).toContain("  overlap b: b overlaps a by 40 x 12 px");

    const owner = await ops(OWNER, ref, [note("c", { frame: "free", x: 30, y: 60 })]);
    expect(owner.warnings).toEqual([]);
  });
});
