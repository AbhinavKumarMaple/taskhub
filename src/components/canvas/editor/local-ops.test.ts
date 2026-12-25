import { describe, expect, it } from "vitest";
import type { CanvasOp } from "@/lib/canvas/types";
import { applyOps, cascadeOf, childrenFit, coalesceOps, createOp, fitSize, opIds, placeNew, recreateOps, setFields, topZ } from "./local-ops";
import { canvas, connector, frame, image, note, shape } from "./test-helpers";

const stamp = { actor: "owner", at: "2026-12-25T10:00:00.000Z" };

describe("applyOps: set", () => {
  it("patches only the fields sent, and null removes an optional field", () => {
    const before = canvas(shape("a", { label: "Cart", color: "amber", x: 8, y: 16 }));
    const after = applyOps(before, [{ op: "set", id: "a", label: "Basket", color: null }], stamp);
    expect(after.get("a")).toMatchObject({ label: "Basket", x: 8, y: 16, updatedBy: "owner", updatedAt: stamp.at, createdBy: "claude:shop" });
    expect(after.get("a")).not.toHaveProperty("color");
    // The input is never changed.
    expect(before.get("a")).toMatchObject({ label: "Cart", color: "amber" });
  });

  it("replaces a nested value whole", () => {
    const before = canvas({ ...image("c"), kind: "compare", before: { asset: 1, alt: "old" }, after: { asset: 2, alt: "new" } } as never);
    const after = applyOps(before, [{ op: "set", id: "c", before: { asset: 9, alt: "other" } }], stamp);
    expect(after.get("c")).toMatchObject({ before: { asset: 9, alt: "other" }, after: { asset: 2, alt: "new" } });
  });

  it("keeps the identity of everything it did not change, a patch that changes nothing included", () => {
    const a = shape("a", { label: "Cart" });
    const b = shape("b");
    const after = applyOps(canvas(a, b), [{ op: "set", id: "a", label: "Cart" }], stamp);
    expect(after.get("a")).toBe(a);
    expect(after.get("b")).toBe(b);
  });

  it("ignores what the server would refuse: an unknown id without a kind, a change of kind, a frame that is not there", () => {
    const a = shape("a", { frame: null });
    const after = applyOps(canvas(a), [{ op: "set", id: "ghost", label: "x" }, { op: "set", id: "a", kind: "note", text: "x" }, { op: "set", id: "a", frame: "nowhere", x: 8, y: 48 }], stamp);
    expect([...after.keys()]).toEqual(["a"]);
    expect(after.get("a")).toMatchObject({ kind: "shape", frame: null, x: 8, y: 48 });
  });

  it("creates with the default size of the kind, above its siblings, stamped by this tab", () => {
    const after = applyOps(canvas(shape("a", { z: 4 })), [{ op: "set", id: "shape-aaaaaaaaaa", kind: "shape", shape: "diamond", x: 100, y: 200 }], stamp);
    expect(after.get("shape-aaaaaaaaaa")).toMatchObject({ kind: "shape", frame: null, x: 100, y: 200, w: 176, h: 96, z: 5, locked: false, seq: 0, createdBy: "owner", createdAt: stamp.at });
  });

  it("places an element that came without x and y by its frame's layout", () => {
    const f = frame("F", { x: 400, y: 0 });
    const first = applyOps(canvas(f), [{ op: "set", id: "n1", kind: "note", frame: "F", text: "one" }], stamp);
    expect(first.get("n1")).toMatchObject({ frame: "F", x: 24, y: 56, w: 280 });
    const second = applyOps(first, [{ op: "set", id: "n2", kind: "note", frame: "F" }], stamp);
    const n1 = first.get("n1")!;
    expect(second.get("n2")).toMatchObject({ x: 24, y: Math.ceil((n1.y + n1.h + 16) / 8) * 8 });
    // A new frame goes right of the others, a loose element under everything.
    expect(applyOps(canvas(f), [{ op: "set", id: "G", kind: "frame", title: "G" }], stamp).get("G")).toMatchObject({ x: 1440, y: 0, w: 960, h: 540 });
    expect(placeNew(canvas(f), { id: "x", kind: "note", frame: null, w: 280, h: 44 })).toEqual({ x: 0, y: 624 });
  });

  it("gives a moved element a new z and place in its new frame, and its connectors follow", () => {
    const before = canvas(frame("F"), frame("G", { x: 1100 }), shape("a", { frame: "F", x: 24, y: 56 }), shape("g1", { frame: "G", x: 24, y: 56, z: 7 }), shape("b"), connector("a-b", "a", "b", { frame: "F" }));
    const after = applyOps(before, [{ op: "set", id: "a", frame: "G", x: 200, y: 48 }], stamp);
    expect(after.get("a")).toMatchObject({ frame: "G", x: 200, y: 48, z: 8 });
    expect(after.get("a-b")).toMatchObject({ frame: "G" });
  });

  it("raises the height for a longer text and never lowers it, except on a locked element", () => {
    const long = "word ".repeat(200);
    const before = canvas(note("n", { text: "short", w: 280, h: 64 }), note("locked", { text: "short", w: 280, h: 64, locked: true }));
    const after = applyOps(before, [{ op: "set", id: "n", text: long }, { op: "set", id: "locked", text: long }], stamp);
    expect(after.get("n")!.h).toBeGreaterThan(64);
    expect(after.get("locked")!.h).toBe(64);
    expect(applyOps(after, [{ op: "set", id: "n", text: "short" }], stamp).get("n")!.h).toBe(after.get("n")!.h);
  });

  it("trims strings as the server does, nested ones included", () => {
    const after = applyOps(canvas(note("n", { text: "old" })), [{ op: "set", id: "n", text: "  typed\n" }, { op: "set", id: "c", kind: "compare", before: { asset: 1, alt: " a " }, after: { asset: 2, alt: "b" }, x: 0, y: 0 }], stamp);
    expect(after.get("n")).toMatchObject({ text: "typed" });
    expect(after.get("c")).toMatchObject({ before: { asset: 1, alt: "a" } });
  });

  it("works with ids that are names on Object.prototype", () => {
    const after = applyOps(canvas(), [{ op: "set", id: "constructor", kind: "note", text: "a", x: 0, y: 0 }, { op: "set", id: "toString", kind: "note", text: "b", x: 0, y: 100 }, { op: "set", id: "constructor", text: "c" }], stamp);
    expect(after.get("constructor")).toMatchObject({ text: "c" });
    expect(after.get("toString")).toMatchObject({ text: "b" });
  });
});

describe("applyOps: remove and frame fit", () => {
  const before = canvas(
    frame("F"),
    shape("a", { frame: "F", x: 24, y: 56 }),
    shape("b", { frame: "F", x: 300, y: 56 }),
    shape("out", { x: 2000 }),
    connector("a-b", "a", "b", { frame: "F" }),
    connector("b-out", "b", "out", { frame: "F" }),
    connector("out-a", "out", "a"),
  );

  it("removes a frame with its children and every connector that loses an end", () => {
    expect(cascadeOf(before, ["F"])).toEqual(["F", "a", "b", "a-b", "b-out", "out-a"]);
    expect([...applyOps(before, [{ op: "remove", id: "F" }], stamp).keys()]).toEqual(["out"]);
  });

  it("removes one element with its connectors, and an id that is not there is no error", () => {
    expect([...applyOps(before, [{ op: "remove", ids: ["b", "gone"] }], stamp).keys()]).toEqual(["F", "a", "out", "out-a"]);
  });

  it("applies a remove and a later create of the same id in order", () => {
    const after = applyOps(before, [{ op: "remove", id: "a" }, { op: "set", id: "a", kind: "note", text: "new", frame: "F", x: 24, y: 56 }], stamp);
    expect(after.get("a")).toMatchObject({ kind: "note", text: "new", createdBy: "owner" });
    expect(after.has("a-b")).toBe(false);
  });

  it("grows a frame to hold a child that moved past its edge, and never shrinks it", () => {
    const after = applyOps(before, [{ op: "set", id: "b", frame: "F", x: 900, y: 500 }], stamp);
    expect(after.get("F")).toMatchObject({ w: 900 + 160 + 24, h: 500 + 72 + 24 });
    expect(applyOps(after, [{ op: "set", id: "b", frame: "F", x: 24, y: 200 }], stamp).get("F")).toMatchObject({ w: 1084, h: 596 });
  });

  it("holds a moved child inside its frame, below the title bar", () => {
    expect(applyOps(before, [{ op: "set", id: "a", frame: "F", x: -40, y: 8 }], stamp).get("a")).toMatchObject({ x: 0, y: 40 });
  });

  it("corrects a frame that was resized to less than its children need", () => {
    expect(applyOps(before, [{ op: "set", id: "F", w: 200, h: 120 }], stamp).get("F")).toMatchObject({ w: 300 + 160 + 24, h: 56 + 72 + 24 });
    expect(fitSize({ w: 200, h: 120 }, [{ x: 24, y: 56, w: 160, h: 72 }])).toEqual({ w: 208, h: 152 });
    expect(childrenFit({ w: 960, h: 540 }, [{ x: 24, y: 56, w: 160, h: 72 }])).toBe(true);
    expect(childrenFit({ w: 200, h: 540 }, [{ x: 24, y: 56, w: 160, h: 72 }])).toBe(false);
  });

  it("moves the neighbours of a grown frame out of its way when asked to, and never a locked one", () => {
    const row = canvas(frame("F"), shape("b", { frame: "F", x: 300, y: 56 }), frame("G", { x: 1040 }), frame("H", { x: 2080 }), frame("below", { y: 620 }), frame("L", { x: 3120, locked: true }), frame("far", { x: 1040, y: 5000 }));
    const move = [{ op: "set", id: "b", frame: "F", x: 1000, y: 500 } as const];
    const shifted = applyOps(row, move, stamp, { shift: true });
    expect(shifted.get("F")).toMatchObject({ w: 1184, h: 596 });
    // 224 px wider: the frames to its right move, one after the other. 56 px taller: the frame below moves.
    expect(shifted.get("G")).toMatchObject({ x: 1264, y: 0 });
    expect(shifted.get("H")).toMatchObject({ x: 2304 });
    expect(shifted.get("below")).toMatchObject({ x: 0, y: 676 });
    expect(shifted.get("L")).toBe(row.get("L"));
    expect(shifted.get("far")).toBe(row.get("far"));
    // Without the option only the frame itself changes.
    expect(applyOps(row, move, stamp).get("G")).toBe(row.get("G"));
  });

  it("leaves layout and graph to the server", () => {
    const after = applyOps(before, [{ op: "layout", frame: "F" }, { op: "graph", frame: "F", nodes: [], edges: [] }], stamp);
    expect([...after.values()]).toEqual([...before.values()]);
  });
});

describe("ops from elements", () => {
  it("lists what an op names", () => {
    expect(opIds({ op: "set", id: "a", x: 1 })).toEqual(["a"]);
    expect(opIds({ op: "remove", id: "a", ids: ["a", "b"] })).toEqual(["a", "b"]);
    expect(opIds({ op: "layout" })).toEqual([]);
    expect(opIds({ op: "layout", frame: "F" })).toEqual(["F"]);
    expect(setFields({ op: "set", id: "a", kind: "shape", label: "x", seq: 4, updated_by: "me" })).toEqual(["label"]);
  });

  it("creates an element again with every field, and a connector without geometry", () => {
    expect(createOp(shape("a", { frame: "F", x: 24, y: 56, z: 3, label: "Cart", color: "amber" }))).toEqual({ op: "set", id: "a", kind: "shape", frame: "F", x: 24, y: 56, w: 160, h: 72, z: 3, label: "Cart", color: "amber" });
    expect(createOp(connector("a-b", "a", "b", { label: "yes", frame: "F" }))).toEqual({ op: "set", id: "a-b", kind: "connector", from: "a", to: "b", label: "yes" });
    expect(createOp(frame("F", { locked: true, task: "T-12" }))).toMatchObject({ locked: true, task: "T-12" });
    expect(createOp(frame("F"))).not.toHaveProperty("frame");
  });

  it("sends no task and no lock from a guest", () => {
    const op = createOp(frame("F", { locked: true, task: "T-12" }), { guest: true });
    expect(op).not.toHaveProperty("task");
    expect(op).not.toHaveProperty("locked");
  });

  it("brings elements back frames first and connectors last, without what could not exist", () => {
    const copies = [connector("a-b", "a", "b"), shape("a", { frame: "F" }), connector("a-x", "a", "x"), frame("F"), shape("orphan", { frame: "G" }), shape("live")];
    const ops = recreateOps(copies, canvas(shape("b"), shape("live")));
    expect(ops.map((op) => op.id)).toEqual(["F", "a", "a-b"]);
  });

  it("puts topZ above the siblings of the same frame only", () => {
    const els = canvas(frame("F", { z: 9 }), shape("a", { frame: "F", z: 2 }), shape("loose", { z: 5 }));
    expect(topZ(els, { id: "new", kind: "shape", frame: "F" })).toBe(3);
    expect(topZ(els, { id: "new", kind: "shape", frame: null })).toBe(10);
  });
});

describe("coalesceOps", () => {
  const ids = (ops: readonly CanvasOp[]) => ops.map((op) => `${op.op}:${opIds(op).join("+")}`);

  it("merges two sets on one id when only patches of other elements sit between them, later fields winning", () => {
    const { ops, sources } = coalesceOps([
      { op: "set", id: "a", frame: null, x: 8, y: 8 },
      { op: "set", id: "b", label: "B" },
      { op: "set", id: "a", frame: null, x: 16, y: 24, label: "A" },
    ]);
    expect(ops).toEqual([
      { op: "set", id: "a", frame: null, x: 16, y: 24, label: "A" },
      { op: "set", id: "b", label: "B" },
    ]);
    expect(sources).toEqual([[0, 2], [1]]);
  });

  it("keeps a remove and a create apart", () => {
    const list: CanvasOp[] = [
      { op: "set", id: "a", label: "old" },
      { op: "remove", id: "a" },
      { op: "set", id: "a", kind: "note", text: "new" },
      { op: "set", id: "a", text: "newer" },
    ];
    const { ops, sources } = coalesceOps(list);
    expect(ids(ops)).toEqual(["set:a", "remove:a", "set:a"]);
    expect(ops[2]).toEqual({ op: "set", id: "a", kind: "note", text: "newer" });
    expect(sources).toEqual([[0], [1], [2, 3]]);
  });

  it("never moves a child ahead of the frame it was just put into", () => {
    const { ops } = coalesceOps([
      { op: "set", id: "c", frame: null, x: 8, y: 8 },
      { op: "set", id: "F2", kind: "frame", title: "New" },
      { op: "set", id: "c", frame: "F2", x: 24, y: 56 },
    ]);
    expect(ids(ops)).toEqual(["set:c", "set:F2", "set:c"]);
  });

  it("does not merge across a layout", () => {
    const { ops } = coalesceOps([{ op: "set", id: "a", x: 1, y: 1 }, { op: "layout", frame: "F" }, { op: "set", id: "a", x: 2, y: 2 }]);
    expect(ops).toHaveLength(3);
  });
});
