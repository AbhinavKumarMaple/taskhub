import { describe, expect, it, vi } from "vitest";
import * as svc from ".";
import { assertOpsBodyBytes } from "../validation";
import { canvasRow, guestOps, insertAsset, liveById, makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });
const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const shape = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "shape", label: id, ...extra });
const arrow = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "connector", from, to, ...extra });

describe("set", () => {
  it("creates with defaults, patches only the fields sent, and rounds coordinates", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [frame("flow"), shape("co-valid", { frame: "flow", shape: "diamond", color: "amber", x: 12.6, y: 80 })]);
    expect(res).toMatchObject({ seq: 1, created: ["flow", "co-valid"], updated: [], removed: [], frames: ["flow"], version: null });
    expect(res.elements).toBeUndefined();
    expect(res.outline).toContain('co-valid shape diamond amber "co-valid"');

    let el = (await liveById(ref)).get("co-valid")!;
    expect(el).toMatchObject({ kind: "shape", frame: "flow", x: 13, y: 80, w: 176, h: 96, locked: false, shape: "diamond", color: "amber", seq: 1 });
    expect(el.createdBy).toBe("claude:shop");

    const patched = await ops(OWNER, ref, [{ op: "set", id: "co-valid", label: "Card valid?" }], {}, { elements: true, outline: false });
    expect(patched).toMatchObject({ seq: 2, created: [], updated: ["co-valid"] });
    expect(patched.outline).toBeUndefined();
    expect(patched.elements).toHaveLength(1);
    el = (await liveById(ref)).get("co-valid")!;
    expect(el).toMatchObject({ label: "Card valid?", shape: "diamond", color: "amber", x: 13, y: 80, createdBy: "claude:shop", updatedBy: "owner", seq: 2 });

    // The retry of a request whose answer was lost changes nothing. It still says what the canvas holds
    // for the ids its ops named, with the seq of the write that did land, and not for a removed one.
    await ops(claude, ref, [{ op: "set", id: "flow", title: "Checkout flow" }]);
    const batch = [{ op: "set", id: "co-valid", label: "Card valid?" }, { op: "set", id: "note-aaaaaaaaaa", kind: "note", text: "once", frame: null, x: 0, y: 900 }, { op: "remove", id: "note-bbbbbbbbbb" }];
    const first = await ops(OWNER, ref, batch, {}, { elements: true, outline: false });
    expect(first).toMatchObject({ seq: 4, created: ["note-aaaaaaaaaa"], updated: [] });
    expect(first.elements?.map((e) => [e.id, e.seq])).toEqual([["note-aaaaaaaaaa", 4], ["co-valid", 2]]);
    await ops(claude, ref, [{ op: "set", id: "flow", title: "Checkout" }]);
    const again = await ops(OWNER, ref, batch, {}, { elements: true, outline: false });
    expect(again).toMatchObject({ seq: 5, created: [], updated: [], removed: [] });
    expect(again.elements?.map((e) => [e.id, e.seq, e.updatedBy])).toEqual([["co-valid", 2, "owner"], ["note-aaaaaaaaaa", 4, "owner"]]);
    // Without `elements` the answer has none, as before.
    expect((await ops(OWNER, ref, batch)).elements).toBeUndefined();
  });

  it("refuses an unknown id without a kind, with a hint for a case slip [12, 149]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("T-12")]);
    await expect(ops(claude, ref, [{ op: "set", id: "co-vald", label: "x" }])).rejects.toMatchObject({
      status: 404,
      code: "not_found",
      message: `op 1 (set "co-vald"): element not found on ${ref}. To create it, send its kind.`,
      extra: { rule: "element_missing", op: 1, id: "co-vald" },
    });
    await expect(ops(claude, ref, [{ op: "set", id: "t-12", title: "x" }])).rejects.toMatchObject({
      status: 404,
      message: `op 1 (set "t-12"): element not found on ${ref}. To create it, send its kind. Did you mean "T-12"?`,
    });
    expect((await canvasRow(ref)).seq).toBe(1);
  });

  it("refuses a kind change, an unknown field, a hex colour and an unknown op [13, 14, 157]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [shape("co-valid")]);
    await expect(ops(claude, ref, [{ op: "set", id: "co-valid", kind: "note" }])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (set "co-valid"): cannot change kind from shape to note`,
      extra: { rule: "kind_change" },
    });
    await expect(ops(claude, ref, [note("n"), { op: "set", id: "co-valid", colour: "red" }])).rejects.toMatchObject({
      message: `op 2 (set "co-valid"): unknown field "colour" for kind shape. Fields: shape, label, color, size, frame, x, y, w, h, z.`,
      extra: { rule: "unknown_field", op: 2, id: "co-valid" },
    });
    await expect(ops(claude, ref, [note("n"), { op: "set", id: "co-valid", color: "#ff0000" }])).rejects.toMatchObject({
      message: `op 2 (set "co-valid"): color must be one of gray, blue, green, amber, red, purple, pink, teal (got "#ff0000").`,
    });
    await expect(ops(claude, ref, [{ op: "set", type: "note" }])).rejects.toMatchObject({ message: `op 1 (set): unknown field "type". Did you mean "kind"?` });
    await expect(ops(claude, ref, [{ op: "add", id: "x" }])).rejects.toMatchObject({
      message: `op 1: unknown op "add". Use set, remove, graph or layout.`,
      extra: { rule: "unknown_op", op: 1 },
    });
    expect((await liveById(ref)).has("n")).toBe(false);
  });

  it("refuses an id that differs only by case, and the id none [22, 148]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("T-12")]);
    await expect(ops(claude, ref, [frame("t-12")])).rejects.toMatchObject({
      status: 409,
      message: `op 1 (set "t-12"): the id differs only by case from "T-12".`,
      extra: { rule: "id_case" },
    });
    await expect(ops(claude, ref, [note("none")])).rejects.toMatchObject({ status: 400, extra: { rule: "id_reserved" } });
  });

  it("keeps elements with the ids constructor and toString apart [148]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("constructor", { text: "a" }), note("toString", { text: "b" })]);
    await ops(claude, ref, [{ op: "set", id: "constructor", text: "c" }]);
    const live = await liveById(ref);
    expect(live.get("constructor")).toMatchObject({ text: "c" });
    expect(live.get("toString")).toMatchObject({ text: "b" });
    expect(await svc.getOutline(claude, ref)).toContain('constructor note "c"');
  });

  it("revives a tombstoned id with only the fields sent [23]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [shape("a", { color: "red", label: "Old" }), shape("b")]);
    await ops(OWNER, ref, [{ op: "set", id: "a", locked: true }]);
    await ops(OWNER, ref, [{ op: "remove", ids: ["a", "b"] }]);

    const res = await ops(OWNER, ref, [shape("a", { label: "New" }), note("b")]);
    expect(res.created).toEqual(["a", "b"]);
    const live = await liveById(ref);
    // Same kind: the maker stays and the reviver is the last editor. Another kind: the writer made it.
    expect(live.get("a")).toMatchObject({ label: "New", locked: false, createdBy: "claude:shop", updatedBy: "owner" });
    expect(live.get("a")).not.toHaveProperty("color");
    expect(live.get("b")).toMatchObject({ kind: "note", createdBy: "owner" });
  });

  it("ignores server-stamped fields and a locked value that is already stored [28, 147]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1")]);
    const el = (await svc.getElements(claude, ref)).elements[0];
    const res = await ops(claude, ref, [{ op: "set", ...el, text: "Changed", seq: 99, createdBy: "x", created_by: "y", deletedAt: "2026-01-01T00:00:00.000Z" }]);
    expect(res.updated).toEqual(["n1"]);
    expect((await liveById(ref)).get("n1")).toMatchObject({ text: "Changed", locked: false, createdBy: "claude:shop", seq: 2 });
    // Sent back whole and unchanged: nothing is written.
    const same = await ops(claude, ref, [{ op: "set", ...(await svc.getElements(claude, ref)).elements[0] }]);
    expect(same).toMatchObject({ seq: 2, updated: [] });
  });

  it("asks a chat for an id and generates one for the owner and a guest [142]", async () => {
    const { ref, claude } = await makeCanvas();
    await expect(ops(claude, ref, [{ op: "set", kind: "note", text: "x" }, note("n2")])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (set): send an id for the new note, for example "t12-why". An id makes a retry safe.`,
      extra: { rule: "id_required", op: 1 },
    });
    await expect(ops(claude, ref, [{ op: "set", text: "x" }])).rejects.toMatchObject({ message: "op 1 (set): send an id, or a kind to create a new element." });
    const owner = await ops(OWNER, ref, [{ op: "set", kind: "note", text: "x" }]);
    expect(owner.created[0]).toMatch(/^note-[a-z2-7]{10}$/);
    const guest = await guestOps(ref, [{ op: "set", kind: "shape" }]);
    expect(guest.created[0]).toMatch(/^shape-[a-z2-7]{10}$/);
    await expect(guestOps(ref, [note("T-13")])).rejects.toMatchObject({ status: 400, extra: { rule: "guest_id" } });
  });
});

describe("stacking", () => {
  it("puts a new element on top of its siblings, and stores a z the caller sends", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f"), note("a", { frame: "f" }), note("b", { frame: "f" }), note("loose")]);
    const z = async (id: string) => (await liveById(ref)).get(id)!.z;
    // Frames and loose elements share one order. The children of a frame have their own.
    expect([await z("f"), await z("loose"), await z("a"), await z("b")]).toEqual([1, 2, 1, 2]);
    // "Send to back" is the lowest minus 1, "Bring to front" the highest plus 1.
    expect((await ops(OWNER, ref, [{ op: "set", id: "b", z: 0 }])).updated).toEqual(["b"]);
    expect((await ops(claude, ref, [{ op: "set", id: "a", z: 2.5 }])).updated).toEqual(["a"]);
    expect([await z("a"), await z("b")]).toEqual([2.5, 0]);
    expect((await ops(claude, ref, [{ op: "set", id: "a", z: 2.5 }])).updated).toEqual([]);
    expect((await ops(claude, ref, [note("c", { frame: "f" })])).created).toEqual(["c"]);
    expect(await z("c")).toBe(3.5);
    await expect(ops(claude, ref, [{ op: "set", id: "a", z: 1_000_001 }])).rejects.toMatchObject({ status: 400, message: `op 1 (set "a"): z must be between -1000000 and 1000000.` });
  });
});

describe("the merge", () => {
  it("replaces nested values whole and clears an optional field on null [19 to 21]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const a = await insertAsset(space.id);
    const b = await insertAsset(space.id);
    await ops(claude, ref, [
      frame("T-1"),
      shape("s", { color: "red", size: "l" }),
      { op: "set", id: "cmp", kind: "compare", frame: "T-1", before: { asset: a, alt: "Checkout page before", label: "Old" }, after: { asset: b, alt: "Checkout page after" }, note: "Moved" },
    ]);
    await expect(ops(claude, ref, [{ op: "set", id: "cmp", before: { alt: "new text" } }])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (set "cmp"): before.asset is required`,
    });
    await ops(claude, ref, [{ op: "set", id: "cmp", before: { asset: a, alt: "Checkout page, again" } }]);
    const cmp = (await liveById(ref)).get("cmp")!;
    expect(cmp).toMatchObject({ before: { asset: a, alt: "Checkout page, again" }, after: { asset: b }, note: "Moved" });
    expect((cmp as { before: object }).before).not.toHaveProperty("label");

    await ops(claude, ref, [{ op: "set", id: "s", color: null }]);
    const s = (await liveById(ref)).get("s")!;
    expect(s).not.toHaveProperty("color");
    expect(s).toMatchObject({ size: "l" });
    await expect(ops(claude, ref, [{ op: "set", id: "T-1", title: null }])).rejects.toMatchObject({ status: 400, message: `op 1 (set "T-1"): title is required` });
  });

  it("refuses __proto__ as an unknown field [151]", async () => {
    const { ref, claude } = await makeCanvas();
    const op = JSON.parse(`{"op":"set","id":"n1","kind":"note","__proto__":{"text":"x"}}`);
    await expect(ops(claude, ref, [op])).rejects.toMatchObject({ status: 400, extra: { rule: "unknown_field", op: 1 } });
    expect(({} as { text?: string }).text).toBeUndefined();
  });
});

describe("order inside a batch", () => {
  it("removes then creates one id as one row, replaced whole [143]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f"), shape("x", { frame: "f", color: "red" }), shape("y", { frame: "f" }), arrow("x-y", "x", "y")]);
    const res = await ops(claude, ref, [{ op: "remove", id: "x" }, shape("x", { frame: "f", label: "Again" })]);
    expect(res.updated).toContain("x");
    expect(res.created).toEqual([]);
    expect(res.removed).toEqual(["x-y"]);
    const x = (await liveById(ref)).get("x")!;
    expect(x).toMatchObject({ label: "Again" });
    expect(x).not.toHaveProperty("color");
  });

  it("writes nothing for an id created and removed in the same batch [144]", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [note("keep"), note("temp"), { op: "remove", id: "temp" }]);
    expect(res).toMatchObject({ created: ["keep"], removed: [] });
    expect((await storedRows(ref)).has("temp")).toBe(false);
  });

  it("merges two sets on one id in order", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [shape("s", { label: "One" }), { op: "set", id: "s", color: "blue" }, { op: "set", id: "s", label: "Two" }]);
    expect((await liveById(ref)).get("s")).toMatchObject({ label: "Two", color: "blue", seq: 1 });
  });
});

describe("atomic batches and repeats", () => {
  it("writes nothing when one op fails, and names that op [15]", async () => {
    const { ref, claude } = await makeCanvas();
    const batch = [note("a"), note("b"), note("c"), { op: "set", id: "d", kind: "note", text: 5 }, note("e")];
    await expect(ops(claude, ref, batch)).rejects.toMatchObject({ status: 400, extra: { op: 4, id: "d", rule: "bad_value" }, message: expect.stringMatching(/^op 4 \(set "d"\): text/) });
    expect((await storedRows(ref)).size).toBe(0);
    expect((await canvasRow(ref)).seq).toBe(0);
  });

  it("changes nothing on a repeat, even with an if_seq older than its own write [16, 145]", async () => {
    const { ref, claude } = await makeCanvas();
    const batch = [frame("f"), note("a", { frame: "f" }), shape("s", { frame: "f" }), shape("t", { frame: "f" }), arrow("s-t", "s", "t")];
    const first = await ops(claude, ref, batch, { ifSeq: 0 });
    expect(first.seq).toBe(1);
    const before = await svc.listActivity(OWNER, { entityRef: ref });
    const again = await ops(claude, ref, batch, { ifSeq: 0 });
    expect(again).toMatchObject({ seq: 1, created: [], updated: [], removed: [], frames: ["f"], version: null });
    expect(again.outline).toBe(first.outline);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items).toHaveLength(before.items.length);
    expect(await svc.listVersions(OWNER, ref)).toEqual([]);
  });
});

describe("remove", () => {
  it("takes the children of a frame and the connectors of an element with it [51, 56]", async () => {
    const { ref, claude } = await makeCanvas();
    const children = Array.from({ length: 30 }, (_, i) => note(`n${i}`, { frame: "big" }));
    await ops(claude, ref, [frame("big"), ...children, frame("flow"), shape("a", { frame: "flow" }), shape("b", { frame: "flow" }), shape("c", { frame: "flow" })]);
    await ops(claude, ref, [arrow("a-b", "a", "b"), arrow("c-a", "c", "a"), arrow("a-c", "a", "c"), arrow("b-c", "b", "c")]);

    const one = await ops(claude, ref, [{ op: "remove", id: "a" }]);
    expect(one.removed.sort()).toEqual(["a", "a-b", "a-c", "c-a"]);
    expect(one.version).toBeNull();

    const all = await ops(claude, ref, [{ op: "remove", id: "big" }]);
    expect(all.removed).toHaveLength(31);
    // More than 20 elements go, so a version is taken first.
    expect(all.version).toMatchObject({ reason: "bulk_remove" });
    const rows = await storedRows(ref);
    expect(rows.get("big")).toMatchObject({ kind: "frame", props: {}, x: 0, w: 0, updatedBy: "claude:shop" });
    expect(rows.get("n3")?.deletedAt).toBeInstanceOf(Date);
    expect(rows.get("n3")).toMatchObject({ frame: "big", props: {}, createdBy: "claude:shop" });
  });

  it("answers a repeat with already_removed [24]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1")]);
    await ops(claude, ref, [{ op: "remove", id: "n1" }]);
    const res = await ops(claude, ref, [{ op: "remove", ids: ["n1", "never"] }]);
    expect(res).toMatchObject({ seq: 2, removed: [] });
    expect(res.warnings.map((w) => [w.code, w.id])).toEqual([
      ["already_removed", "n1"],
      ["already_removed", "never"],
    ]);
    expect(res.outline).toContain("already_removed n1:");
  });
});

describe("limits", () => {
  it("stops at 1,000 elements and warns above 900 [25]", async () => {
    const { ref } = await makeCanvas();
    for (let b = 0; b < 5; b++) {
      const res = await ops(OWNER, ref, Array.from({ length: 200 }, (_, i) => note(`n${b}-${i}`, { x: i * 300, y: b * 100 })), {}, { outline: false });
      expect(res.warnings.some((w) => w.code === "near_limit")).toBe(b === 4);
    }
    await expect(ops(OWNER, ref, [note("one-more", { x: 0, y: 900 }), note("and-more", { x: 0, y: 1000 })])).rejects.toMatchObject({
      status: 400,
      message: `${ref} would have 1,002 elements; the limit is 1,000. Remove some or start a new canvas.`,
      extra: { rule: "element_limit" },
    });
    // Swapping one for another still fits.
    const swap = await ops(OWNER, ref, [{ op: "remove", id: "n0-0" }, note("one-more", { x: 0, y: 900 })], {}, { outline: false });
    expect(swap.created).toEqual(["one-more"]);
  });

  it("stops at 100 frames", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, Array.from({ length: 100 }, (_, i) => frame(`f${i}`, { x: i * 1100, y: 0 })), {}, { outline: false });
    await expect(ops(OWNER, ref, [frame("f100", { x: 0, y: 2000 })])).rejects.toMatchObject({
      status: 400,
      message: `${ref} already has 100 frames (the limit).`,
      extra: { rule: "frame_limit" },
    });
  });

  it("limits text, the data of one element, the whole canvas, coordinates and the body [26, 27, 67]", async () => {
    const { ref, claude } = await makeCanvas();
    await expect(ops(claude, ref, [note("a"), note("n1", { text: "x".repeat(10_001) })])).rejects.toMatchObject({
      message: `op 2 (set "n1"): text must be at most 10,000 characters.`,
      extra: { rule: "text_too_long", op: 2, id: "n1" },
    });
    await expect(ops(claude, ref, [note("n1", { text: "\u0001".repeat(10_000) })])).rejects.toMatchObject({
      message: `op 1 (set "n1"): this element holds 59 KB of data; the limit is 32 KB.`,
      extra: { rule: "props_limit" },
    });
    await expect(ops(claude, ref, [note("n1", { x: 2_000_000, y: 0 })])).rejects.toMatchObject({ message: `op 1 (set "n1"): x must be between -1000000 and 1000000.` });
    await expect(ops(claude, ref, [note("n1", { x: 5 })])).rejects.toMatchObject({ message: `op 1 (set "n1"): send both x and y, or neither` });
    expect(() => assertOpsBodyBytes(1_468_006)).toThrowError("The request body is 1.4 MB; the limit is 1 MB. Send fewer ops per call.");

    const big = "é".repeat(10_000);
    await ops(OWNER, ref, Array.from({ length: 50 }, (_, i) => note(`big${i}`, { text: big, x: 0, y: i * 100 })), {}, { outline: false });
    await expect(ops(OWNER, ref, Array.from({ length: 5 }, (_, i) => note(`more${i}`, { text: big, x: 400, y: i * 100 })))).rejects.toMatchObject({
      status: 400,
      message: `${ref} holds too much text (1.0 MB). Remove some notes or start a new canvas.`,
      extra: { rule: "canvas_bytes_limit" },
    });
    expect((await liveById(ref)).has("more0")).toBe(false);
  });

  it("limits graph and layout ops in one batch [155]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, Array.from({ length: 6 }, (_, i) => frame(`f${i}`)));
    await expect(ops(claude, ref, Array.from({ length: 6 }, (_, i) => ({ op: "layout", frame: `f${i}` })))).rejects.toMatchObject({
      status: 400,
      message: "A batch can hold at most 5 graph and layout ops.",
      extra: { rule: "layout_limit" },
    });
    await expect(ops(claude, ref, [{ op: "layout", frame: "f1" }, note("n"), { op: "layout", frame: "f1" }])).rejects.toMatchObject({
      message: `op 3 (layout "f1"): frame "f1" is already laid out by op 1.`,
    });
    await expect(guestOps(ref, [{ op: "layout", frame: "f1" }, { op: "layout", frame: "f2" }])).rejects.toMatchObject({ message: "A batch can hold at most 1 graph and layout ops." });
    await expect(guestOps(ref, [{ op: "graph", frame: "f1", nodes: [] }])).rejects.toMatchObject({ status: 403, message: `op 1 (graph "f1"): This link cannot do that` });
    // A guest cannot turn a frame into a flowchart either, which would let `layout` run dagre on it.
    await expect(guestOps(ref, [{ op: "set", id: "f1", layout: "flow" }])).rejects.toMatchObject({ status: 403, extra: { rule: "not_allowed" } });
    expect((await guestOps(ref, [{ op: "set", id: "f1", layout: "row" }])).updated).toEqual(["f1"]);
  });

  it("never places an element past the edge of the canvas", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(OWNER, ref, [note("far", { x: 0, y: 999_990 })]);
    // A loose element goes under everything, which here is past the last coordinate a later write could send back.
    await expect(ops(claude, ref, [note("first", { x: 0, y: 0 }), note("next")])).rejects.toMatchObject({
      status: 400,
      code: "invalid",
      message: expect.stringMatching(/^op 2 \(set "next"\): there is no room to place "next": it would sit at 0,10\d{5}, past the edge of the canvas at 1000000\. Send x and y, or start a new canvas\.$/),
      extra: { rule: "bad_value", op: 2, id: "next" },
    });
    expect((await liveById(ref)).has("first")).toBe(false);
    expect((await ops(claude, ref, [note("next", { x: 0, y: 0 })])).created).toEqual(["next"]);
  });
});

describe("if_seq", () => {
  it("refuses a batch whose elements changed since, with the outline of its frames [31, 32]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("flow"), shape("co-valid", { frame: "flow" }), frame("other"), note("n1", { frame: "other" })]);
    await ops(OWNER, ref, [{ op: "set", id: "co-valid", x: 300, y: 200, frame: "flow" }]);

    const stale = ops(claude, ref, [{ op: "set", id: "co-valid", label: "Card valid?" }], { ifSeq: 1 });
    await expect(stale).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      message: `${ref} changed since seq 1: co-valid (seq 2, by owner). Read the outline and retry.`,
      extra: { rule: "stale", seq: 2 },
    });
    const outline = await stale.catch((e: { extra: { outline: string } }) => e.extra.outline);
    expect(outline).toContain("frame flow");
    expect(outline).not.toContain("frame other");
    expect((await liveById(ref)).get("co-valid")).not.toHaveProperty("label", "Card valid?");

    // Only an element the batch does not touch changed since seq 1.
    const fresh = await ops(claude, ref, [{ op: "set", id: "n1", text: "Still fine" }], { ifSeq: 1 });
    expect(fresh.seq).toBe(3);
    // A new id is never a conflict.
    expect((await ops(claude, ref, [note("n2", { frame: "other" })], { ifSeq: 0 })).created).toEqual(["n2"]);
  });

  it("checks a whole frame for frame-level ops, and a move between frames stamps both", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f1"), frame("f2"), frame("f3"), note("a", { frame: "f1" }), note("b", { frame: "f1" }), note("c", { frame: "f3" })]);
    await ops(OWNER, ref, [{ op: "set", id: "b", frame: "f2", x: 24, y: 56 }]);
    const rows = await storedRows(ref);
    expect([rows.get("f1")?.seq, rows.get("f2")?.seq, rows.get("f3")?.seq]).toEqual([2, 2, 1]);
    // The owner's move changed no field of either frame, so they keep their last editor.
    expect(rows.get("f1")?.updatedBy).toBe("claude:shop");

    await expect(ops(claude, ref, [{ op: "layout", frame: "f1" }, { op: "set", id: "a", x: 300, y: 300, frame: "f1" }], { ifSeq: 1 })).rejects.toMatchObject({ status: 409, extra: { rule: "stale" } });
    await expect(svc.removeFrame(claude, ref, "f2", { ifSeq: 1, force: true })).rejects.toMatchObject({ status: 409 });
    expect((await svc.removeFrame(claude, ref, "f3", { ifSeq: 1 })).removed.sort()).toEqual(["c", "f3"]);
    // A removal inside the frame since then is seen too.
    await ops(OWNER, ref, [{ op: "remove", id: "a" }]);
    await expect(svc.removeFrame(claude, ref, "f1", { ifSeq: 3 })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("a (seq 4, by owner)") });
  });

  it("refuses a value below the purge and above the canvas [146]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1"), note("n2")]);
    await expect(ops(claude, ref, [{ op: "set", id: "n1", text: "x" }], { ifSeq: 9 })).rejects.toMatchObject({ status: 400 });
    await ops(claude, ref, [{ op: "remove", id: "n2" }], {}, { now: new Date(Date.now() - 40 * 86_400_000) });
    await ops(claude, ref, [{ op: "set", id: "n1", text: "after the purge" }]);
    expect((await canvasRow(ref)).purgedSeq).toBe(2);
    await expect(ops(claude, ref, [{ op: "set", id: "n1", text: "y" }], { ifSeq: 1 })).rejects.toMatchObject({
      status: 409,
      message: `${ref} changed too much since seq 1 to check. Read the outline and retry.`,
    });
    await expect(ops(claude, ref, [{ op: "set", id: "n1", text: "y" }], { ifSeq: -1 })).rejects.toMatchObject({ status: 400 });
  });
});

describe("two writers", () => {
  it("keeps a chat's label and the owner's drag of the same shape [33]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("flow"), shape("s", { frame: "flow" })]);
    await ops(claude, ref, [{ op: "set", id: "s", label: "Card and address valid?" }]);
    await ops(OWNER, ref, [{ op: "set", id: "s", frame: "flow", x: 400, y: 200 }]);
    expect((await liveById(ref)).get("s")).toMatchObject({ label: "Card and address valid?", x: 400, y: 200, updatedBy: "owner" });
  });

  it("applies a drag in the frame it was made in [152]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [frame("F1"), frame("F2"), note("x", { frame: "F1", x: 24, y: 56 })]);
    await ops(OWNER, ref, [{ op: "set", id: "x", frame: "F2", x: 500, y: 300 }]);
    // Tab B has not polled: it still thinks x is in F1.
    const res = await ops(OWNER, ref, [{ op: "set", id: "x", frame: "F1", x: 40, y: 80 }]);
    expect((await liveById(ref)).get("x")).toMatchObject({ frame: "F1", x: 40, y: 80 });
    expect(res.updated.sort()).toEqual(["F1", "F2", "x"]);
  });
});

describe("locks", () => {
  it("lets only the owner lock, and protects a locked element [29, 30]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1")]);
    await expect(ops(claude, ref, [note("a"), { op: "set", id: "n1", locked: true }])).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: `op 2 (set "n1"): only the owner can lock or unlock. Leave "locked" out.`,
    });
    await expect(ops(claude, ref, [note("n9", { locked: true })])).rejects.toMatchObject({ status: 403 });
    await ops(OWNER, ref, [{ op: "set", id: "n1", locked: true }]);
    for (const op of [{ op: "set", id: "n1", text: "x" }, { op: "remove", id: "n1" }]) {
      await expect(ops(claude, ref, [op])).rejects.toMatchObject({ status: 409, message: expect.stringContaining("this element is locked by the owner."), extra: { rule: "locked" } });
      await expect(guestOps(ref, [op])).rejects.toMatchObject({ status: 409 });
    }
    // The stored value is ignored, and so is a write that changes nothing.
    expect((await ops(claude, ref, [{ op: "set", id: "n1", locked: true, text: "Why" }])).updated).toEqual([]);
    await expect(ops(claude, ref, [{ op: "set", id: "n1", locked: false }])).rejects.toMatchObject({ status: 403 });
    // The owner edits a locked element.
    expect((await ops(OWNER, ref, [{ op: "set", id: "n1", text: "Owner text" }])).updated).toEqual(["n1"]);
  });

  it("protects everything in a locked frame [46]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("T-12", { layout: "flow" }), shape("a", { frame: "T-12" }), frame("open"), note("n", { frame: "open" })]);
    await ops(OWNER, ref, [{ op: "set", id: "T-12", locked: true }]);
    const locked = { status: 409, message: expect.stringContaining(`frame "T-12" is locked by the owner.`) };
    await expect(ops(claude, ref, [note("new", { frame: "T-12" })])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "set", id: "a", label: "x" }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "set", id: "n", frame: "T-12" }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "remove", id: "a" }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "graph", frame: "T-12", nodes: [{ id: "a", label: "A" }] }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "layout", frame: "T-12" }])).rejects.toMatchObject(locked);
    await expect(svc.replaceFrame(claude, ref, "T-12", { elements: [], force: true })).rejects.toMatchObject({ status: 409 });
    await expect(guestOps(ref, [{ op: "set", id: "a", label: "x" }])).rejects.toMatchObject({ status: 409 });
    expect((await ops(OWNER, ref, [note("new", { frame: "T-12" })])).created).toEqual(["new"]);
  });

  it("refuses a removal whose cascade reaches a locked element [153, 154]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f"), shape("a", { frame: "f" }), shape("b", { frame: "f" }), arrow("c9", "a", "b"), note("kept", { frame: "f" })]);
    await ops(OWNER, ref, [{ op: "set", id: "c9", locked: true }]);
    await expect(ops(claude, ref, [note("x"), { op: "remove", id: "a", force: true }])).rejects.toMatchObject({
      status: 409,
      message: `op 2 (remove "a"): this would also remove "c9", which is locked by the owner.`,
      extra: { rule: "locked_cascade", op: 2, id: "a" },
    });
    await ops(OWNER, ref, [{ op: "set", id: "c9", locked: false }, { op: "set", id: "kept", locked: true }]);
    await expect(guestOps(ref, [{ op: "remove", id: "f" }])).rejects.toMatchObject({
      status: 409,
      message: `op 1 (remove "f"): this would also remove "kept", which is locked by the owner.`,
    });
    expect((await ops(OWNER, ref, [{ op: "remove", id: "f" }])).removed).toHaveLength(5);
  });

  it("does not let a connector be pointed into a locked frame", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("shut"), shape("in", { frame: "shut" }), frame("open"), shape("a", { frame: "open" }), shape("b", { frame: "open" }), arrow("c", "a", "b")]);
    await ops(OWNER, ref, [{ op: "set", id: "shut", locked: true }]);
    // The `from` end decides which frame a connector is in, so each of these would add it to the locked frame.
    const locked = { status: 409, code: "conflict", message: `op 1 (set "c"): frame "shut" is locked by the owner.`, extra: { rule: "locked", op: 1, id: "c" } };
    await expect(ops(claude, ref, [{ op: "set", id: "c", from: "in" }])).rejects.toMatchObject(locked);
    await expect(guestOps(ref, [{ op: "set", id: "c", from: "in" }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [{ op: "set", id: "c", from: "shut", to: "a" }])).rejects.toMatchObject(locked);
    await expect(ops(claude, ref, [arrow("c2", "in", "b")])).rejects.toMatchObject({ status: 409, extra: { rule: "locked" } });
    expect((await liveById(ref)).get("c")).toMatchObject({ from: "a", to: "b", frame: "open" });
    // Ending on a locked element leaves the connector in its own frame.
    expect((await ops(claude, ref, [{ op: "set", id: "c", to: "in" }])).updated).toEqual(["c"]);
    expect((await liveById(ref)).get("c")).toMatchObject({ frame: "open" });
    expect((await ops(OWNER, ref, [{ op: "set", id: "c", from: "in", to: "a" }])).updated).toEqual(["c"]);
    expect((await liveById(ref)).get("c")).toMatchObject({ frame: "shut" });
  });

  it("names a locked element that a graph or a frame replace would drop", async () => {
    const { ref, claude } = await makeCanvas();
    const nodes = [{ id: "a", label: "A" }, { id: "b", label: "B" }];
    await ops(claude, ref, [{ op: "graph", frame: "g", nodes, edges: [["a", "b"]] }, note("n", { frame: "g" })]);
    await ops(OWNER, ref, [{ op: "set", id: "a-b", locked: true }, { op: "set", id: "n", locked: true }]);
    await expect(ops(claude, ref, [{ op: "graph", frame: "g", nodes, edges: [] }])).rejects.toMatchObject({
      status: 409,
      message: `op 1 (graph "g"): this would also remove "a-b", which is locked by the owner.`,
      extra: { rule: "locked_cascade", op: 1 },
    });
    await expect(svc.replaceFrame(claude, ref, "g", { force: true, elements: [{ id: "a" }, { id: "b" }, { id: "a-b" }] })).rejects.toMatchObject({
      status: 409,
      message: `this would also remove "n", which is locked by the owner.`,
      extra: { rule: "locked_cascade" },
    });
    // Sent again as it stands, the graph changes nothing and is not refused.
    expect(await ops(claude, ref, [{ op: "graph", frame: "g", nodes, edges: [["a", "b"]] }])).toMatchObject({ created: [], updated: [], removed: [] });
    expect((await liveById(ref)).size).toBe(5);
  });
});

describe("task", () => {
  it("checks a task only when the write names a new one [37, 8, 9, 140]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const other = await makeCanvas();
    const mine = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    const theirs = await svc.createTask(OWNER, { spaceId: other.space.id, title: "Elsewhere" });
    await expect(ops(claude, ref, [frame("f", { task: theirs.ref })])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (set "f"): Task ${theirs.ref} not found in this Space`,
      extra: { rule: "task_missing" },
    });
    await expect(ops(claude, ref, [frame("f", { task: "T-99999" })])).rejects.toMatchObject({ message: `op 1 (set "f"): Task T-99999 not found in this Space` });

    await ops(claude, ref, [frame("f", { task: mine.ref.toLowerCase() })]);
    expect((await liveById(ref)).get("f")).toMatchObject({ task: mine.ref });
    expect((await svc.getTask(OWNER, mine.ref)).canvases).toEqual([{ ref, title: expect.any(String), frame: "f" }]);

    // The task goes away. The stale ref stays as text and blocks no other write.
    await svc.archiveTask(OWNER, mine.ref);
    await svc.deleteTask(OWNER, mine.ref);
    await ops(claude, ref, [{ op: "set", id: "f", title: "Renamed by a chat" }]);
    await ops(OWNER, ref, [{ op: "set", id: "f", frame: null, x: 800, y: 40 }]);
    const el = (await svc.getElements(claude, ref, { ids: "f" })).elements[0];
    await ops(claude, ref, [{ op: "set", ...el, color: "blue" }]);
    expect((await liveById(ref)).get("f")).toMatchObject({ task: mine.ref, title: "Renamed by a chat", x: 800, color: "blue" });

    // A task that moves under another parent gets a new ref. The old one stays on the canvas as text.
    const parent = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout" });
    const child = await svc.createTask(OWNER, { spaceId: space.id, title: "Pay button" });
    await ops(claude, ref, [frame("g", { task: child.ref })]);
    const moved = await svc.updateTask(OWNER, child.ref, { parent: parent.ref });
    expect(moved.ref).not.toBe(child.ref);
    await ops(claude, ref, [{ op: "set", id: "g", title: "Still writable" }]);
    expect((await liveById(ref)).get("g")).toMatchObject({ task: child.ref, title: "Still writable" });
    expect((await svc.getTask(OWNER, moved.ref)).canvases).toEqual([]);
  });

  it("links a frame keyed by a task ref to that task [166]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Address check" });
    await ops(claude, ref, [{ op: "set", id: t.ref, kind: "frame" }, frame("T-99999")]);
    const live = await liveById(ref);
    expect(live.get(t.ref)).toMatchObject({ title: `${t.ref} Address check`, task: t.ref });
    expect(live.get("T-99999")).not.toHaveProperty("task");
    await expect(guestOps(ref, [{ op: "set", id: t.ref, task: null }])).rejects.toMatchObject({ status: 403, message: expect.stringContaining("This link cannot do that") });
  });

  it("keeps the task link when a guest brings a frame or a comparison back, as undo and Put back do", async () => {
    const { ref, claude, space } = await makeCanvas();
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Address check" });
    const asset = await insertAsset(space.id);
    const side = (alt: string) => ({ asset, alt });
    await ops(claude, ref, [frame("f", { task: t.ref }), { op: "set", id: "cmp", kind: "compare", task: t.ref, before: side("Before"), after: side("After") }, frame("plain")]);

    // A guest removes them and creates them again, without `task`, which a guest may not send (5.14).
    await guestOps(ref, [{ op: "remove", ids: ["f", "cmp", "plain"] }]);
    // A tombstone keeps the link beside its asset references, and nothing else.
    const gone = await storedRows(ref);
    expect(gone.get("f")).toMatchObject({ deletedAt: expect.any(Date), props: { task: t.ref } });
    expect(gone.get("cmp")?.props).toEqual({ before: { asset }, after: { asset }, task: t.ref });
    expect(gone.get("plain")?.props).toEqual({});
    await guestOps(ref, [frame("f"), { op: "set", id: "cmp", kind: "compare", before: side("Before"), after: side("After") }, frame("plain")], { allowedAssets: [asset] });
    const live = await liveById(ref);
    expect(live.get("f")).toMatchObject({ task: t.ref, createdBy: "claude:shop" });
    expect(live.get("cmp")).toMatchObject({ task: t.ref });
    expect(live.get("plain")).not.toHaveProperty("task");
    // The task page shows both again.
    expect((await svc.getTask(OWNER, t.ref)).canvases.map((c) => c.ref)).toEqual([ref, ref]);

    // A task that is gone is not linked again.
    await guestOps(ref, [{ op: "remove", id: "f" }]);
    await svc.archiveTask(OWNER, t.ref);
    await svc.deleteTask(OWNER, t.ref);
    await guestOps(ref, [frame("f")]);
    expect((await liveById(ref)).get("f")).not.toHaveProperty("task");
  });
});

describe("frames and references", () => {
  it("keeps frames flat and frame references valid [38, 39]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("a"), note("n", { frame: "a" })]);
    await expect(ops(claude, ref, [frame("b", { frame: "a" })])).rejects.toMatchObject({ status: 400, message: `op 1 (set "b"): a frame cannot be inside another frame` });
    await expect(ops(claude, ref, [note("m", { frame: "T-99" })])).rejects.toMatchObject({
      status: 400,
      message: `op 1 (set "m"): frame "T-99" does not exist on ${ref}. Create it first, in this batch or an earlier one.`,
      extra: { rule: "frame_missing" },
    });
    await expect(ops(claude, ref, [note("m", { frame: "n" })])).rejects.toMatchObject({ extra: { rule: "frame_missing" } });
    await expect(ops(claude, ref, [note("m", { frame: "A" })])).rejects.toMatchObject({ message: expect.stringContaining(`Did you mean "a"?`) });
    // In one batch, the frame first.
    expect((await ops(claude, ref, [frame("c"), note("m", { frame: "c" })])).created).toEqual(["c", "m"]);
  });

  it("needs alt on an image and a compare, and an asset of the Space [75, 76]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const other = await makeCanvas();
    const asset = await insertAsset(space.id);
    const foreign = await insertAsset(other.space.id);
    await expect(ops(claude, ref, [{ op: "set", id: "i", kind: "image", asset }])).rejects.toMatchObject({ status: 400, message: `op 1 (set "i"): alt is required` });
    await expect(ops(claude, ref, [{ op: "set", id: "c", kind: "compare", before: { asset }, after: { asset, alt: "After the change" } }])).rejects.toMatchObject({
      message: `op 1 (set "c"): before.alt is required`,
    });
    for (const id of [foreign, 999_999]) {
      await expect(ops(claude, ref, [{ op: "set", id: "i", kind: "image", asset: id, alt: "A logo sketch" }])).rejects.toMatchObject({
        status: 400,
        message: `op 1 (set "i"): asset ${id} not found`,
        extra: { rule: "asset_missing" },
      });
    }
    const res = await ops(claude, ref, [{ op: "set", id: "i", kind: "image", asset, alt: "logo" }]);
    expect(res.warnings).toMatchObject([{ code: "weak_alt", id: "i" }]);
  });

  it("limits a guest to assets this canvas already names", async () => {
    const { ref, claude, space } = await makeCanvas();
    const shown = await insertAsset(space.id);
    const hidden = await insertAsset(space.id);
    await ops(claude, ref, [{ op: "set", id: "i", kind: "image", asset: shown, alt: "Checkout page" }]);
    const image = (asset: number) => [{ op: "set", kind: "image", asset, alt: "Checkout page" }];
    await expect(guestOps(ref, image(hidden))).rejects.toMatchObject({ status: 400, message: `op 1 (set): asset ${hidden} not found` });
    expect((await guestOps(ref, image(shown))).created).toHaveLength(1);
    expect((await guestOps(ref, image(hidden), { allowedAssets: [hidden] })).created).toHaveLength(1);
  });
});

describe("strings that cannot be stored", () => {
  it("answers 400, never 500 [150]", async () => {
    const { ref, claude } = await makeCanvas();
    for (const text of ["a\u0000b", "half \ud83d"]) {
      await expect(ops(claude, ref, [note("n1", { text })])).rejects.toMatchObject({ status: 400, message: expect.stringContaining("holds a character that cannot be stored.") });
    }
  });

  it("answers 400 on every call that takes text, before the database sees it [150]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const asset = await insertAsset(space.id);
    await ops(claude, ref, [note("n1")]);
    const version = await svc.saveVersion(OWNER, ref, { label: "Before" });
    const share = await svc.createShare(OWNER, ref, { label: "Design review" });
    const seq = (await canvasRow(ref)).seq;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const bad of ["a\u0000b", "half \ud83d"]) {
      const calls: Record<string, () => Promise<unknown>> = {
        "createCanvas title": () => svc.createCanvas(claude, { title: bad }),
        "createCanvas description": () => svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop flows", description: bad }),
        updateCanvas: () => svc.updateCanvas(claude, ref, { description: bad }),
        "listCanvases q": () => svc.listCanvases(claude, { q: bad }),
        "listCanvases spaces": () => svc.listCanvases(OWNER, { spaces: [bad] }),
        "getElements ids": () => svc.getElements(claude, ref, { ids: [bad] }),
        "getElements frame": () => svc.getElements(claude, ref, { frame: bad }),
        getOutline: () => svc.getOutline(claude, ref, { frame: [bad] }),
        "ops summary": () => ops(claude, ref, [note("n2")], { summary: bad }),
        "ops remove": () => ops(claude, ref, [{ op: "remove", ids: [bad] }]),
        "replaceFrame title": () => svc.replaceFrame(claude, ref, "f1", { title: bad, elements: [] }),
        "replaceFrame summary": () => svc.replaceFrame(claude, ref, "f1", { title: "Checkout", summary: bad, elements: [{ id: "f1-why", kind: "note", text: "Why" }] }),
        "setCompare note": () => svc.setCompare(claude, ref, { frame: "f1", note: bad, before: { asset, alt: "Checkout page before" }, after: { asset, alt: "Checkout page after" } }),
        saveVersion: () => svc.saveVersion(claude, ref, { label: bad }),
        renameVersion: () => svc.renameVersion(OWNER, ref, version.id, { label: bad }),
        createShare: () => svc.createShare(OWNER, ref, { label: bad }),
        updateShare: () => svc.updateShare(OWNER, ref, share.id, { label: bad }),
      };
      for (const [name, call] of Object.entries(calls))
        await expect(call(), `${name} ${JSON.stringify(bad)}`).rejects.toMatchObject({ status: 400, code: "invalid", message: expect.stringContaining("holds a character that cannot be stored.") });
    }
    // No call got as far as a statement the database refused, and nothing was written.
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
    expect((await canvasRow(ref)).seq).toBe(seq);
  });
});

describe("text and height", () => {
  it("raises h for longer text and never lowers it [160, 66]", async () => {
    const { ref, claude } = await makeCanvas();
    const first = await ops(claude, ref, [note("n1", { text: "Short" }), shape("s", { label: "Card", h: 60, x: 600, y: 0 })]);
    expect(first.warnings).toEqual([]);
    expect((await liveById(ref)).get("n1")).toMatchObject({ w: 280, h: 44 });

    const res = await ops(claude, ref, [{ op: "set", id: "n1", text: "Short ".repeat(60) }]);
    expect(res.warnings).toEqual([]);
    expect((await liveById(ref)).get("n1")).toMatchObject({ w: 280, h: 224 });
    await ops(claude, ref, [{ op: "set", id: "n1", text: "Short" }]);
    expect((await liveById(ref)).get("n1")).toMatchObject({ h: 224 });

    // The caller chose h, so the server leaves it and says so.
    const clipped = await ops(claude, ref, [{ op: "set", id: "s", label: "A long label that needs three lines in this box", h: 60 }]);
    expect(clipped.warnings).toMatchObject([{ code: "text_may_clip", id: "s" }]);
    expect((await liveById(ref)).get("s")).toMatchObject({ h: 60 });
    // The owner's editor shows the page, so it gets no such warning.
    expect((await ops(OWNER, ref, [{ op: "set", id: "s", label: "Another long label that needs three lines here", h: 60 }])).warnings).toEqual([]);
  });

  it("warns a chat that changes what a person edited last [158]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [shape("s"), shape("t")]);
    await ops(OWNER, ref, [{ op: "set", id: "s", label: "Owner's words" }]);
    const res = await ops(claude, ref, [{ op: "set", id: "s", label: "Chat's words" }, { op: "set", id: "t", label: "Mine" }]);
    expect(res.updated).toEqual(["s", "t"]);
    expect(res.warnings).toMatchObject([{ code: "overwrote_person_edit", message: expect.stringContaining(": s.") }]);
  });
});

describe("the response", () => {
  it("caps warnings at 20 and the outline at 150 lines [159]", async () => {
    const { ref, claude } = await makeCanvas();
    const res = await ops(claude, ref, [{ op: "remove", ids: Array.from({ length: 30 }, (_, i) => `gone${i}`) }]);
    expect(res.warnings).toHaveLength(20);
    expect(res.warnings[19]).toEqual({ code: "more", message: `11 more warnings. Read GET /canvases/${ref}/outline?frame=<key>.` });

    const nodes = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, label: `Step ${i}` }));
    const edges = Array.from({ length: 99 }, (_, i) => [`n${i}`, `n${i + 1}`]);
    const graph = await ops(claude, ref, [{ op: "graph", frame: "big", title: "Big", direction: "TB", nodes, edges }]);
    expect(graph.created).toHaveLength(200);
    expect(graph.elements).toBeUndefined();
    const lines = graph.outline!.split("\n");
    expect(lines).toHaveLength(151);
    expect(lines[150]).toBe("... 52 more lines. Read the outline with frame=<key>.");
  });
});

describe("default sizes", () => {
  it("gives each kind its default box [178]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const tall = await insertAsset(space.id, { width: 1440, height: 6000 });
    const small = await insertAsset(space.id, { width: 16, height: 16 });
    const unknown = await insertAsset(space.id, { width: null, height: null });
    const wide = await insertAsset(space.id, { width: 1440, height: 900 });
    const image = (id: string, asset: number, extra = {}) => ({ op: "set", id, kind: "image", asset, alt: "A full page capture", ...extra });
    await ops(claude, ref, [
      frame("f"),
      note("n"),
      shape("rect"),
      shape("pill", { shape: "pill" }),
      shape("ellipse", { shape: "ellipse" }),
      shape("cylinder", { shape: "cylinder" }),
      { op: "set", id: "chart", kind: "chart", chart: "bar", labels: ["Home"], series: [{ name: "Before", values: [1] }] },
      image("tall", tall),
      image("tall-contain", tall, { fit: "contain" }),
      image("small", small),
      image("unknown", unknown),
      image("wide", wide),
      image("narrow", wide, { w: 320 }),
      { op: "set", id: "cmp", kind: "compare", before: { asset: wide, alt: "Checkout before" }, after: { asset: wide, alt: "Checkout after" }, note: "Button moved under the total." },
      { op: "set", id: "cmp-unknown", kind: "compare", before: { asset: unknown, alt: "Checkout before" }, after: { asset: wide, alt: "Checkout after" } },
      shape("a"),
      shape("b"),
      arrow("a-b", "a", "b"),
    ]);
    const live = await liveById(ref);
    const size = (id: string) => [live.get(id)!.w, live.get(id)!.h];
    expect(size("f")).toEqual([960, 540]);
    expect(size("n")).toEqual([280, 44]);
    expect(size("rect")).toEqual([160, 72]);
    expect(size("pill")).toEqual([160, 56]);
    expect(size("ellipse")).toEqual([160, 88]);
    expect(size("cylinder")).toEqual([140, 96]);
    expect(size("chart")).toEqual([480, 320]);
    expect(size("tall")).toEqual([640, 1600]);
    expect(live.get("tall")).toMatchObject({ fit: "cover" });
    expect(live.get("tall-contain")).toMatchObject({ fit: "contain" });
    expect(size("small")).toEqual([32, 32]);
    expect(size("unknown")).toEqual([320, 240]);
    expect(size("wide")).toEqual([640, 400]);
    expect(size("narrow")).toEqual([320, 200]);
    expect(size("cmp")).toEqual([1168, 494]);
    expect(size("cmp-unknown")).toEqual([1008, 400]);
    expect(live.get("a-b")).toMatchObject({ x: 0, y: 0, w: 0, h: 0, z: 0, frame: null });
  });
});
