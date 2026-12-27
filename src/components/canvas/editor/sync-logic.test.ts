import { describe, expect, it } from "vitest";
import type { CanvasElement, CanvasOp } from "@/lib/canvas/types";
import {
  absorb,
  amendNotice,
  beginText,
  enqueue,
  feedArrived,
  feedFailed,
  hold,
  landedIn,
  MAX_REFUSALS,
  nextBatch,
  opsFailed,
  opsSucceeded,
  ownWrite,
  pollDelay,
  pollInterval,
  pollsAtOnce,
  putBack,
  release,
  saveErrorText,
  saveStatus,
  sendDelay,
  setOnline,
  startSync,
  theirsOp,
  unsavedActions,
  unsentTexts,
  updatesPaused,
  viewOf,
  type Feed,
  type SyncEffect,
  type SyncState,
} from "./sync-logic";
import { answer, connector, frame, image, note, shape } from "./test-helpers";

const T0 = 1_000_000;

const start = (elements: CanvasElement[], seq = 40, actor = "owner") => startSync({ seq, title: "Shop UI changes", description: "", elements }, actor, T0);
const feed = (seq: number, elements: CanvasElement[] = [], removed: Feed["removed"] = [], reset = false): Feed => ({
  seq,
  reset,
  canvas: { title: "Shop UI changes", description: "", archived: false },
  elements,
  removed,
});
const act = (state: SyncState, id: number, ops: CanvasOp[], now = T0) => enqueue(state, { id, ops }, now).state;
/** Starts the next request and returns the state with what was sent. */
const send = (state: SyncState, now = T0, limit?: number) => {
  const batch = nextBatch(state, now, limit);
  if (!batch) throw new Error("nothing to send");
  return batch;
};
const types = (effects: SyncEffect[]) => effects.map((e) => e.type);

const cart = shape("cart", { label: "Cart", x: 8, y: 8, seq: 30 });
const valid = shape("co-valid", { label: "Card valid?", x: 300, y: 8, seq: 38 });

describe("base, pending and view", () => {
  it("shows an op at once and leaves base alone until the server answers", () => {
    let s = start([cart, valid]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 104, y: 56 }]);
    expect(viewOf(s).get("cart")).toMatchObject({ x: 104, y: 56 });
    expect(s.base.get("cart")).toBe(cart);
    expect(saveStatus(s)).toBe("saving");
    // Asking twice costs nothing, and an untouched element is the same object as in base.
    expect(viewOf(s)).toBe(viewOf(s));
    expect(viewOf(s).get("co-valid")).toBe(valid);

    const sent = send(s);
    expect(sent.ops).toEqual([{ op: "set", id: "cart", frame: null, x: 104, y: 56 }]);
    const done = opsSucceeded(sent.state, answer(41, [{ ...cart, x: 104, y: 56, updatedBy: "owner" }]));
    expect(done.state.pending).toEqual([]);
    expect(done.state.base.get("cart")).toMatchObject({ x: 104, y: 56, seq: 41 });
    // Other writers may sit between the two numbers, so an ops answer never moves `since`.
    expect(done.state.since).toBe(40);
    expect(saveStatus(done.state)).toBe("saved");
  });

  it("keeps elements in a Map, so ids named like Object's own members work", () => {
    let s = start([shape("constructor", { label: "a" }), shape("toString", { label: "b" })]);
    s = act(s, 1, [{ op: "set", id: "toString", label: "c" }, { op: "set", id: "__proto__", kind: "note", text: "n", x: 0, y: 0 }]);
    expect(viewOf(s).get("constructor")).toMatchObject({ label: "a" });
    expect(viewOf(s).get("toString")).toMatchObject({ label: "c" });
    expect(viewOf(s).get("__proto__")).toMatchObject({ text: "n" });
  });

  it("sends one request at a time, and what arrives meanwhile goes out together in the next", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", label: "Basket" }]);
    const first = send(s);
    expect(nextBatch(first.state, T0)).toBeNull();
    expect(sendDelay(first.state, T0)).toBeNull();
    s = act(first.state, 2, [{ op: "set", id: "co-valid", label: "Valid?" }]);
    s = act(s, 3, [{ op: "set", id: "cart", color: "amber" }]);
    expect(nextBatch(s, T0)).toBeNull();
    s = opsSucceeded(s, answer(41, [{ ...cart, label: "Basket" }])).state;
    expect(send(s).ops).toEqual([
      { op: "set", id: "co-valid", label: "Valid?" },
      { op: "set", id: "cart", color: "amber" },
    ]);
  });

  it("merges two fast edits to one element into one op, the later value winning", () => {
    let s = start([cart]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 16, y: 16 }]);
    s = act(s, 2, [{ op: "set", id: "cart", frame: null, x: 48, y: 64 }]);
    const sent = send(s);
    expect(sent.ops).toEqual([{ op: "set", id: "cart", frame: null, x: 48, y: 64 }]);
    expect(sent.state.flight).toBe(2);
    expect(unsavedActions(sent.state)).toEqual(new Set([1, 2]));
  });

  it("keeps a remove and a later create of the same id apart", () => {
    let s = start([cart]);
    s = act(s, 1, [{ op: "set", id: "cart", label: "Old" }]);
    s = act(s, 2, [{ op: "remove", id: "cart" }]);
    s = act(s, 3, [{ op: "set", id: "cart", kind: "shape", label: "Back", frame: null, x: 8, y: 8, w: 160, h: 72 }]);
    expect(send(s).ops.map((op) => op.op)).toEqual(["set", "remove", "set"]);
    expect(viewOf(s).get("cart")).toMatchObject({ label: "Back", createdBy: "owner" });
  });

  it("sends whole actions up to the limit, and one larger action in parts, in order", () => {
    let s = start([cart, valid]);
    s = act(s, 1, [{ op: "set", id: "cart", label: "1" }, { op: "set", id: "co-valid", label: "1" }]);
    s = act(s, 2, [{ op: "set", id: "cart", color: "red" }, { op: "set", id: "co-valid", color: "red" }]);
    expect(send(s, T0, 3).state.flight).toBe(2);
    expect(send(s, T0, 4).state.flight).toBe(4);
    const part = send(s, T0, 1);
    expect(part.state.flight).toBe(1);
    expect(part.ops).toEqual([{ op: "set", id: "cart", label: "1" }]);
  });

  it("gives every op with x and y the frame they are relative to (edge case 152)", () => {
    let s = start([frame("F"), shape("child", { frame: "F", x: 24, y: 56 }), cart]);
    s = act(s, 1, [
      { op: "set", id: "child", x: 48, y: 96 },
      { op: "set", id: "cart", x: 0, y: 0 },
      { op: "set", id: "F", x: 80, y: 80 },
      { op: "set", id: "note-aaaaaaaaaa", kind: "note", x: 8, y: 8 },
      { op: "set", id: "cart", label: "no place sent" },
    ]);
    expect(s.pending.map((p) => p.op)).toEqual([
      { op: "set", id: "child", x: 48, y: 96, frame: "F" },
      { op: "set", id: "cart", x: 0, y: 0, frame: null },
      { op: "set", id: "F", x: 80, y: 80, frame: null },
      { op: "set", id: "note-aaaaaaaaaa", kind: "note", x: 8, y: 8, frame: null },
      { op: "set", id: "cart", label: "no place sent" },
    ]);
  });

  it("queues text as the server will store it, trimmed", () => {
    const s = act(start([note("n1", { text: "old" })]), 1, [{ op: "set", id: "n1", text: "  typed \n" }]);
    expect(s.pending[0].op).toEqual({ op: "set", id: "n1", text: "typed" });
  });

  it("does not queue a patch or a removal of something that is not there", () => {
    const s = start([cart]);
    const r = enqueue(s, { id: 1, ops: [{ op: "set", id: "ghost", x: 1, y: 2 }, { op: "remove", ids: ["ghost", "also-gone"] }] }, T0);
    expect(r.accepted).toBe(false);
    expect(r.state).toBe(s);
    const mixed = enqueue(s, { id: 2, ops: [{ op: "remove", ids: ["ghost", "cart"] }] }, T0);
    expect(mixed.accepted).toBe(true);
    expect(mixed.state.pending[0].op).toEqual({ op: "remove", id: "cart" });
  });
});

describe("merging what the server reports", () => {
  it("replaces a base entry only with a row that is not older, and moves since only forward", () => {
    let s = start([cart, valid]);
    const newer = { ...cart, label: "Basket", seq: 44, updatedBy: "claude:shop" };
    s = feedArrived(s, feed(44, [newer]), T0).state;
    expect(s.base.get("cart")).toBe(newer);
    expect(s.since).toBe(44);
    // A late answer from an older read: neither the row nor `since` goes back.
    s = feedArrived(s, feed(42, [{ ...cart, label: "Stale", seq: 42 }]), T0).state;
    expect(s.base.get("cart")).toBe(newer);
    expect(s.since).toBe(44);
    // The same row again is harmless and keeps the object.
    s = feedArrived(s, feed(44, [{ ...newer }]), T0).state;
    expect(s.base.get("cart")).toBe(newer);
  });

  it("keeps the newer rows when a poll answered at seq 40 lands after an ops answer at seq 41 (edge case 208)", () => {
    let s = start([cart, valid], 38);
    s = act(s, 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsSucceeded(send(s).state, answer(41, [{ ...cart, label: "Mine", updatedBy: "owner" }])).state;
    const late = feedArrived(s, feed(40, [{ ...cart, label: "Theirs", seq: 39 }]), T0);
    expect(late.state.base.get("cart")).toMatchObject({ label: "Mine", seq: 41 });
    expect(late.state.since).toBe(40);
    expect(late.effects).toEqual([]);
  });

  it("does not let a removal in an old poll drop an element the tab just put back", () => {
    let s = start([valid], 38);
    // This tab created co-valid again at seq 41. The old poll still lists its removal at seq 39.
    s = act(s, 1, [{ op: "set", id: "co-valid", label: "Back" }]);
    s = opsSucceeded(send(s).state, answer(41, [{ ...valid, label: "Back" }])).state;
    const late = feedArrived(s, feed(40, [], [{ id: "co-valid", seq: 39, by: "claude:shop" }]), T0);
    expect(late.state.base.get("co-valid")).toMatchObject({ label: "Back", seq: 41 });
    expect(late.effects).toEqual([]);
  });

  it("does not let an old poll bring back an element a newer ops answer removed", () => {
    let s = start([cart, valid], 38);
    s = act(s, 1, [{ op: "remove", id: "cart" }]);
    s = opsSucceeded(send(s).state, answer(41, [], ["cart"])).state;
    expect(s.base.has("cart")).toBe(false);
    s = feedArrived(s, feed(40, [{ ...cart, label: "Changed before the removal", seq: 39 }]), T0).state;
    expect(s.base.has("cart")).toBe(false);
    // Once the feed has passed the removal there is nothing left to guard, and a revived id is taken.
    s = feedArrived(s, feed(41, [], [{ id: "cart", seq: 41, by: "owner" }]), T0).state;
    expect(s.gone.size).toBe(0);
    s = feedArrived(s, feed(45, [{ ...cart, label: "Revived", seq: 45 }]), T0).state;
    expect(s.base.get("cart")).toMatchObject({ label: "Revived" });
  });

  it("keeps showing the local value of a field a pending op sets, and takes the other fields", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", frame: null, x: 200, y: 200 }]);
    s = feedArrived(s, feed(43, [{ ...cart, label: "Basket", color: "amber", seq: 43 }]), T0).state;
    expect(viewOf(s).get("cart")).toMatchObject({ x: 200, y: 200, label: "Basket", color: "amber" });
  });

  it("replaces base whole on reset and keeps pending (edge cases 116 and 117)", () => {
    let s = act(start([cart, valid], 12), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    const fresh = shape("fresh", { seq: 300 });
    const r = feedArrived(s, feed(310, [{ ...cart, seq: 200 }, fresh], [], true), T0);
    expect([...r.state.base.keys()]).toEqual(["cart", "fresh"]);
    expect(r.state.since).toBe(310);
    expect(r.state.pending).toHaveLength(1);
    expect(viewOf(r.state).get("cart")).toMatchObject({ label: "Mine" });
    expect(r.effects).toEqual([]);

    // A `since` above the server's seq: its numbers started again, so `since` goes back and nothing of the old state is kept.
    s = start([cart, valid], 900);
    const back = feedArrived(s, feed(5, [fresh], [], true), T0).state;
    expect([...back.base.keys()]).toEqual(["fresh"]);
    expect(back.since).toBe(5);
  });

  it("keeps what an ops answer brought after the server read a reset feed", () => {
    let s = start([cart], 12);
    s = act(s, 1, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "new", frame: null, x: 0, y: 0 }, { op: "remove", id: "cart" }]);
    s = opsSucceeded(send(s).state, answer(311, [note("note-aaaaaaaaaa", { text: "new", createdBy: "owner" })], ["cart"])).state;
    const r = feedArrived(s, feed(310, [{ ...cart, seq: 200 }], [], true), T0).state;
    expect([...r.base.keys()]).toEqual(["note-aaaaaaaaaa"]);
  });
});

describe("own writes and other people's", () => {
  it("reports changes by others once per feed answer, with the newest writer", () => {
    const s = start([cart, valid]);
    const r = feedArrived(s, feed(44, [{ ...cart, label: "B", seq: 43, updatedBy: "claude:shop" }, { ...valid, color: "red", seq: 44, updatedBy: "guest:Reviewer" }], [{ id: "other", seq: 44, by: "guest:Reviewer" }]), T0 + 5);
    expect(r.effects).toEqual([{ type: "arrived", by: "guest:Reviewer", ids: ["cart", "co-valid"], removed: [] }]);
    expect(r.state.lastChange).toBe(T0 + 5);
    // A feed with nothing new reports nothing and does not restart the fast polling.
    const quiet = feedArrived(r.state, feed(44), T0 + 9000);
    expect(quiet.effects).toEqual([]);
    expect(quiet.state.lastChange).toBe(T0 + 5);
  });

  it("does not report this tab's own write when the feed reads it back", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsSucceeded(send(s).state, answer(41, [{ ...cart, label: "Mine", updatedBy: "owner" }])).state;
    const r = feedArrived(s, feed(41, [{ ...cart, label: "Mine", seq: 41, updatedBy: "owner" }]), T0);
    expect(r.effects).toEqual([]);
    expect(r.state.ownSeqs.size).toBe(0);
  });

  it("does not report its own write when the feed answer overtakes the ops answer", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", label: "Mine" }, { op: "remove", id: "co-valid" }]);
    s = send(s).state;
    const r = feedArrived(s, feed(41, [{ ...cart, label: "Mine", seq: 41, updatedBy: "owner" }], [{ id: "co-valid", seq: 41, by: "owner" }]), T0);
    expect(r.effects).toEqual([]);
    expect(r.state.base.has("co-valid")).toBe(false);
    // The ops answer then lands on the same rows and changes nothing.
    const done = opsSucceeded(r.state, answer(41, [{ ...cart, label: "Mine", updatedBy: "owner" }], ["co-valid"]));
    expect(done.state.pending).toEqual([]);
    expect(done.state.base.get("cart")).toBe(r.state.base.get("cart"));
  });

  it("learns the name the server stores a guest's writes under", () => {
    let s = act(start([cart], 40, "guest:Guest"), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsSucceeded(send(s).state, answer(41, [{ ...cart, label: "Mine", updatedBy: "guest:Reviewer" }])).state;
    expect(s.actor).toBe("guest:Reviewer");
  });

  it("takes in the answer of an upload on an edit link without touching the queue", () => {
    let s = act(start([cart], 40, "guest:Reviewer"), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = send(s).state;
    const pic = image("image-aaaaaaaaaa", { asset: 93, alt: "photo", x: 0, y: 200, createdBy: "guest:Reviewer", updatedBy: "guest:Reviewer" });
    const got = absorb(s, { ...answer(41, [pic]), created: ["image-aaaaaaaaaa"], updated: [] });
    expect(got.base.get("image-aaaaaaaaaa")).toMatchObject({ asset: 93, seq: 41 });
    expect(got.flight).toBe(1);
    expect(got.pending).toHaveLength(1);
    // The feed reads the image back: it is this tab's own.
    expect(feedArrived(got, feed(41, [{ ...pic, seq: 41 }]), T0).effects).toEqual([]);
  });

  it("does not take a retry's empty answer for a write of its own", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsSucceeded(send(s).state, { seq: 47, created: [], updated: [], removed: [], frames: [], warnings: [], version: null, elements: [] }).state;
    expect(s.ownSeqs.size).toBe(0);
    expect(types(feedArrived(s, feed(47, [{ ...valid, seq: 47, updatedBy: "claude:shop" }]), T0).effects)).toEqual(["arrived"]);
  });

  it("names a change after what was written, not after the frame that grew around it or moved out of its way", () => {
    const checkout = frame("checkout", { w: 400, h: 300, seq: 20 });
    const perf = frame("perf", { x: 480, seq: 21 });
    const s = start([checkout, perf]);
    // A guest's upload: the frames keep the chat's name and get the write's seq (5.4).
    const pic = image("image-aaaaaaaaaa", { frame: "checkout", x: 200, y: 56, seq: 41, createdBy: "guest:Reviewer", updatedBy: "guest:Reviewer" });
    const r = feedArrived(s, feed(41, [{ ...checkout, w: 544, seq: 41 }, { ...perf, x: 624, seq: 41 }, pic]), T0);
    expect(r.effects).toEqual([{ type: "arrived", by: "guest:Reviewer", ids: ["image-aaaaaaaaaa"], removed: [] }]);
    // A frame that a chat moved by itself is the change.
    const moved = feedArrived(s, feed(41, [{ ...perf, x: 800, seq: 41, updatedBy: "claude:shop" }]), T0);
    expect(moved.effects).toEqual([{ type: "arrived", by: "claude:shop", ids: ["perf"], removed: [] }]);
  });

  it("tells another writer under the same name from itself while a save is running", () => {
    // Two visitors of one edit link who both skipped the name are both guest:guest.
    const n = note("n1", { text: "Shared", seq: 30 });
    let s = act(start([cart, n], 40, "guest:guest"), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = hold(send(s).state, ["n1"]);
    const r = feedArrived(s, feed(42, [{ ...cart, label: "Mine", seq: 41, updatedBy: "guest:guest" }], [{ id: "n1", seq: 42, by: "guest:guest" }]), T0);
    // The label is this tab's write, overtaken by the feed. The removal is the other visitor's.
    expect(types(r.effects)).toEqual(["removed", "arrived"]);
    expect(r.effects[1]).toEqual({ type: "arrived", by: "guest:guest", ids: [], removed: ["n1"] });
    expect(r.state.notices.map((x) => x.id)).toEqual(["n1"]);
  });

  it("takes the frame that grew with its own write for its own when the feed overtakes the answer", () => {
    const checkout = frame("checkout", { w: 400, h: 300, seq: 20 });
    const a = shape("a", { frame: "checkout", x: 24, y: 56, seq: 20 });
    let s = act(start([checkout, a]), 1, [{ op: "set", id: "a", frame: "checkout", x: 300, y: 56 }]);
    s = send(s).state;
    const r = feedArrived(s, feed(41, [{ ...a, x: 300, seq: 41, updatedBy: "owner" }, { ...checkout, w: 484, seq: 41 }]), T0);
    expect(r.effects).toEqual([]);
  });

  it("takes a restore this tab ran for its own, by its seq: nothing is announced and nothing is offered to be put back", () => {
    const s = start([cart, valid]);
    // A restore brings rows back under the names they had, here a chat's.
    const restored = feed(48, [{ ...cart, label: "As it was", seq: 48, updatedBy: "claude:shop" }], [{ id: "co-valid", seq: 48, by: "owner" }]);
    const selected = new Set(["co-valid"]);

    const mine = feedArrived(ownWrite(s, 48), restored, T0, { selected });
    expect(mine.effects).toEqual([]);
    expect(mine.state.notices).toEqual([]);
    expect(mine.state.ownSeqs.size).toBe(0);
    expect(viewOf(mine.state).get("cart")).toMatchObject({ label: "As it was" });
    expect(types(feedArrived(s, restored, T0, { selected }).effects)).toEqual(["removed", "arrived"]);
    // A seq the feed has passed already is not kept.
    expect(ownWrite(s, 40)).toBe(s);
  });

  it("takes what arrives under its own name for its own after a write outside the queue with no seq", () => {
    const s = start([cart, valid]);
    const restored = feed(48, [{ ...cart, label: "As it was", seq: 48, updatedBy: "owner" }], [{ id: "co-valid", seq: 48, by: "owner" }]);
    const selected = new Set(["co-valid"]);

    const mine = feedArrived(s, restored, T0, { selected, ownActor: true });
    expect(mine.effects).toEqual([]);
    expect(mine.state.notices).toEqual([]);
    expect([...viewOf(mine.state).keys()]).toEqual(["cart"]);
    expect(viewOf(mine.state).get("cart")).toMatchObject({ label: "As it was" });

    // The same answer in a tab that did not run the restore, and a chat's change beside the restore.
    expect(types(feedArrived(s, restored, T0, { selected }).effects)).toEqual(["removed", "arrived"]);
    expect(types(feedArrived(s, feed(48, [{ ...cart, seq: 48, updatedBy: "claude:shop" }]), T0, { ownActor: true }).effects)).toEqual(["arrived"]);
  });
});

describe("gestures", () => {
  it("holds a dragged element: a chat's new label waits, and after the drop both apply", () => {
    let s = hold(start([cart]), ["cart"]);
    const r = feedArrived(s, feed(43, [{ ...cart, label: "Basket", seq: 43, updatedBy: "claude:shop" }]), T0);
    expect(r.state.base.get("cart")).toMatchObject({ label: "Basket" });
    // Nothing on screen changes for it during the gesture.
    expect(viewOf(r.state).get("cart")).toBe(cart);
    expect(types(r.effects)).toEqual(["arrived"]);
    s = release(r.state, ["cart"]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 400, y: 304 }]);
    expect(viewOf(s).get("cart")).toMatchObject({ label: "Basket", x: 400, y: 304 });
    expect(send(s).ops).toEqual([{ op: "set", id: "cart", frame: null, x: 400, y: 304 }]);
  });

  it("takes an element off the screen when someone removes it during the drag, and drops the gesture's op", () => {
    let s = hold(start([cart, valid]), ["co-valid"]);
    const r = feedArrived(s, feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0);
    expect(viewOf(r.state).has("co-valid")).toBe(false);
    expect(r.state.held.size).toBe(0);
    expect(r.effects).toEqual([
      { type: "removed", notice: { id: "co-valid", by: "claude:shop", seq: 45, elements: [valid], notify: true } },
      { type: "arrived", by: "claude:shop", ids: [], removed: ["co-valid"] },
    ]);
    // The pointer is released afterwards: the move has nothing to act on.
    s = release(r.state);
    const dropped = enqueue(s, { id: 1, ops: [{ op: "set", id: "co-valid", frame: null, x: 500, y: 8 }] }, T0);
    expect(dropped.accepted).toBe(false);
    expect(dropped.state.pending).toEqual([]);
  });

  it("removes a dragged child with its frame", () => {
    const f = frame("F");
    const child = shape("child", { frame: "F", x: 24, y: 56 });
    const s = hold(start([f, child, cart]), ["child"]);
    const r = feedArrived(s, feed(45, [], [{ id: "F", seq: 45, by: "claude:shop" }, { id: "child", seq: 45, by: "claude:shop" }]), T0);
    expect([...viewOf(r.state).keys()]).toEqual(["cart"]);
    const removed = r.effects.filter((e) => e.type === "removed");
    // One notice for the frame, which carries its child.
    expect(removed).toHaveLength(1);
    expect(removed[0].notice).toMatchObject({ id: "F", notify: true, elements: [f, child] });
  });
});

describe("removals by others and Put back", () => {
  it("says nothing about a removal the tab had no stake in", () => {
    const r = feedArrived(start([cart, valid]), feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0);
    expect(r.effects[0]).toMatchObject({ type: "removed", notice: { id: "co-valid", notify: false } });
    expect(r.state.notices).toEqual([]);
  });

  it("offers Put back when the element was selected", () => {
    const r = feedArrived(start([cart, valid]), feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0, { selected: new Set(["co-valid"]) });
    expect(r.state.notices).toHaveLength(1);
    expect(r.state.notices[0]).toMatchObject({ id: "co-valid", by: "claude:shop", notify: true });
  });

  it("drops the waiting ops for a removed element and puts it back with the typed text (edge case 120)", () => {
    const n = note("n1", { text: "Why", seq: 30 });
    let s = hold(start([n, cart]), ["n1"]);
    const r = feedArrived(s, feed(45, [], [{ id: "n1", seq: 45, by: "claude:shop" }]), T0);
    expect(r.state.notices[0].elements).toEqual([n]);
    // The note field still holds what the person typed. It goes into the copy.
    s = amendNotice(r.state, "n1", { text: "Why: the button was below the fold" });
    const back = putBack(s, "n1", 7, T0);
    expect(back.accepted).toBe(true);
    expect(back.state.notices).toEqual([]);
    expect(back.state.pending.map((p) => p.op)).toEqual([{ op: "set", id: "n1", kind: "note", frame: null, x: 0, y: 0, w: 280, h: 64, z: 0, text: "Why: the button was below the fold" }]);
    expect(viewOf(back.state).get("n1")).toMatchObject({ text: "Why: the button was below the fold" });
  });

  it("drops waiting ops that name a removed element, and keeps the rest of their action", () => {
    let s = start([cart, valid]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 80, y: 80 }, { op: "set", id: "co-valid", frame: null, x: 380, y: 80 }]);
    s = act(s, 2, [{ op: "set", id: "connector-aaaaaaaaaa", kind: "connector", from: "cart", to: "co-valid" }]);
    const r = feedArrived(s, feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0);
    expect(r.state.pending.map((p) => p.op)).toEqual([{ op: "set", id: "cart", frame: null, x: 80, y: 80 }]);
    // The connector only this tab knew of goes with its end.
    expect(viewOf(r.state).has("connector-aaaaaaaaaa")).toBe(false);
    expect(r.state.notices[0]).toMatchObject({ id: "co-valid", notify: true });
    expect(r.state.notices[0].elements.map((e) => e.id)).toEqual(["co-valid", "connector-aaaaaaaaaa"]);
  });

  it("does not offer back what the person had removed here anyway", () => {
    let s = act(start([cart, valid]), 1, [{ op: "remove", id: "co-valid" }]);
    const r = feedArrived(s, feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0);
    expect(r.state.notices).toEqual([]);
    expect(r.state.pending).toEqual([]);
    expect(types(r.effects)).toEqual(["arrived"]);
    s = r.state;
    expect(saveStatus(s)).toBe("saved");
  });

  it("puts a frame back with its children and their connectors in one batch (edge case 217)", () => {
    const f = frame("checkout-flow", { title: "Checkout", task: "T-12" });
    const a = shape("co-cart", { frame: "checkout-flow", x: 24, y: 56 });
    const b = shape("co-valid", { frame: "checkout-flow", x: 300, y: 56 });
    const ab = connector("co-cart-co-valid", "co-cart", "co-valid", { frame: "checkout-flow", label: "yes" });
    const out = connector("co-valid-cart", "co-valid", "cart", { frame: "checkout-flow" });
    const removed = [f, a, b, ab, out].map((e) => ({ id: e.id, seq: 45, by: "claude:shop" }));
    const r = feedArrived(start([f, a, b, ab, out, cart]), feed(45, [], removed), T0, { selected: new Set(["co-valid"]) });
    expect(r.state.notices).toHaveLength(1);
    expect([...viewOf(r.state).keys()]).toEqual(["cart"]);

    const back = putBack(r.state, "checkout-flow", 9, T0);
    expect(back.state.pending.map((p) => [p.op.op, (p.op as { id: string }).id, p.action])).toEqual([
      ["set", "checkout-flow", 9],
      ["set", "co-cart", 9],
      ["set", "co-valid", 9],
      ["set", "co-cart-co-valid", 9],
      ["set", "co-valid-cart", 9],
    ]);
    expect(back.state.pending[0].op).toMatchObject({ kind: "frame", title: "Checkout", task: "T-12" });
    expect(send(back.state).ops).toHaveLength(5);
    // On an edit link the frame comes back without its task, which a guest may not send.
    expect(putBack(r.state, "checkout-flow", 9, T0, { guest: true }).state.pending[0].op).not.toHaveProperty("task");
  });

  it("leaves out a connector whose other end is gone by the time of Put back, and says so when nothing is left", () => {
    const ab = connector("a-b", "cart", "co-valid");
    let s = feedArrived(start([cart, valid, ab]), feed(45, [], [{ id: "a-b", seq: 45, by: "claude:shop" }]), T0, { selected: new Set(["a-b"]) }).state;
    s = feedArrived(s, feed(46, [], [{ id: "cart", seq: 46, by: "claude:shop" }]), T0).state;
    const back = putBack(s, "a-b", 3, T0);
    expect(back.accepted).toBe(false);
    expect(back.effects).toEqual([{ type: "cannotPutBack", id: "a-b" }]);
    expect(back.state.notices).toEqual([]);
  });

  it("forgets a notice when the element is live again", () => {
    let s = feedArrived(start([cart, valid]), feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0, { selected: new Set(["co-valid"]) }).state;
    expect(s.notices).toHaveLength(1);
    s = feedArrived(s, feed(46, [{ ...valid, seq: 46 }]), T0).state;
    expect(s.notices).toEqual([]);
  });
});

describe("failed saves", () => {
  it("keeps pending after a network error and retries after 1, 2, 4, 8, 16 and then every 30 seconds (edge case 118)", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", frame: null, x: 96, y: 96 }]);
    const waits: number[] = [];
    let now = T0;
    for (let i = 0; i < 8; i++) {
      s = opsFailed(send(s, now).state, { status: i % 2 ? 503 : 0 }, now).state;
      expect(s.pending).toHaveLength(1);
      expect(viewOf(s).get("cart")).toMatchObject({ x: 96, y: 96 });
      expect(saveStatus(s)).toBe("retrying");
      expect(nextBatch(s, now)).toBeNull();
      waits.push(sendDelay(s, now)! / 1000);
      now = s.retryAt;
    }
    expect(waits).toEqual([1, 2, 4, 8, 16, 30, 30, 30]);
  });

  it("is safe to send twice: the retry of a save that did reach the server changes nothing (edge case 119)", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "once", frame: null, x: 0, y: 200 }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    // The feed already shows the element the lost answer was about.
    const stored = note("note-aaaaaaaaaa", { text: "once", y: 200, seq: 41, createdBy: "owner", updatedBy: "owner" });
    s = feedArrived(s, feed(41, [stored]), T0).state;
    expect([...viewOf(s).keys()]).toEqual(["cart", "note-aaaaaaaaaa"]);
    const again = send(s, s.retryAt);
    expect(again.ops).toEqual([{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "once", frame: null, x: 0, y: 200 }]);
    s = opsSucceeded(again.state, { seq: 41, created: [], updated: [], removed: [], frames: [], warnings: [], version: null, elements: [] }).state;
    expect(s.pending).toEqual([]);
    expect([...s.base.keys()]).toEqual(["cart", "note-aaaaaaaaaa"]);
    expect(saveStatus(s)).toBe("saved");
  });

  const empty = (seq: number, elements: CanvasElement[]) => ({ seq, created: [], updated: [], removed: [], frames: [], warnings: [], version: null, elements });

  it("keeps a new note on screen when the retry of a lost answer is answered before the feed", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "once", frame: null, x: 0, y: 200 }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    // The first try did land, as seq 41. A chat wrote after it. The retry changes nothing, and the
    // server answers it with the row it holds for the id the op named.
    const stored = note("note-aaaaaaaaaa", { text: "once", y: 200, seq: 41, createdBy: "owner", updatedBy: "owner" });
    s = opsSucceeded(send(s, s.retryAt).state, empty(43, [stored])).state;
    expect(s.pending).toEqual([]);
    expect(saveStatus(s)).toBe("saved");
    expect(viewOf(s).get("note-aaaaaaaaaa")).toMatchObject({ text: "once", seq: 41 });
    // The feed then reads both writes back, and only the chat's is someone else's.
    const r = feedArrived(s, feed(43, [stored, { ...cart, label: "B", seq: 43, updatedBy: "claude:shop" }]), T0);
    expect(r.effects).toEqual([{ type: "arrived", by: "claude:shop", ids: ["cart"], removed: [] }]);
  });

  it("keeps a move and a removal on screen when the retry of a lost answer is answered before the feed", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", frame: null, x: 96, y: 96 }, { op: "remove", id: "co-valid" }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    const moved = { ...cart, x: 96, y: 96, seq: 41, updatedBy: "owner" };
    s = opsSucceeded(send(s, s.retryAt).state, empty(41, [moved])).state;
    expect(s.pending).toEqual([]);
    expect(viewOf(s).get("cart")).toMatchObject({ x: 96, y: 96 });
    expect(viewOf(s).has("co-valid")).toBe(false);
    // Nothing of it is announced, and the removal is not offered back.
    const r = feedArrived(s, feed(41, [moved], [{ id: "co-valid", seq: 41, by: "owner" }]), T0, { selected: new Set(["co-valid"]) });
    expect(r.effects).toEqual([]);
    expect(r.state.notices).toEqual([]);
  });

  it("does not announce its own write when the feed brings it before the retry of its lost answer", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    // The label is the lost write. The colour, under the same name, comes from another tab of the owner.
    const r = feedArrived(s, feed(42, [{ ...cart, label: "Mine", seq: 41, updatedBy: "owner" }, { ...valid, color: "red", seq: 42, updatedBy: "owner" }]), T0);
    expect(r.effects).toEqual([{ type: "arrived", by: "owner", ids: ["co-valid"], removed: [] }]);
  });

  it("keeps the part of an action that was stored when a later part is refused, and says so", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `note-${String(i).padStart(10, "a")}`);
    let s = act(start([cart], 40, "guest:Reviewer"), 1, ids.map((id, i): CanvasOp => ({ op: "set", id, kind: "note", frame: null, x: 0, y: 200 + i * 80 })));
    const first = send(s, T0, 50);
    expect(first.ops).toHaveLength(50);
    const made = ids.slice(0, 50).map((id, i) => note(id, { y: 200 + i * 80, createdBy: "guest:Reviewer", updatedBy: "guest:Reviewer" }));
    s = opsSucceeded(first.state, { ...answer(41, made), created: ids.slice(0, 50), updated: [] }).state;
    expect([...s.partial]).toEqual([1]);
    const second = send(s, T0, 50);
    expect(second.ops).toHaveLength(10);
    const r = opsFailed(second.state, { status: 400, detail: { rule: "element_limit" } }, T0);
    expect(r.effects).toEqual([{ type: "dropped", actions: [1], rule: "element_limit", ids: ids.slice(50), partial: [1] }]);
    expect(r.state.partial.size).toBe(0);
    expect(viewOf(r.state).size).toBe(51);
  });

  it("goes offline and sends at once when the browser is back", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "x" }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    s = setOnline(s, false);
    expect(saveStatus(s)).toBe("offline");
    expect(nextBatch(s, T0 + 60_000)).toBeNull();
    s = setOnline(s, true);
    expect(sendDelay(s, T0)).toBe(0);
    expect(saveStatus(s)).toBe("saving");
  });

  it("drops only the action of the refused op and sends the rest again at once (edge case 209)", () => {
    let s = start([shape("locked", { locked: true }), note("n1", { text: "old" })]);
    s = act(s, 1, [{ op: "set", id: "locked", frame: null, x: 400, y: 400 }]);
    s = enqueue(s, { id: 2, ops: [{ op: "set", id: "n1", text: "typed" }], text: beginText(s, "n1", "text") }, T0).state;
    const r = opsFailed(send(s).state, { status: 409, detail: { rule: "locked", op: 1, id: "locked" } }, T0);
    expect(r.effects).toEqual([{ type: "dropped", actions: [1], rule: "locked", ids: ["locked"], partial: [] }]);
    // The move snaps back and the text edit is still there.
    expect(viewOf(r.state).get("locked")).toMatchObject({ x: 0, y: 0 });
    expect(viewOf(r.state).get("n1")).toMatchObject({ text: "typed" });
    expect(sendDelay(r.state, T0)).toBe(0);
    expect(send(r.state).ops).toEqual([{ op: "set", id: "n1", text: "typed" }]);
  });

  it("drops every pending op of the refused action, those still waiting included", () => {
    let s = start([cart, valid]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 8, y: 80 }, { op: "set", id: "co-valid", frame: null, x: 308, y: 80 }]);
    const sent = send(s, T0, 1);
    expect(sent.ops).toHaveLength(1);
    const r = opsFailed(sent.state, { status: 400, detail: { rule: "bad_value", op: 1 } }, T0);
    expect(r.effects[0]).toMatchObject({ type: "dropped", actions: [1], ids: ["cart", "co-valid"] });
    expect(r.state.pending).toEqual([]);
    expect(viewOf(r.state).get("co-valid")).toBe(valid);
  });

  it("sends two actions again one by one when the refused op was merged from both, so a text edit survives a refused move", () => {
    const n = note("n1", { text: "old", x: 0, y: 300 });
    let s = start([n, cart]);
    s = act(s, 1, [{ op: "set", id: "cart", label: "untouched by this" }]);
    s = act(s, 2, [{ op: "set", id: "n1", frame: "nowhere", x: 24, y: 56 }]);
    s = enqueue(s, { id: 3, ops: [{ op: "set", id: "n1", text: "typed" }], text: beginText(s, "n1", "text") }, T0).state;
    const sent = send(s);
    // The move and the text of n1 went out as one op.
    expect(sent.ops).toEqual([
      { op: "set", id: "cart", label: "untouched by this" },
      { op: "set", id: "n1", frame: "nowhere", x: 24, y: 56, text: "typed" },
    ]);
    let r = opsFailed(sent.state, { status: 400, detail: { rule: "frame_missing", op: 2, id: "n1" } }, T0);
    expect(r.effects).toEqual([]);
    expect(r.state.pending).toHaveLength(3);
    // What was not blamed goes first, then each blamed action alone.
    const first = send(r.state);
    expect(first.ops).toEqual([{ op: "set", id: "cart", label: "untouched by this" }]);
    s = opsSucceeded(first.state, answer(41, [{ ...cart, label: "untouched by this" }])).state;
    const move = send(s);
    expect(move.ops).toEqual([{ op: "set", id: "n1", frame: "nowhere", x: 24, y: 56 }]);
    r = opsFailed(move.state, { status: 400, detail: { rule: "frame_missing", op: 1, id: "n1" } }, T0);
    expect(r.effects).toEqual([{ type: "dropped", actions: [2], rule: "frame_missing", ids: ["n1"], partial: [] }]);
    const text = send(r.state);
    expect(text.ops).toEqual([{ op: "set", id: "n1", text: "typed" }]);
    s = opsSucceeded(text.state, answer(42, [{ ...n, text: "typed" }])).state;
    expect(s.pending).toEqual([]);
    expect(viewOf(s).get("n1")).toMatchObject({ text: "typed", frame: null, x: 0, y: 300 });
  });

  it("gives up on a request after five refusals in a row and drops what is left of it", () => {
    let s = start([cart]);
    for (let i = 1; i <= 7; i++) s = act(s, i, [{ op: "set", id: `note-${"abcdefg"[i - 1].repeat(10)}`, kind: "note", text: `n${i}`, frame: null, x: 0, y: i * 100 }]);
    for (let round = 1; round <= MAX_REFUSALS; round++) {
      const r = opsFailed(send(s).state, { status: 400, detail: { rule: "bad_value", op: 1 } }, T0);
      expect(r.effects[0]).toMatchObject({ type: "dropped", actions: [round] });
      s = r.state;
    }
    expect(s.pending).toHaveLength(2);
    const last = opsFailed(send(s).state, { status: 400, detail: { rule: "bad_value", op: 1 } }, T0);
    expect(last.effects[0]).toMatchObject({ type: "dropped", actions: [6, 7] });
    expect(last.state.pending).toEqual([]);
    expect(last.state.rounds).toBe(0);
  });

  it("sends each action alone after a refusal that names no op, so only the failing one is dropped", () => {
    let s = start([cart, valid]);
    s = act(s, 1, [{ op: "set", id: "cart", label: "one" }]);
    s = act(s, 2, [{ op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "x".repeat(50), frame: null, x: 0, y: 300 }]);
    s = act(s, 3, [{ op: "set", id: "co-valid", label: "three" }]);
    let r = opsFailed(send(s).state, { status: 400, detail: { rule: "canvas_bytes_limit" } }, T0);
    expect(r.effects).toEqual([]);
    expect(r.state.pending).toHaveLength(3);

    // An action queued meanwhile waits behind them.
    s = act(r.state, 4, [{ op: "set", id: "cart", color: "red" }]);
    const first = send(s);
    expect(first.ops).toEqual([{ op: "set", id: "cart", label: "one" }]);
    s = opsSucceeded(first.state, answer(41, [{ ...cart, label: "one" }])).state;
    const second = send(s);
    expect(second.ops).toHaveLength(1);
    r = opsFailed(second.state, { status: 400, detail: { rule: "canvas_bytes_limit" } }, T0);
    expect(r.effects).toEqual([{ type: "dropped", actions: [2], rule: "canvas_bytes_limit", ids: ["note-aaaaaaaaaa"], partial: [] }]);
    const third = send(r.state);
    expect(third.ops).toEqual([{ op: "set", id: "co-valid", label: "three" }]);
    s = opsSucceeded(third.state, answer(42, [{ ...valid, label: "three" }])).state;
    expect(send(s).ops).toEqual([{ op: "set", id: "cart", color: "red" }]);
  });

  it("carries on with the queue when the request in the middle of it is refused", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", label: "first" }]);
    const first = send(s);
    // Two more actions arrive while the first request runs.
    s = act(first.state, 2, [{ op: "set", id: "co-valid", color: "pink" }]);
    s = act(s, 3, [{ op: "set", id: "cart", color: "teal" }]);
    s = opsSucceeded(s, answer(41, [{ ...cart, label: "first" }])).state;
    const middle = send(s);
    s = act(middle.state, 4, [{ op: "set", id: "cart", label: "last" }]);
    const r = opsFailed(s, { status: 409, detail: { rule: "locked", op: 1, id: "co-valid" } }, T0);
    expect(r.effects[0]).toMatchObject({ actions: [2] });
    expect(send(r.state).ops).toEqual([{ op: "set", id: "cart", color: "teal", label: "last" }]);
    expect(viewOf(r.state).get("co-valid")).toBe(valid);
    expect(viewOf(r.state).get("cart")).toMatchObject({ label: "last", color: "teal" });
  });

  it("drops an in-flight op for an element someone removed when the server names it", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "co-valid", label: "Mine" }]);
    s = act(s, 2, [{ op: "set", id: "cart", label: "Other" }]);
    s = send(s).state;
    const removed = feedArrived(s, feed(45, [], [{ id: "co-valid", seq: 45, by: "claude:shop" }]), T0);
    // The op is on its way, so it stays in pending, and the element is off the screen.
    expect(removed.state.pending).toHaveLength(2);
    expect(viewOf(removed.state).has("co-valid")).toBe(false);
    expect(removed.state.notices[0]).toMatchObject({ id: "co-valid", notify: true });
    const r = opsFailed(removed.state, { status: 404, detail: { rule: "element_missing", op: 1, id: "co-valid" } }, T0);
    expect(r.effects[0]).toMatchObject({ type: "dropped", actions: [1], rule: "element_missing" });
    expect(r.state.link).toBe("ok");
    expect(send(r.state).ops).toEqual([{ op: "set", id: "cart", label: "Other" }]);
  });

  it("keeps pending when the owner is signed out and sends it after the next successful poll (edge case 123)", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "kept" }]);
    s = opsFailed(send(s).state, { status: 401 }, T0).state;
    expect(saveStatus(s)).toBe("signedOut");
    expect(s.pending).toHaveLength(1);
    expect(nextBatch(s, T0 + 3_600_000)).toBeNull();
    s = feedFailed(s, { status: 401 }, T0).state;
    expect(saveStatus(s)).toBe("signedOut");
    s = feedArrived(s, feed(40), T0).state;
    expect(saveStatus(s)).toBe("saving");
    expect(send(s).ops).toEqual([{ op: "set", id: "cart", label: "kept" }]);
  });

  it("waits for Retry-After on a 429", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "x" }]);
    s = opsFailed(send(s).state, { status: 429, detail: { retryAfter: 20 } }, T0).state;
    expect(sendDelay(s, T0)).toBe(20_000);
    expect(saveStatus(s)).toBe("saving");
    expect(send(s, T0 + 20_000).ops).toHaveLength(1);
    const poll = feedFailed(s, { status: 429, detail: { retryAfter: 7 } }, T0).state;
    expect(poll.pollAfter).toBe(T0 + 7000);
  });

  it("loses pending when the canvas or the link is gone, and hands back the typed text (edge case 210)", () => {
    const n = note("n1", { text: "" });
    let s = start([n, cart], 40, "guest:Reviewer");
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "A long note the guest typed" }], text: beginText(s, "n1", "text") }, T0).state;
    s = act(s, 2, [{ op: "set", id: "cart", frame: null, x: 80, y: 80 }]);
    expect(unsentTexts(s)).toEqual([{ id: "n1", field: "text", text: "A long note the guest typed" }]);
    const r = opsFailed(send(s).state, { status: 404 }, T0);
    expect(r.effects).toEqual([
      { type: "gone", unsent: 2 },
      { type: "lostText", texts: [{ id: "n1", field: "text", text: "A long note the guest typed" }] },
    ]);
    expect(saveStatus(r.state)).toBe("gone");
    // A commit after that is not queued, and its text is handed back too.
    const late = enqueue(r.state, { id: 3, ops: [{ op: "set", id: "n1", text: "More" }], text: beginText(r.state, "n1", "text") }, T0);
    expect(late.accepted).toBe(false);
    expect(late.effects).toEqual([{ type: "lostText", texts: [{ id: "n1", field: "text", text: "More" }] }]);
    // The same end comes from a poll, and from a canvas that someone archived.
    expect(types(feedFailed(s, { status: 404 }, T0).effects)).toEqual(["gone", "lostText"]);
    expect(types(feedArrived(s, { ...feed(41), canvas: { title: "t", description: "", archived: true } }, T0).effects)).toEqual(["gone", "lostText"]);
  });

  it("hands back the typed text of a dropped action", () => {
    const n = note("n1", { text: "old" });
    let s = start([n]);
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "x".repeat(20) }], text: beginText(s, "n1", "text") }, T0).state;
    const r = opsFailed(send(s).state, { status: 400, detail: { rule: "text_too_long", op: 1, id: "n1" } }, T0);
    expect(types(r.effects)).toEqual(["dropped", "lostText"]);
    expect(viewOf(r.state).get("n1")).toBe(n);
  });
});

describe("text that two people commit", () => {
  const n = note("n1", { text: "First draft", seq: 30 });

  it("tells the later author whose change the commit replaced, with their text (edge case 228)", () => {
    let s = start([n]);
    const began = beginText(s, "n1", "text");
    s = hold(s, ["n1"]);
    // While the owner types, a chat commits another text to the same note.
    s = feedArrived(s, feed(44, [{ ...n, text: "The chat's version", seq: 44, updatedBy: "claude:shop" }]), T0).state;
    expect(viewOf(s).get("n1")).toMatchObject({ text: "First draft" });
    s = release(s);
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "The owner's version" }], text: began }, T0).state;
    const r = opsSucceeded(send(s).state, answer(45, [{ ...n, text: "The owner's version", updatedBy: "owner" }]));
    expect(r.effects).toEqual([{ type: "replaced", id: "n1", field: "text", by: "claude:shop", theirs: "The chat's version" }]);
    expect(theirsOp({ id: "n1", field: "text", theirs: "The chat's version" })).toEqual({ op: "set", id: "n1", text: "The chat's version" });
  });

  it("notices a change that reaches the tab after the commit was queued and before it was saved", () => {
    let s = start([n]);
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "Mine" }], text: beginText(s, "n1", "text") }, T0).state;
    s = feedArrived(s, feed(44, [{ ...n, text: "Theirs", seq: 44, updatedBy: "guest:Reviewer" }]), T0).state;
    expect(viewOf(s).get("n1")).toMatchObject({ text: "Mine" });
    const r = opsSucceeded(send(s).state, answer(45, [{ ...n, text: "Mine", updatedBy: "owner" }]));
    expect(r.effects).toEqual([{ type: "replaced", id: "n1", field: "text", by: "guest:Reviewer", theirs: "Theirs" }]);
  });

  it("says nothing when their commit reached the server after this one, because theirs then stands", () => {
    let s = start([n]);
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "Mine" }], text: beginText(s, "n1", "text") }, T0).state;
    s = send(s).state;
    s = feedArrived(s, feed(46, [{ ...n, text: "Theirs", seq: 46, updatedBy: "claude:shop" }]), T0).state;
    const r = opsSucceeded(s, answer(45, [{ ...n, text: "Mine", updatedBy: "owner" }]));
    expect(r.effects).toEqual([]);
    expect(viewOf(r.state).get("n1")).toMatchObject({ text: "Theirs" });
  });

  it("tells the later author also when the other writer goes by the same name", () => {
    // Two visitors of one edit link who both skipped the name.
    let s = start([n], 40, "guest:guest");
    const began = beginText(s, "n1", "text");
    s = hold(s, ["n1"]);
    s = feedArrived(s, feed(44, [{ ...n, text: "Visitor two", seq: 44, updatedBy: "guest:guest" }]), T0).state;
    s = enqueue(release(s), { id: 1, ops: [{ op: "set", id: "n1", text: "Visitor one" }], text: began }, T0).state;
    const r = opsSucceeded(send(s).state, answer(45, [{ ...n, text: "Visitor one", updatedBy: "guest:guest" }]));
    expect(r.effects).toEqual([{ type: "replaced", id: "n1", field: "text", by: "guest:guest", theirs: "Visitor two" }]);
  });

  it("does not take the tab's own earlier edit, still on its way when the next one began, for someone else's", () => {
    let s = start([n]);
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "Mine" }], text: beginText(s, "n1", "text") }, T0).state;
    // The second edit begins before the first is saved.
    const began = beginText(s, "n1", "text");
    expect(began).toEqual({ id: "n1", field: "text", began: "Mine", seq: 30 });
    s = opsSucceeded(send(s).state, answer(45, [{ ...n, text: "Mine", updatedBy: "owner" }])).state;
    s = feedArrived(s, feed(45, [{ ...n, text: "Mine", seq: 45, updatedBy: "owner" }]), T0).state;
    const again = enqueue(s, { id: 2, ops: [{ op: "set", id: "n1", text: "Mine, again" }], text: began }, T0).state;
    expect(again.pending[0].replaced).toBeUndefined();
  });

  it("says nothing when the other writer changed another field, the same text, or was this tab", () => {
    let s = start([n]);
    const began = beginText(s, "n1", "text");
    s = feedArrived(s, feed(44, [{ ...n, color: "red", seq: 44, updatedBy: "claude:shop" }]), T0).state;
    s = enqueue(s, { id: 1, ops: [{ op: "set", id: "n1", text: "Mine" }], text: began }, T0).state;
    expect(s.pending[0].replaced).toBeUndefined();
    s = opsSucceeded(send(s).state, answer(45, [{ ...n, text: "Mine", color: "red", updatedBy: "owner" }])).state;
    // A second edit of this tab's own text.
    const again = enqueue(s, { id: 2, ops: [{ op: "set", id: "n1", text: "Mine, again" }], text: { ...began } }, T0).state;
    expect(again.pending[0].replaced).toBeUndefined();
  });
});

describe("the canvas itself", () => {
  it("follows a rename by someone else", () => {
    const s = feedArrived(start([cart]), { ...feed(41), canvas: { title: "Renamed", description: "now with a description", archived: false } }, T0).state;
    expect(s.canvas).toEqual({ title: "Renamed", description: "now with a description" });
  });

  it("has a sentence of its own for a refused save and never the server's", () => {
    expect(saveErrorText("text_too_long", { kind: "note" })).toBe("This note is too long. The limit is 10,000 characters.");
    expect(saveErrorText("element_limit")).toBe("This canvas is full (1,000 elements).");
    expect(saveErrorText("locked")).toBe("This element is locked by the owner.");
    expect(saveErrorText("asset_missing", { guest: true })).toBe("This image can no longer be added here.");
    expect(saveErrorText("id_case")).toBe("That change could not be saved.");
    expect(saveErrorText(null)).toBe("That change could not be saved.");
  });
});

describe("polling schedule", () => {
  const clock = (over: Partial<Parameters<typeof pollInterval>[0]>) => ({ now: T0, lastActivity: T0, lastChange: T0 - 60_000, visible: true, ...over });

  it("polls every 2 s for 30 s after a change, every 5 s while active, every 30 s after 5 idle minutes", () => {
    expect(pollInterval(clock({ lastChange: T0 - 29_000 }))).toBe(2000);
    expect(pollInterval(clock({ lastChange: T0 - 30_000 }))).toBe(5000);
    expect(pollInterval(clock({ lastActivity: T0 - 299_000 }))).toBe(5000);
    expect(pollInterval(clock({ lastActivity: T0 - 300_000 }))).toBe(30_000);
    // A change by someone else brings the fast interval back for an idle tab.
    expect(pollInterval(clock({ lastActivity: T0 - 400_000, lastChange: T0 - 1000 }))).toBe(2000);
  });

  it("stops after 10 idle minutes and while the tab is hidden", () => {
    const idle = clock({ lastActivity: T0 - 600_000 });
    expect(pollInterval(idle)).toBeNull();
    expect(updatesPaused(idle)).toBe(true);
    expect(pollDelay(idle, T0)).toBeNull();
    const hidden = clock({ visible: false });
    expect(pollInterval(hidden)).toBeNull();
    expect(updatesPaused(hidden)).toBe(false);
  });

  it("polls at once when the tab is visible again or the person is back, and not on every key (edge case 124)", () => {
    expect(pollsAtOnce(clock({ visible: false, lastActivity: T0 - 3_600_000 }), "visible")).toBe(true);
    expect(pollsAtOnce(clock({ lastActivity: T0 - 600_000 }), "activity")).toBe(true);
    expect(pollsAtOnce(clock({ lastActivity: T0 - 1000 }), "activity")).toBe(false);
    expect(pollsAtOnce(clock({ visible: false }), "activity")).toBe(false);
  });

  it("counts the delay from the last poll and waits out a 429", () => {
    expect(pollDelay(clock({}), T0 - 1000)).toBe(4000);
    expect(pollDelay(clock({}), T0 - 9000)).toBe(0);
    expect(pollDelay(clock({ pollAfter: T0 + 12_000 }), T0 - 9000)).toBe(12_000);
  });

  it("catches up in one answer after an hour in a hidden tab, pending included", () => {
    const f = frame("F");
    let s = start([f, cart, valid, image("pic", { frame: "F", x: 24, y: 56 })]);
    s = act(s, 1, [{ op: "set", id: "cart", frame: null, x: 640, y: 640 }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    const hour = T0 + 3_600_000;
    expect(pollInterval({ now: hour, lastActivity: T0, lastChange: T0, visible: false })).toBeNull();
    // One poll on return: a chat changed one element, removed another and added a third meanwhile.
    const r = feedArrived(
      s,
      feed(90, [{ ...valid, label: "Card and address valid?", seq: 71, updatedBy: "claude:shop" }, note("addr-note", { frame: "F", x: 24, y: 320, seq: 88 })], [{ id: "pic", seq: 90, by: "claude:shop" }]),
      hour,
    );
    expect([...viewOf(r.state).keys()]).toEqual(["F", "cart", "co-valid", "addr-note"]);
    expect(viewOf(r.state).get("cart")).toMatchObject({ x: 640, y: 640 });
    expect(r.state.since).toBe(90);
    expect(r.effects).toEqual([
      { type: "removed", notice: expect.objectContaining({ id: "pic", notify: false }) },
      { type: "arrived", by: "claude:shop", ids: ["co-valid", "addr-note"], removed: ["pic"] },
    ]);
    // The move that waited through the hour goes out.
    expect(send(r.state, hour).ops).toEqual([{ op: "set", id: "cart", frame: null, x: 640, y: 640 }]);
    expect(pollInterval({ now: hour, lastActivity: hour, lastChange: r.state.lastChange, visible: true })).toBe(2000);
  });
});

describe("which seqs are this tab's own, for what is unseen (8.18)", () => {
  const empty = (seq: number, elements: CanvasElement[]) => ({ seq, created: [], updated: [], removed: [], frames: [], warnings: [], version: null, elements });

  it("a feed that starts over vouches for nothing: no row of it is this tab's own", () => {
    // The tab was away past the purge: everything the chat changed in between comes as a whole new list.
    const s = start([cart, valid], 12);
    const reset = feed(310, [{ ...cart, seq: 200, updatedBy: "owner" }, { ...valid, seq: 300, updatedBy: "claude:shop" }], [], true);
    expect([...landedIn(s, reset, { ownActor: true })]).toEqual([]);
    const r = feedArrived(s, reset, T0);
    expect(r.effects).toEqual([]);
    expect([...r.state.ownSeqs]).toEqual([]);
  });

  it("the retry of a lost answer that brings another writer's row does not make that row this tab's own", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsFailed(send(s).state, { status: 0 }, T0).state;
    // The first try landed as 41. A chat then wrote the same element as 42. The retry changes nothing and answers with the current row.
    const theirs = { ...cart, label: "Theirs", seq: 42, updatedBy: "claude:shop" };
    s = opsSucceeded(send(s, s.retryAt).state, empty(42, [theirs])).state;
    expect(s.base.get("cart")).toMatchObject({ seq: 42, label: "Theirs" });
    expect(s.ownSeqs.has(42)).toBe(false);
  });

  it("a write that did change something is this tab's own by its seq", () => {
    let s = act(start([cart]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = opsSucceeded(send(s).state, answer(41, [{ ...cart, label: "Mine", updatedBy: "owner" }])).state;
    expect([...s.ownSeqs]).toEqual([41]);
  });

  it("a feed that overtakes the answer names this tab's write, and nobody else's", () => {
    let s = act(start([cart, valid]), 1, [{ op: "set", id: "cart", label: "Mine" }]);
    s = send(s).state;
    const overtaking = feed(42, [{ ...cart, label: "Mine", seq: 41, updatedBy: "owner" }, { ...valid, color: "red", seq: 42, updatedBy: "claude:shop" }]);
    expect([...landedIn(s, overtaking)]).toEqual([41]);
    // With nothing sent, a row under this tab's name is another tab's.
    expect([...landedIn(start([cart, valid]), overtaking)]).toEqual([]);
  });
});
