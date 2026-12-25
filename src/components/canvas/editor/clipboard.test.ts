import { describe, expect, it } from "vitest";
import { ID_PATTERN } from "@/lib/canvas/ids";
import type { SetOp } from "@/lib/canvas/types";
import { clipBounds, clipOf, parseClip, pasteOps, PASTE_STEP } from "./clipboard";
import { canvas, connector, frame, image, note, shape } from "./test-helpers";

const flow = frame("checkout-flow", { title: "Checkout", x: 1000, y: 0 });
const cart = shape("co-cart", { frame: "checkout-flow", x: 24, y: 56, label: "Cart", z: 1, locked: true });
const valid = shape("co-valid", { frame: "checkout-flow", x: 260, y: 96, label: "Card valid?", z: 2 });
const yes = connector("co-yes", "co-cart", "co-valid", { frame: "checkout-flow", label: "yes" });
const out = connector("co-out", "co-valid", "logo", { label: "see" });
const logo = image("logo", { x: 2200, y: 40, asset: 7, alt: "Logo sketch" });
const why = note("why", { x: 0, y: 600, text: "**Why**" });
const all = canvas(flow, cart, valid, yes, out, logo, why);

const byKind = (ops: SetOp[], kind: string) => ops.filter((op) => op.kind === kind);

describe("copy", () => {
  it("takes the selection with canvas coordinates and no frame, and a connector only when both its ends come along", () => {
    const clip = clipOf(all, ["co-cart", "co-valid"], "CV-3");
    expect(clip).toMatchObject({ taskhubCanvas: 1, source: "CV-3" });
    expect(clip!.elements.map((e) => e.id)).toEqual(["co-cart", "co-valid", "co-yes"]);
    expect(clip!.elements[0]).toMatchObject({ frame: null, x: 1024, y: 56 });
    // One end only: the connector stays behind.
    expect(clipOf(all, ["co-valid"], "CV-3")!.elements.map((e) => e.id)).toEqual(["co-valid"]);
  });

  it("takes a frame with everything in it, the children at their place inside it", () => {
    const clip = clipOf(all, ["checkout-flow", "co-cart"], "CV-3")!;
    expect(clip.elements.map((e) => e.id)).toEqual(["checkout-flow", "co-cart", "co-valid", "co-yes"]);
    expect(clip.elements[1]).toMatchObject({ frame: "checkout-flow", x: 24, y: 56 });
    expect(clipBounds(clip)).toEqual({ x: 1000, y: 0, w: 960, h: 540 });
  });

  it("has nothing to copy for connectors alone or an empty selection", () => {
    expect(clipOf(all, ["co-yes"], "CV-3")).toBeNull();
    expect(clipOf(all, [], "CV-3")).toBeNull();
    expect(clipOf(all, ["gone"], "CV-3")).toBeNull();
  });
});

describe("the clipboard text", () => {
  it("round-trips through JSON and refuses anything else", () => {
    const clip = clipOf(all, ["why"], "CV-3")!;
    expect(parseClip(JSON.stringify(clip))).toEqual(clip);
    expect(parseClip("Some pasted words")).toBeNull();
    expect(parseClip('{"taskhubCanvas":2,"source":"CV-3","elements":[]}')).toBeNull();
    expect(parseClip('{"taskhubCanvas":1,"elements":[]}')).toBeNull();
    expect(parseClip('{"taskhubCanvas":1,"source":"CV-3","elements":[{"id":"a","kind":"gadget","x":0,"y":0,"w":1,"h":1}]}')).toBeNull();
    expect(parseClip('{"taskhubCanvas":1,"source":"CV-3","elements":[{"id":"a","kind":"note","x":"0","y":0,"w":1,"h":1}]}')).toBeNull();
    expect(parseClip('{"taskhubCanvas":1,')).toBeNull();
  });
});

describe("paste", () => {
  it("gives every element a new generated id, moves the roots and lets a connector follow its ends", () => {
    const clip = clipOf(all, ["co-cart", "co-valid"], "CV-3")!;
    const paste = pasteOps(clip, all, { x: PASTE_STEP, y: PASTE_STEP });
    expect(paste.ops).toHaveLength(3);
    expect(paste.ids).toHaveLength(2);
    for (const op of paste.ops) {
      expect(op.id).toMatch(ID_PATTERN);
      expect(all.has(op.id as string)).toBe(false);
    }
    const [a, b] = byKind(paste.ops, "shape");
    // Their centres are over the frame they came from, so they join it again, 24 px on.
    expect(a).toMatchObject({ frame: "checkout-flow", x: 48, y: 80, label: "Cart" });
    expect(b).toMatchObject({ frame: "checkout-flow", x: 284, y: 120 });
    expect(byKind(paste.ops, "connector")[0]).toMatchObject({ from: a.id, to: b.id, label: "yes" });
    // A copy is never locked and takes its layer from where it lands.
    expect(a.locked).toBeUndefined();
    expect(a.z).toBeUndefined();
  });

  it("pastes a frame with its children inside the new frame", () => {
    const paste = pasteOps(clipOf(all, ["checkout-flow"], "CV-3")!, all, { x: 0, y: 700 });
    const made = byKind(paste.ops, "frame")[0];
    expect(made).toMatchObject({ x: 1000, y: 700, title: "Checkout" });
    expect(made.frame ?? null).toBeNull();
    expect(paste.ops[0]).toBe(made);
    for (const child of byKind(paste.ops, "shape")) expect(child.frame).toBe(made.id);
    expect(byKind(paste.ops, "shape")[0]).toMatchObject({ x: 24, y: 56 });
  });

  it("drops the task and the lock on an edit link", () => {
    const tasked = canvas(frame("T-12", { title: "Pay button", task: "T-12", locked: true }));
    const clip = clipOf(tasked, ["T-12"], "CV-3")!;
    expect(pasteOps(clip, tasked, { x: 0, y: 600 }).ops[0]).toMatchObject({ task: "T-12" });
    const guest = pasteOps(clip, tasked, { x: 0, y: 600 }, { guest: true }).ops[0];
    expect(guest.task).toBeUndefined();
    expect(guest.locked).toBeUndefined();
  });

  it("names what is left when the images cannot be pasted: the rest, without connectors that lost an end", () => {
    const clip = clipOf(all, ["co-valid", "logo", "why"], "CV-3")!;
    expect(clip.elements.map((e) => e.id)).toEqual(["co-valid", "logo", "why", "co-out"]);
    const paste = pasteOps(clip, all, { x: 24, y: 24 });
    expect(paste.images).toBe(1);
    expect(paste.ops).toHaveLength(4);
    expect(paste.withoutImages.map((op) => op.kind)).toEqual(["shape", "note"]);
  });
});
