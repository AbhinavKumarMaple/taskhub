import { describe, expect, it } from "vitest";
import type { CanvasElement, CanvasOp } from "@/lib/canvas/types";
import { applyOps, type Elements } from "./local-ops";
import { canRedo, canUndo, clearStacks, dropActions, droppedText, EMPTY_STACKS, MAX_UNDO_STEPS, record, redo, remoteRemoved, seal, stepFor, undo, type UndoStacks } from "./undo-logic";
import { canvas, connector, frame, image, note, shape } from "./test-helpers";

const stamp = { actor: "owner", at: "2026-12-25T10:00:00.000Z" };
const apply = (view: Elements, ops: readonly CanvasOp[]) => applyOps(view, ops, stamp);

/** Does an action as the editor does: the step from the view before it, then the ops. */
function act(state: { view: Elements; stacks: UndoStacks }, id: number, ops: CanvasOp[], opts: { label?: string; mergeKey?: string; guest?: boolean } = {}) {
  return { view: apply(state.view, ops), stacks: record(state.stacks, stepFor(state.view, { id, ops }, opts)) };
}
const begin = (...elements: CanvasElement[]) => ({ view: canvas(...elements) as Elements, stacks: EMPTY_STACKS });
/** What the canvas holds, without the stamps a write changes. */
const fields = (view: Elements) =>
  [...view.values()].map((e) => {
    const rest: Record<string, unknown> = { ...e };
    for (const key of ["seq", "createdBy", "createdAt", "updatedBy", "updatedAt"]) delete rest[key];
    return rest;
  });
const sameCanvas = (a: Elements, b: Elements) => expect(fields(a).sort((x, y) => String(x.id).localeCompare(String(y.id)))).toEqual(fields(b).sort((x, y) => String(x.id).localeCompare(String(y.id))));

const f = frame("checkout-flow", { title: "Checkout", x: 0, y: 0 });
const cart = shape("co-cart", { frame: "checkout-flow", x: 24, y: 56, label: "Cart" });
const valid = shape("co-valid", { frame: "checkout-flow", x: 300, y: 56, label: "Card valid?", shape: "diamond", w: 176, h: 96 });
const charge = shape("co-charge", { frame: "checkout-flow", x: 600, y: 56, label: "Charge" });
const cv = connector("co-cart-co-valid", "co-cart", "co-valid", { frame: "checkout-flow" });
const vc = connector("co-valid-co-charge", "co-valid", "co-charge", { frame: "checkout-flow", label: "yes" });
const loose = note("n1", { text: "Why", x: 1200, y: 0 });

describe("each kind of step and its inverse", () => {
  const cases: [string, CanvasOp[]][] = [
    ["a create", [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "new", frame: null, x: 1200, y: 200 }]],
    ["a move", [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 48, y: 200 }]],
    ["a move that makes the frame grow", [{ op: "set", id: "co-charge", frame: "checkout-flow", x: 1000, y: 600 }]],
    ["a resize", [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24, y: 56, w: 240, h: 120 }]],
    ["a text commit that makes the note taller", [{ op: "set", id: "n1", text: "word ".repeat(300) }]],
    ["a field commit, setting a field that was not there", [{ op: "set", id: "co-cart", color: "amber", size: "l" }]],
    ["a field commit, removing a field", [{ op: "set", id: "co-valid", shape: null }]],
    ["a layer change", [{ op: "set", id: "co-cart", z: 9 }]],
    ["a lock", [{ op: "set", id: "co-valid", locked: true }]],
    ["a move to another frame", [{ op: "set", id: "n1", frame: "checkout-flow", x: 24, y: 300 }]],
    ["a move out of the frame", [{ op: "set", id: "co-charge", frame: null, x: 1300, y: 300 }]],
    ["a removal of one shape with its connectors", [{ op: "remove", id: "co-valid" }]],
    ["a removal of a frame with everything in it", [{ op: "remove", id: "checkout-flow" }]],
    [
      "a paste of two shapes and their connector",
      [
        { op: "set", id: "shape-aaaaaaaaaa", kind: "shape", label: "Cart", frame: "checkout-flow", x: 48, y: 80 },
        { op: "set", id: "shape-bbbbbbbbbb", kind: "shape", label: "Card valid?", frame: "checkout-flow", x: 324, y: 80 },
        { op: "set", id: "connector-aaaaaaaaaa", kind: "connector", from: "shape-aaaaaaaaaa", to: "shape-bbbbbbbbbb" },
      ],
    ],
    ["a frame created with a child moved into it", [{ op: "set", id: "frame-aaaaaaaaaa", kind: "frame", title: "Frame 2", x: 2000, y: 0 }, { op: "set", id: "n1", frame: "frame-aaaaaaaaaa", x: 24, y: 56 }]],
    ["a child moved out and its frame removed", [{ op: "set", id: "co-charge", frame: null, x: 1300, y: 300 }, { op: "remove", id: "checkout-flow" }]],
  ];

  it.each(cases)("undoes %s, and redo does it again", (_name, ops) => {
    const before = begin(f, cart, valid, charge, cv, vc, loose);
    const done = act(before, 1, ops);
    expect(done.stacks.undo).toHaveLength(1);

    const back = undo(done.stacks, done.view, 2);
    expect(back.ops).not.toBeNull();
    sameCanvas(apply(done.view, back.ops!), before.view);
    expect(canUndo(back.stacks)).toBe(false);
    expect(canRedo(back.stacks)).toBe(true);

    const again = redo(back.stacks, before.view, 3);
    sameCanvas(apply(before.view, again.ops!), done.view);
    expect(canRedo(again.stacks)).toBe(false);
    // And the step that redo put back undoes it once more.
    const twice = undo(again.stacks, done.view, 4);
    sameCanvas(apply(done.view, twice.ops!), before.view);
  });

  it("brings a deleted shape back with both of its connectors, frames first and connectors last (edge case 122)", () => {
    const done = act(begin(f, cart, valid, charge, cv, vc), 1, [{ op: "remove", id: "co-valid" }]);
    expect([...done.view.keys()]).toEqual(["checkout-flow", "co-cart", "co-charge"]);
    const back = undo(done.stacks, done.view, 2);
    expect(back.ops).toEqual([
      { op: "set", id: "co-valid", kind: "shape", frame: "checkout-flow", x: 300, y: 56, w: 176, h: 96, z: 0, shape: "diamond", label: "Card valid?" },
      { op: "set", id: "co-cart-co-valid", kind: "connector", from: "co-cart", to: "co-valid" },
      { op: "set", id: "co-valid-co-charge", kind: "connector", from: "co-valid", to: "co-charge", label: "yes" },
    ]);
    const all = undo(act(begin(f, cart, valid, cv), 1, [{ op: "remove", id: "checkout-flow" }]).stacks, canvas(), 2);
    expect(all.ops!.map((op) => (op as { id: string }).id)).toEqual(["checkout-flow", "co-cart", "co-valid", "co-cart-co-valid"]);
  });

  it("makes a comparison from two images and undoes it as one step", () => {
    const a = image("image-aaaaaaaaaa", { asset: 91, alt: "Before", x: 0, y: 0 });
    const b = image("image-bbbbbbbbbb", { asset: 92, alt: "After", x: 400, y: 0 });
    const before = begin(a, b);
    const done = act(before, 1, [
      { op: "set", id: "compare-aaaaaaaaaa", kind: "compare", before: { asset: 91, alt: "Before" }, after: { asset: 92, alt: "After" }, frame: null, x: 0, y: 0, w: 1008, h: 400 },
      { op: "remove", ids: ["image-aaaaaaaaaa", "image-bbbbbbbbbb"] },
    ]);
    const back = undo(done.stacks, done.view, 2);
    expect(back.ops!.map((op) => op.op)).toEqual(["set", "set", "remove"]);
    sameCanvas(apply(done.view, back.ops!), before.view);
  });

  it("swaps before and after and swaps them back", () => {
    const c = { ...image("cmp"), kind: "compare", before: { asset: 91, alt: "old" }, after: { asset: 92, alt: "new" } } as unknown as CanvasElement;
    const done = act(begin(c), 1, [{ op: "set", id: "cmp", before: { asset: 92, alt: "new" }, after: { asset: 91, alt: "old" } }]);
    expect(undo(done.stacks, done.view, 2).ops).toEqual([{ op: "set", id: "cmp", before: { asset: 91, alt: "old" }, after: { asset: 92, alt: "new" } }]);
  });

  it("keeps the earlier place and size of everything a layout may move, and sends back only what moved", () => {
    const before = begin(f, cart, valid, charge, cv);
    const step = stepFor(before.view, { id: 1, ops: [{ op: "layout", frame: "checkout-flow" }] });
    expect(step!.parts[0].undo.map((op) => (op as { id: string }).id).sort()).toEqual(["checkout-flow", "co-cart", "co-charge", "co-valid"]);
    const stacks = record(EMPTY_STACKS, step);
    // The answer has not arrived: what the layout moved is not known, so the step waits.
    const early = undo(stacks, before.view, 2, { unsaved: new Set([1]) });
    expect(early).toEqual({ stacks, ops: null, waiting: true });
    // The server moved two shapes and made the frame taller.
    const laid = apply(before.view, [{ op: "set", id: "co-valid", frame: "checkout-flow", x: 24, y: 160 }, { op: "set", id: "co-charge", frame: "checkout-flow", x: 24, y: 560 }]);
    const back = undo(stacks, laid, 2, { unsaved: new Set() });
    expect(back.ops).toEqual([
      { op: "set", id: "checkout-flow", frame: null, x: 0, y: 0, w: 960, h: 540 },
      { op: "set", id: "co-valid", frame: "checkout-flow", x: 300, y: 56, w: 176, h: 96 },
      { op: "set", id: "co-charge", frame: "checkout-flow", x: 600, y: 56, w: 160, h: 72 },
    ]);
    expect(redo(back.stacks, before.view, 3).ops).toEqual([{ op: "layout", frame: "checkout-flow" }]);
    // "Tidy frames" keeps every frame and nothing else.
    const tidy = stepFor(canvas(f, frame("G", { x: 3000 }), cart, loose), { id: 4, ops: [{ op: "layout" }] });
    expect(tidy!.parts[0].undo.map((op) => (op as { id: string }).id)).toEqual(["checkout-flow", "G"]);
  });

  it("records nothing for an action that changes nothing", () => {
    expect(stepFor(canvas(cart, f), { id: 1, ops: [{ op: "set", id: "co-cart", label: "Cart" }] })).toBeNull();
    expect(record(EMPTY_STACKS, null)).toBe(EMPTY_STACKS);
  });

  it("sends no task back from a guest", () => {
    const withTask = frame("T-12", { title: "T-12 Checkout page", task: "T-12" });
    const done = act(begin(withTask), 1, [{ op: "remove", id: "T-12" }], { guest: true });
    expect(undo(done.stacks, done.view, 2, { guest: true }).ops![0]).not.toHaveProperty("task");
  });
});

describe("what other people did meanwhile", () => {
  it("returns a moved shape to its old place and keeps the label a chat changed (edge case 121)", () => {
    const done = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 400, y: 304 }]);
    const remote = apply(done.view, [{ op: "set", id: "co-cart", label: "Basket", color: "amber" }]);
    const back = undo(done.stacks, remote, 2);
    // Only the fields the move changed are written.
    expect(back.ops).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24, y: 56 }]);
    expect(apply(remote, back.ops!).get("co-cart")).toMatchObject({ x: 24, y: 56, label: "Basket", color: "amber" });
  });

  it("drops a step whose target someone removed, and says who (8.12)", () => {
    const done = act(begin(f, cart, valid), 1, [{ op: "set", id: "co-valid", label: "Card OK?" }]);
    const stacks = remoteRemoved(done.stacks, [{ id: "co-valid", by: "claude:shop" }, { id: "unrelated", by: "claude:shop" }]);
    expect([...stacks.removedBy.keys()]).toEqual(["co-valid"]);
    const remote = apply(done.view, [{ op: "remove", id: "co-valid" }]);
    const r = undo(stacks, remote, 2);
    expect(r.ops).toBeNull();
    expect(r.dropped).toEqual({ id: "co-valid", by: "claude:shop" });
    expect(droppedText(r.dropped!)).toBe("Nothing to undo there: co-valid was removed by claude:shop");
    expect(r.stacks.undo).toEqual([]);
    expect(r.stacks.redo).toEqual([]);
    expect(r.stacks.removedBy.size).toBe(0);
  });

  it("undoes what is left of a step when one of its targets is gone", () => {
    const done = act(begin(f, cart, valid), 1, [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 48, y: 200 }, { op: "set", id: "co-valid", frame: "checkout-flow", x: 324, y: 200 }]);
    const remote = apply(done.view, [{ op: "remove", id: "co-valid" }]);
    const r = undo(done.stacks, remote, 2);
    expect(r.ops).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24, y: 56 }]);
    expect(r.dropped).toBeUndefined();
  });

  it("does not bring a child back into a frame that someone removed, nor a connector without its end", () => {
    const done = act(begin(f, cart, valid, cv, loose), 1, [{ op: "remove", id: "co-cart" }]);
    // The frame went meanwhile, with the other shape.
    const remote = apply(done.view, [{ op: "remove", id: "checkout-flow" }]);
    const r = undo(remoteRemoved(done.stacks, [{ id: "checkout-flow", by: "guest:Reviewer" }]), remote, 2);
    expect(r.ops).toBeNull();
    expect(droppedText(r.dropped!)).toBe("Nothing to undo there: checkout-flow was removed by guest:Reviewer");
  });

  it("undoes a create that someone else already removed by dropping the step", () => {
    const done = act(begin(f), 1, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "x", frame: null, x: 0, y: 700 }]);
    const r = undo(done.stacks, canvas(f), 2);
    expect(r.ops).toBeNull();
    expect(droppedText(r.dropped!)).toBe("Nothing to undo there: note-aaaaaaaaaa is no longer on this canvas");
  });

  it("skips in silence a step that would change nothing any more, and undoes the one below", () => {
    let s = act(begin(f, cart, valid), 1, [{ op: "set", id: "co-cart", label: "Basket" }]);
    s = act(s, 2, [{ op: "set", id: "co-valid", frame: "checkout-flow", x: 324, y: 200 }]);
    // Someone moved co-valid back to exactly where it was.
    const remote = apply(s.view, [{ op: "set", id: "co-valid", frame: "checkout-flow", x: 300, y: 56 }]);
    const r = undo(s.stacks, remote, 3);
    expect(r.ops).toEqual([{ op: "set", id: "co-cart", label: "Cart" }]);
    expect(r.stacks.undo).toEqual([]);
    expect(r.stacks.redo).toHaveLength(1);
  });

  it("sets a grown frame back only when its children still fit", () => {
    const done = act(begin(f, cart, charge), 1, [{ op: "set", id: "co-charge", frame: "checkout-flow", x: 1000, y: 600 }]);
    expect(done.view.get("checkout-flow")).toMatchObject({ w: 1184, h: 696 });
    expect(undo(done.stacks, done.view, 2).ops).toEqual([
      { op: "set", id: "co-charge", frame: "checkout-flow", x: 600, y: 56 },
      { op: "set", id: "checkout-flow", w: 960, h: 540 },
    ]);
    // A chat put a note into the part that grew: the frame keeps its size.
    const remote = apply(done.view, [{ op: "set", id: "late", kind: "note", frame: "checkout-flow", x: 880, y: 600, w: 280, h: 64 }]);
    expect(undo(done.stacks, remote, 2).ops).toEqual([{ op: "set", id: "co-charge", frame: "checkout-flow", x: 600, y: 56 }]);
  });

  it("sets a frame back after undoing the duplicate, the paste or the create that made it grow", () => {
    const small = frame("small", { title: "Small", w: 400, h: 300 });
    const a = shape("a", { frame: "small", x: 200, y: 56 });
    const before = begin(small, a);
    const done = act(before, 1, [{ op: "set", id: "shape-aaaaaaaaaa", kind: "shape", frame: "small", x: 224, y: 80 }]);
    expect(done.view.get("small")).toMatchObject({ w: 408 });
    const back = undo(done.stacks, done.view, 2);
    // The copy leaves first: the frame's earlier size holds its children only once the copy is gone.
    expect(back.ops).toEqual([{ op: "remove", ids: ["shape-aaaaaaaaaa"] }, { op: "set", id: "small", w: 400, h: 300 }]);
    sameCanvas(apply(done.view, back.ops!), before.view);
  });

  it("moves the frames beside a grown frame back to where they were, and not one that someone moved since", () => {
    const small = frame("small", { title: "Small", w: 400, h: 300 });
    const a = shape("a", { frame: "small", x: 200, y: 56 });
    const beside = frame("beside", { title: "Beside", x: 480, y: 0 });
    const further = frame("further", { title: "Further", x: 1520, y: 0 });
    const before = begin(small, a, beside, further);
    const move: CanvasOp[] = [{ op: "set", id: "a", frame: "small", x: 300, y: 56 }];
    const step = stepFor(before.view, { id: 1, ops: move });
    // What the server stores and the screen shows: the frame grown by 84, both neighbours 84 to the right.
    const shown = applyOps(before.view, move, stamp, { shift: true });
    expect([shown.get("small")!.w, shown.get("beside")!.x, shown.get("further")!.x]).toEqual([484, 564, 1604]);
    const stacks = record(EMPTY_STACKS, step);

    const back = undo(stacks, shown, 2);
    expect(back.ops).toEqual([
      { op: "set", id: "a", frame: "small", x: 200, y: 56 },
      { op: "set", id: "small", w: 400, h: 300 },
      { op: "set", id: "beside", frame: null, x: 480, y: 0 },
      { op: "set", id: "further", frame: null, x: 1520, y: 0 },
    ]);
    sameCanvas(apply(shown, back.ops!), before.view);

    // A chat moved one neighbour meanwhile: it stays where the chat put it.
    const moved = apply(shown, [{ op: "set", id: "further", frame: null, x: 3000, y: 0 }]);
    expect(undo(stacks, moved, 2).ops).toEqual(back.ops!.slice(0, 3));

    // A chat put something into the grown frame: it keeps its size, and its neighbours keep out of its way.
    const filled = apply(shown, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", frame: "small", x: 180, y: 200 }]);
    expect(undo(stacks, filled, 2).ops).toEqual(back.ops!.slice(0, 1));
  });

  it("undoes the part of an action that was stored when the rest of it was refused", () => {
    const before = begin(loose);
    const ops: CanvasOp[] = ["a", "b", "c"].map((c) => ({ op: "set", id: `note-${c.repeat(10)}`, kind: "note", frame: null, x: 0, y: 0 }));
    const step = stepFor(before.view, { id: 1, ops });
    // Sent in parts: two landed, the third was refused. The step stays on the stack.
    const landed = apply(before.view, ops.slice(0, 2));
    const back = undo(record(EMPTY_STACKS, step), landed, 2);
    expect(back.ops).toEqual([{ op: "remove", ids: ["note-aaaaaaaaaa", "note-bbbbbbbbbb"] }]);
    sameCanvas(apply(landed, back.ops!), before.view);
  });

  it("redoes against the canvas as it is now, so the next undo returns to that", () => {
    const done = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", label: "B" }]);
    const back = undo(done.stacks, done.view, 2);
    // A chat renames it between the undo and the redo.
    const remote = apply(apply(done.view, back.ops!), [{ op: "set", id: "co-cart", label: "C" }]);
    const again = redo(back.stacks, remote, 3);
    expect(again.ops).toEqual([{ op: "set", id: "co-cart", label: "B" }]);
    expect(undo(again.stacks, apply(remote, again.ops!), 4).ops).toEqual([{ op: "set", id: "co-cart", label: "C" }]);
  });

  it("drops a redo whose target is gone", () => {
    const done = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", label: "B" }]);
    const back = undo(done.stacks, done.view, 2);
    const r = redo(remoteRemoved(back.stacks, [{ id: "co-cart", by: "claude:shop" }]), canvas(f), 3);
    expect(r.ops).toBeNull();
    expect(droppedText(r.dropped!, "redo")).toBe("Nothing to redo there: co-cart was removed by claude:shop");
    expect(canRedo(r.stacks)).toBe(false);
  });
});

describe("the stacks", () => {
  it("clears the redo list when a new action is recorded (edge case 211)", () => {
    let s = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", label: "B" }]);
    const back = undo(s.stacks, s.view, 2);
    expect(canRedo(back.stacks)).toBe(true);
    s = act({ view: apply(s.view, back.ops!), stacks: back.stacks }, 3, [{ op: "set", id: "co-cart", color: "red" }]);
    expect(canRedo(s.stacks)).toBe(false);
    expect(s.stacks.undo).toHaveLength(1);
  });

  it("keeps the newest 100 steps", () => {
    let s = begin(f, cart);
    for (let i = 1; i <= MAX_UNDO_STEPS + 5; i++) s = act(s, i, [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24 + i * 8, y: 56 }]);
    expect(s.stacks.undo).toHaveLength(100);
    expect(s.stacks.undo[0].parts[0].action).toBe(6);
  });

  it("counts a held arrow key as one step: one op 400 ms after the release", () => {
    // The editor sends the burst as one action, from the place before the first press.
    const s = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24 + 37 * 8, y: 56 }]);
    expect(s.stacks.undo).toHaveLength(1);
    expect(undo(s.stacks, s.view, 2).ops).toEqual([{ op: "set", id: "co-cart", frame: "checkout-flow", x: 24, y: 56 }]);
  });

  it("makes all changes to one inspector field between focus and blur one step", () => {
    let s = begin(f, cart);
    const key = "co-cart:label:1";
    s = act(s, 1, [{ op: "set", id: "co-cart", label: "Ca" }], { mergeKey: key });
    s = act(s, 2, [{ op: "set", id: "co-cart", label: "Cash" }], { mergeKey: key });
    s = act(s, 3, [{ op: "set", id: "co-cart", label: "Cashier" }], { mergeKey: key });
    expect(s.stacks.undo).toHaveLength(1);
    const back = undo(s.stacks, s.view, 4);
    expect(apply(s.view, back.ops!).get("co-cart")).toMatchObject({ label: "Cart" });
    const again = redo(back.stacks, apply(s.view, back.ops!), 5);
    expect(apply(apply(s.view, back.ops!), again.ops!).get("co-cart")).toMatchObject({ label: "Cashier" });

    // After blur the same field starts a new step.
    let t = { view: s.view, stacks: seal(s.stacks) };
    t = act(t, 6, [{ op: "set", id: "co-cart", label: "Till" }], { mergeKey: key });
    expect(t.stacks.undo).toHaveLength(2);
    expect(apply(t.view, undo(t.stacks, t.view, 7).ops!).get("co-cart")).toMatchObject({ label: "Cashier" });
  });

  it("takes the step of a refused action off the stack, and only its part of a joined step", () => {
    let s = begin(f, cart, valid);
    s = act(s, 1, [{ op: "set", id: "co-valid", locked: true }]);
    s = act(s, 2, [{ op: "set", id: "co-cart", label: "Ca" }], { mergeKey: "k" });
    s = act(s, 3, [{ op: "set", id: "co-cart", label: "Cash" }], { mergeKey: "k" });
    const refused = dropActions(s.stacks, [3]);
    expect(refused.undo).toHaveLength(2);
    // The view went back to "Ca" when the server refused "Cash".
    const view = apply(s.view, [{ op: "set", id: "co-cart", label: "Ca" }]);
    expect(undo(refused, view, 4).ops).toEqual([{ op: "set", id: "co-cart", label: "Cart" }]);
    expect(dropActions(refused, [1, 2]).undo).toEqual([]);

    // A refused undo takes its redo step with it.
    const back = undo(s.stacks, s.view, 9);
    expect(dropActions(back.stacks, [9]).redo).toEqual([]);
  });

  it("is empty after a restore, and undo on an empty stack does nothing", () => {
    const s = act(begin(f, cart), 1, [{ op: "set", id: "co-cart", label: "B" }]);
    expect(clearStacks()).toBe(EMPTY_STACKS);
    expect(undo(EMPTY_STACKS, s.view, 2)).toEqual({ stacks: EMPTY_STACKS, ops: null });
    expect(redo(s.stacks, s.view, 2)).toEqual({ stacks: s.stacks, ops: null });
  });
});
