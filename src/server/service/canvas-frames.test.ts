import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as svc from ".";
import { overlapOf } from "./canvas-layout";
import { canvasRow, guestOps, insertAsset, liveById, makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });
const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const shape = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "shape", label: id, ...extra });
const arrow = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "connector", from, to, ...extra });

describe("replaceFrame", () => {
  const body = {
    title: "T-19 Address check",
    elements: [
      { id: "t19-why", kind: "note", text: "Cards with a wrong postcode used to pass." },
      { id: "t19-how", kind: "note", text: "The form now checks the postcode." },
    ],
  };

  it("creates the frame, replaces what it holds, and changes nothing when sent again [45, 87]", async () => {
    const { ref, claude } = await makeCanvas();
    const first = await svc.replaceFrame(claude, ref, "address-check", body);
    expect(first).toMatchObject({ seq: 1, created: ["address-check", "t19-why", "t19-how"], removed: [], frames: ["address-check"], version: null, warnings: [] });
    expect(first.outline).toContain('frame address-check "T-19 Address check" column');
    let live = await liveById(ref);
    expect(live.get("t19-why")).toMatchObject({ frame: "address-check", x: 24, y: 56 });
    // The first note needs two lines, so it is 64 px tall.
    expect(live.get("t19-how")).toMatchObject({ frame: "address-check", x: 24, y: 136 });

    const again = await svc.replaceFrame(claude, ref, "address-check", body);
    expect(again).toMatchObject({ seq: 1, created: [], updated: [], removed: [], version: null });
    expect(await svc.listVersions(OWNER, ref)).toEqual([]);

    // A second version of the frame: one element changed, one gone, one new, and a version first.
    const next = await svc.replaceFrame(claude, ref, "address-check", {
      layout: "row",
      elements: [
        { id: "t19-why", text: "Cards with a wrong postcode used to pass. Fixed in T-19." },
        { id: "t19-form", kind: "shape", label: "Postcode field" },
      ],
      summary: "  Redid the address check frame  ",
    });
    expect(next).toMatchObject({ seq: 2, created: ["t19-form"], removed: ["t19-how"], version: { reason: "frame_replace" } });
    expect(next.updated.sort()).toEqual(["address-check", "t19-why"]);
    live = await liveById(ref);
    expect(live.get("address-check")).toMatchObject({ layout: "row", title: "T-19 Address check" });
    expect(live.has("t19-how")).toBe(false);
    // The new element is placed in the room the removed one left.
    expect(live.get("t19-form")).toMatchObject({ frame: "address-check", x: 320, y: 56 });
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0].summary).toBe("Redid the address check frame");

    // Two replaces in a row that both change something each take a version.
    const third = await svc.replaceFrame(claude, ref, "address-check", { elements: [{ id: "t19-why", text: "Short." }] });
    expect(third.version).toMatchObject({ reason: "frame_replace" });
    expect(third.version?.id).not.toBe(next.version?.id);
    for (let i = 0; i < 10; i++) await svc.replaceFrame(claude, ref, "address-check", { elements: [{ id: "t19-why", text: "Short." }] });
    expect(await svc.listVersions(OWNER, ref)).toHaveLength(2);
  });

  it("needs a title for a new frame, unless the key is a task [44]", async () => {
    const { ref, claude, space } = await makeCanvas();
    await expect(svc.replaceFrame(claude, ref, "checkout-flow", { elements: [] })).rejects.toMatchObject({
      status: 400,
      message: `title is required to create frame "checkout-flow"`,
    });
    await expect(svc.replaceFrame(claude, ref, "T-99999", { elements: [] })).rejects.toMatchObject({ status: 400 });
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Address check" });
    await svc.replaceFrame(claude, ref, t.ref, { elements: [] });
    expect((await liveById(ref)).get(t.ref)).toMatchObject({ title: `${t.ref} Address check`, task: t.ref });
    await expect(svc.replaceFrame(claude, ref, "none", { title: "x", elements: [] })).rejects.toMatchObject({ status: 400 });
  });

  it("needs an id and a kind on every new element, and names the element [161]", async () => {
    const { ref, claude } = await makeCanvas();
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", kind: "note" }, { kind: "note", text: "No id" }] })).rejects.toMatchObject({
      status: 400,
      message: "element 2 needs an id, so the replace can be repeated",
    });
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", kind: "note" }, { id: "a", kind: "note" }] })).rejects.toMatchObject({
      status: 400,
      message: `element 2 repeats the id "a".`,
    });
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", kind: "note" }, { id: "b", text: "No kind" }] })).rejects.toMatchObject({
      status: 404,
      message: `element 2 "b": element not found on ${ref}. To create it, send its kind.`,
      extra: { op: 2, id: "b" },
    });
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", kind: "note", colour: "red" }] })).rejects.toMatchObject({
      message: expect.stringMatching(/^element 1 "a": unknown field "colour" for kind note\./),
    });
    // What can be judged without the canvas names the element the same way.
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", kind: "note" }, { id: "not an id", kind: "note" }] })).rejects.toMatchObject({
      status: 400,
      message: `element 2 "not an id": id must be 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit.`,
      extra: { op: 2 },
    });
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [{ id: "a", type: "note" }] })).rejects.toMatchObject({
      status: 400,
      message: `element 1 "a": unknown field "type". Did you mean "kind"?`,
    });
    expect((await storedRows(ref)).size).toBe(0);
  });

  it("refuses an id that lives in another frame [43]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("T-9"), note("n4", { frame: "T-9" }), note("loose")]);
    await expect(svc.replaceFrame(claude, ref, "T-12", { title: "Checkout", elements: [{ id: "n4", text: "Mine now" }] })).rejects.toMatchObject({
      status: 409,
      message: `"n4" is in frame "T-9". Remove it there first, or use another id.`,
      extra: { rule: "id_other_frame" },
    });
    await expect(svc.replaceFrame(claude, ref, "T-12", { title: "Checkout", elements: [{ id: "loose", text: "x" }] })).rejects.toMatchObject({ status: 409 });
    await expect(svc.replaceFrame(claude, ref, "n4", { title: "x", elements: [] })).rejects.toMatchObject({ status: 409 });
    expect((await liveById(ref)).has("T-12")).toBe(false);
  });

  it("lays a flow frame out as a graph, and keeps positions that were sent [162]", async () => {
    const { ref, claude } = await makeCanvas();
    const body = {
      title: "Checkout",
      layout: "flow" as const,
      elements: [
        { id: "co-cart-co-valid", kind: "connector", from: "co-cart", to: "co-valid" },
        { id: "co-cart", kind: "shape", label: "Cart" },
        { id: "co-valid", kind: "shape", label: "Card valid?", shape: "diamond" },
        { id: "co-charge", kind: "shape", label: "Charge" },
        { id: "co-valid-co-charge", kind: "connector", from: "co-valid", to: "co-charge", label: "yes" },
        { id: "pinned", kind: "shape", label: "Placed by hand", x: 800, y: 400 },
        { id: "co-note", kind: "note", text: "Address check added in T-19." },
      ],
    };
    const res = await svc.replaceFrame(claude, ref, "checkout-flow", body);
    expect(res.warnings).toEqual([]);
    const live = await liveById(ref);
    const graph = ["co-cart", "co-valid", "co-charge"].map((id) => live.get(id)!);
    expect(graph.map((s) => s.x)).toEqual([24, 208, 408]);
    expect(graph.map((s) => [s.w, s.h])).toEqual([[120, 56], [136, 96], [120, 56]]);
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) expect(overlapOf(graph[i], graph[j])).toBeNull();
    expect(live.get("pinned")).toMatchObject({ x: 800, y: 400, w: 160, h: 72 });
    // The note sits below the graph.
    expect(live.get("co-note")).toMatchObject({ x: 24, y: Math.max(...graph.map((s) => s.y + s.h)) + 16 });
    expect(live.get("co-cart-co-valid")).toMatchObject({ frame: "checkout-flow" });
    expect((await svc.replaceFrame(claude, ref, "checkout-flow", body)).seq).toBe(1);
  });

  it("lays out at most 100 shapes and 200 connectors, counting each connector once [156]", async () => {
    const { ref, claude } = await makeCanvas();
    const shapes = Array.from({ length: 101 }, (_, i) => ({ id: `s${i}`, kind: "shape", label: `Step ${i}` }));
    await expect(svc.replaceFrame(claude, ref, "flow", { title: "Checkout", layout: "flow", elements: shapes })).rejects.toMatchObject({
      status: 400,
      code: "invalid",
      message: `frame "flow" has 101 shapes; layout handles at most 100.`,
      extra: { rule: "layout_limit" },
    });
    const arrows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, kind: "connector", from: `s${i % 50}`, to: `s${(i % 50) + 1}` }));
    await expect(svc.replaceFrame(claude, ref, "flow", { title: "Checkout", layout: "flow", elements: [...shapes.slice(0, 60), ...arrows(201)] })).rejects.toMatchObject({
      status: 400,
      message: `frame "flow" has 201 connectors; layout handles at most 200.`,
      extra: { rule: "layout_limit" },
    });
    expect((await liveById(ref)).size).toBe(0);

    // At the limit it works, and the repeat, which finds every connector stored and listed, changes nothing.
    const full = { title: "Checkout", layout: "flow" as const, elements: [...shapes.slice(0, 100), ...arrows(200)] };
    const first = await svc.replaceFrame(claude, ref, "flow", full, { outline: false });
    expect(first.created).toHaveLength(301);
    expect(await svc.replaceFrame(claude, ref, "flow", full, { outline: false })).toMatchObject({ seq: first.seq, created: [], updated: [], removed: [] });

    // Shapes that come with their place are not laid out, so they do not count.
    const placed = shapes.map((s, i) => ({ ...s, x: 24 + (i % 10) * 200, y: 56 + Math.floor(i / 10) * 104 }));
    expect((await svc.replaceFrame(claude, ref, "placed", { title: "Placed", layout: "flow", elements: placed.map((p) => ({ ...p, id: `p-${p.id}` })) }, { outline: false })).created).toHaveLength(102);
  });

  it("refuses a connector that would belong to another frame, and takes if_seq", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("other"), shape("far", { frame: "other" })]);
    await expect(
      svc.replaceFrame(claude, ref, "mine", { title: "Mine", elements: [{ id: "here", kind: "shape" }, { id: "far-here", kind: "connector", from: "far", to: "here" }] }),
    ).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^element 2 "far-here": its "from" end "far" is not in frame "mine"/) });
    await svc.replaceFrame(claude, ref, "mine", { title: "Mine", elements: [{ id: "here", kind: "shape" }, { id: "here-far", kind: "connector", from: "here", to: "far" }] });
    await ops(OWNER, ref, [{ op: "set", id: "here", label: "Owner's" }]);
    await expect(svc.replaceFrame(claude, ref, "mine", { elements: [], ifSeq: 2, force: true })).rejects.toMatchObject({ status: 409, extra: { rule: "stale" } });
    expect((await svc.replaceFrame(claude, ref, "mine", { elements: [], ifSeq: 3 })).removed.sort()).toEqual(["here", "here-far"]);
  });
});

describe("elements made by a person", () => {
  async function setUp() {
    const made = await makeCanvas();
    const { ref, claude } = made;
    await ops(claude, ref, [frame("T-12", { layout: "flow" }), shape("a", { frame: "T-12" }), shape("b", { frame: "T-12" }), arrow("a-b", "a", "b")]);
    await ops(OWNER, ref, [note("n1", { frame: "T-12", text: "Owner's note" })]);
    await guestOps(ref, [{ op: "set", kind: "shape", id: "shape-aaaaaaaaaa", frame: "T-12", label: "Guest's box" }]);
    return made;
  }
  const list = { elements: [{ id: "a", kind: "shape", label: "a" }] };

  it("stay through a chat's replace, with a warning [40]", async () => {
    const { ref, claude } = await setUp();
    const res = await svc.replaceFrame(claude, ref, "T-12", list);
    expect(res.removed.sort()).toEqual(["a-b", "b"]);
    expect(res.warnings).toMatchObject([{ code: "kept_person_elements", message: expect.stringContaining("n1, shape-aaaaaaaaaa") }]);
    expect(res.version).toMatchObject({ reason: "frame_replace" });
    const live = await liveById(ref);
    expect(live.has("n1") && live.has("shape-aaaaaaaaaa")).toBe(true);
  });

  it("go with force, after a version was taken [41]", async () => {
    const { ref, claude } = await setUp();
    const res = await svc.replaceFrame(claude, ref, "T-12", { ...list, force: true });
    expect(res.removed.sort()).toEqual(["a-b", "b", "n1", "shape-aaaaaaaaaa"]);
    expect(res.warnings).toEqual([]);
    const version = await svc.getCanvasVersion(OWNER, ref, res.version!.id);
    expect(version.reason).toBe("frame_replace");
    expect(version.elements.map((e) => e.id)).toContain("n1");
  });

  it("go when the owner replaces the frame", async () => {
    const { ref } = await setUp();
    const res = await svc.replaceFrame(OWNER, ref, "T-12", list);
    expect(res.removed.sort()).toEqual(["a-b", "b", "n1", "shape-aaaaaaaaaa"]);
    expect(res.warnings).toEqual([]);
  });

  it("stop a chat from removing their frame without force, by op or by route [42]", async () => {
    const { ref, claude } = await setUp();
    const refused = {
      status: 409,
      code: "conflict",
      extra: { rule: "person_elements" },
      message: expect.stringContaining(`Frame "T-12" holds 2 elements added by a person (n1, shape-aaaaaaaaaa). Pass force to remove them too, or remove your own elements by id.`),
    };
    await expect(ops(claude, ref, [{ op: "remove", id: "T-12" }])).rejects.toMatchObject(refused);
    await expect(svc.removeFrame(claude, ref, "T-12")).rejects.toMatchObject(refused);
    // Naming an id is explicit enough.
    expect((await ops(claude, ref, [{ op: "remove", id: "n1" }])).removed).toEqual(["n1"]);
    const forced = await svc.removeFrame(claude, ref, "T-12", { force: true });
    expect(forced.removed.sort()).toEqual(["T-12", "a", "a-b", "b", "shape-aaaaaaaaaa"]);
    // Sent again, the removal finds nothing to do.
    expect(await svc.removeFrame(claude, ref, "T-12", { force: true })).toMatchObject({ seq: forced.seq, removed: [], warnings: [{ code: "already_removed", id: "T-12" }] });
  });

  it("do not stop a guest or the owner from removing the frame [42]", async () => {
    const one = await setUp();
    expect((await guestOps(one.ref, [{ op: "remove", id: "T-12" }])).removed).toHaveLength(6);
    const two = await setUp();
    expect((await svc.removeFrame(OWNER, two.ref, "T-12")).removed).toHaveLength(6);
  });

  it("stay through a chat's graph [40]", async () => {
    const { ref, claude } = await setUp();
    await ops(OWNER, ref, [shape("owner-box", { frame: "T-12", x: 24, y: 400 })]);
    const res = await ops(claude, ref, [{ op: "graph", frame: "T-12", nodes: [{ id: "a", label: "a" }], edges: [] }]);
    expect(res.removed.sort()).toEqual(["a-b", "b"]);
    expect(res.warnings.find((w) => w.code === "kept_person_elements")?.message).toContain("owner-box, shape-aaaaaaaaaa");
    const live = await liveById(ref);
    expect(live.has("owner-box") && live.has("n1")).toBe(true);
  });

  it("removeFrame names a frame that is not there, and refuses an element that is not a frame", async () => {
    const { ref, claude } = await setUp();
    await expect(svc.removeFrame(claude, ref, "t-12")).rejects.toMatchObject({ status: 404, message: `frame "t-12" not found on ${ref}. Did you mean "T-12"?` });
    await expect(svc.removeFrame(claude, ref, "a")).rejects.toMatchObject({ status: 400 });
  });
});

describe("connectors", () => {
  it("need two live ends that are not connectors, checked after all ops [52 to 55]", async () => {
    const { ref, claude } = await makeCanvas();
    // The arrow first, its shapes after it.
    await ops(claude, ref, [arrow("a-b", "a", "b"), shape("a"), shape("b")]);
    await expect(ops(claude, ref, [shape("c"), shape("d"), shape("e"), arrow("c9", "a", "refund")])).rejects.toMatchObject({
      status: 400,
      message: `op 4 (set "c9"): "to" names "refund", which does not exist on ${ref}.`,
      extra: { rule: "connector_end", op: 4, id: "c9" },
    });
    await expect(ops(claude, ref, [arrow("self", "a", "a")])).rejects.toMatchObject({ status: 400, message: `op 1 (set "self"): a connector cannot join an element to itself` });
    await expect(ops(claude, ref, [arrow("meta", "a", "a-b")])).rejects.toMatchObject({ status: 400, message: expect.stringContaining(`"to" names "a-b", which is a connector.`) });
    // An end removed later in the same batch.
    await expect(ops(claude, ref, [arrow("late", "b", "a"), { op: "set", id: "late", to: "gone" }])).rejects.toMatchObject({ status: 400, extra: { rule: "connector_end" } });
    await expect(ops(claude, ref, [{ op: "set", id: "a-b", to: "A" }])).rejects.toMatchObject({ message: expect.stringContaining(`Did you mean "a"?`) });
    const res = await ops(claude, ref, [arrow("twin", "a", "b")]);
    expect(res.warnings).toMatchObject([{ code: "duplicate_connector", id: "twin", message: "twin joins a to b, and so does a-b" }]);
  });

  it("derive their frame from their from end, whatever is sent [58, 168]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("F1"), frame("F2"), frame("F3"), shape("A", { frame: "F1" }), shape("B", { frame: "F2" }), shape("loose")]);
    await ops(claude, ref, [arrow("A-B", "A", "B", { frame: "F2", x: 5, y: 5 }), arrow("B-A", "B", "A"), arrow("F1-B", "F1", "B"), arrow("loose-A", "loose", "A", { frame: "F1" })]);
    let live = await liveById(ref);
    expect(["A-B", "B-A", "F1-B", "loose-A"].map((id) => live.get(id)!.frame)).toEqual(["F1", "F2", "F1", null]);
    expect(live.get("A-B")).toMatchObject({ x: 0, y: 0 });

    // A moves to F3: the connector that starts on it follows, the one that ends on it stays.
    const res = await ops(claude, ref, [{ op: "set", id: "A", frame: "F3" }]);
    expect(res.updated.sort()).toEqual(["A", "A-B", "F1", "F3"]);
    live = await liveById(ref);
    expect(["A-B", "B-A", "loose-A"].map((id) => live.get(id)!.frame)).toEqual(["F3", "F2", null]);
    // Its `from` changes: the frame follows that too.
    await ops(claude, ref, [{ op: "set", id: "loose-A", from: "B" }]);
    expect((await liveById(ref)).get("loose-A")).toMatchObject({ from: "B", frame: "F2" });

    // F1 goes. A-B has been in F3 since the move, so it stays.
    const gone = await ops(claude, ref, [{ op: "remove", id: "F1" }]);
    expect(gone.removed.sort()).toEqual(["F1", "F1-B"]);
    expect((await liveById(ref)).has("A-B")).toBe(true);
  });

  it("go with an end, with a warning when a person made them [56, 57]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [shape("a"), shape("b"), shape("c"), arrow("a-b", "a", "b"), arrow("c-a", "c", "a")]);
    await ops(OWNER, ref, [arrow("owner-arrow", "b", "a")]);
    const res = await ops(claude, ref, [{ op: "remove", id: "a" }]);
    expect(res.removed.sort()).toEqual(["a", "a-b", "c-a", "owner-arrow"]);
    expect(res.warnings).toMatchObject([{ code: "person_connector_removed", id: "owner-arrow" }]);
    const rows = await storedRows(ref);
    expect(rows.get("owner-arrow")).toMatchObject({ props: {}, createdBy: "owner", updatedBy: "claude:shop" });
  });
});

describe("setCompare", () => {
  async function setUp() {
    const made = await makeCanvas();
    const task = await svc.createTask(OWNER, { spaceId: made.space.id, title: "Checkout page" });
    const before = await insertAsset(made.space.id, { width: 1440, height: 900 });
    const after = await insertAsset(made.space.id, { width: 1440, height: 1400 });
    const input = {
      task: task.ref.toLowerCase(),
      title: "Pay button",
      before: { asset: before, alt: "Checkout page, Pay button below the fold" },
      after: { asset: after, alt: "Checkout page, Pay button under the order total" },
      note: "Button moved under the total.",
    };
    return { ...made, task: task.ref, before, after, input };
  }

  it("refuses a frame key or an id that already names something else", async () => {
    const { ref, claude, input } = await setUp();
    await ops(claude, ref, [frame("ideas"), note("why", { frame: "ideas" }), note("loose"), frame("other")]);
    await svc.setCompare(claude, ref, { ...input, task: undefined, frame: "other", id: "cmp-other" });
    const seq = (await canvasRow(ref)).seq;
    const refused = (message: string, rule: string) => ({ status: 409, code: "conflict", message, extra: { rule } });
    await expect(svc.setCompare(claude, ref, { ...input, task: undefined, frame: "why" })).rejects.toMatchObject(
      refused(`"why" is a note, not a frame. Send another frame key.`, "id_other_frame"),
    );
    await expect(svc.setCompare(claude, ref, { ...input, task: undefined, frame: "ideas", id: "why" })).rejects.toMatchObject(
      refused(`"why" is a note, not a comparison. Send another id.`, "kind_change"),
    );
    await expect(svc.setCompare(claude, ref, { ...input, task: undefined, frame: "ideas", id: "cmp-other" })).rejects.toMatchObject(
      refused(`"cmp-other" is in frame "other". Send another id.`, "id_other_frame"),
    );
    await ops(OWNER, ref, [{ op: "set", id: "cmp-other", frame: null, x: 0, y: 4000 }]);
    await expect(svc.setCompare(claude, ref, { ...input, task: undefined, frame: "ideas", id: "cmp-other" })).rejects.toMatchObject(
      refused(`"cmp-other" is outside every frame. Send another id.`, "id_other_frame"),
    );
    expect((await canvasRow(ref)).seq).toBe(seq + 1);
    expect([...(await liveById(ref)).values()].filter((e) => e.kind === "compare").map((e) => e.id)).toEqual(["cmp-other"]);
  });

  it("makes the frame and the comparison in one call, and a retry changes nothing [78, 174]", async () => {
    const { ref, claude, task, before, after, input } = await setUp();
    const res = await svc.setCompare(claude, ref, input);
    const id = `cmp-${task}`;
    expect(res).toMatchObject({ seq: 1, created: [task, id], frame: task, id, assets: { before, after }, version: null, warnings: [] });
    const live = await liveById(ref);
    // The task ref is stored in upper case, whatever the caller typed.
    expect(live.get(task)).toMatchObject({ kind: "frame", title: `${task} Checkout page`, layout: "column", task, x: 0, y: 0 });
    expect(live.get(id)).toMatchObject({ kind: "compare", frame: task, task, title: "Pay button", note: "Button moved under the total.", x: 24, y: 56, w: 1168 });
    expect(live.get(id)).toMatchObject({ before: { asset: before }, after: { asset: after } });
    // The frame grew to hold it.
    expect(live.get(task)!.w).toBe(1168 + 48);
    expect(res.outline).toContain(`${id} compare side #${before} -> #${after} "Pay button" note: Button moved under the total.`);
    expect((await svc.getTask(OWNER, task)).canvases).toEqual([{ ref, title: expect.any(String), frame: task }]);

    const retry = await svc.setCompare(claude, ref, input);
    expect(retry).toMatchObject({ seq: 1, created: [], updated: [], frame: task, id });
    // The same pictures with other words update it in place.
    await ops(OWNER, ref, [{ op: "set", id, frame: task, x: 40, y: 80 }]);
    const edited = await svc.setCompare(claude, ref, { ...input, note: "Button moved under the order total." });
    expect(edited.updated).toEqual([id]);
    expect((await liveById(ref)).get(id)).toMatchObject({ note: "Button moved under the order total.", x: 40, y: 80, w: 1168 });
  });

  it("refuses other pictures without an id, and replaces them with one [172, 173]", async () => {
    const { ref, claude, task, space, before, after, input } = await setUp();
    await svc.setCompare(claude, ref, input);
    const id = `cmp-${task}`;
    const newer = await insertAsset(space.id);
    const second = { ...input, title: "Pay button colour", before: { asset: after, alt: "Checkout page, grey Pay button" }, after: { asset: newer, alt: "Checkout page, green Pay button" } };
    await expect(svc.setCompare(claude, ref, second)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      extra: { rule: "compare_exists" },
      message: `Frame "${task}" already holds the comparison ${id} (assets ${before} -> ${after}). To add a second comparison send a new id, for example "id":"${id}-2". To replace the pictures of the first, send "id":"${id}".`,
    });
    expect((await liveById(ref)).get(id)).toMatchObject({ title: "Pay button" });

    // A second comparison under the same task keeps the first.
    const added = await svc.setCompare(claude, ref, { ...second, id: `${id}-2` });
    expect(added).toMatchObject({ created: [`${id}-2`], id: `${id}-2`, version: null });
    expect((await liveById(ref)).get(`${id}-2`)!.y).toBeGreaterThan((await liveById(ref)).get(id)!.y);

    // The explicit id of the first replaces its pictures, with a version and a warning.
    const replaced = await svc.setCompare(claude, ref, { ...second, id });
    expect(replaced.version).toMatchObject({ reason: "compare_replace" });
    expect(replaced.warnings).toMatchObject([{ code: "replaced_images", id, message: expect.stringContaining(`${before} -> ${after}`) }]);
    expect((await liveById(ref)).get(id)).toMatchObject({ before: { asset: after }, after: { asset: newer } });
    // With the same pictures an explicit id is an update like any other.
    expect((await svc.setCompare(claude, ref, { ...second, id })).version).toBeNull();
  });

  it("needs a task or a frame, a task of this Space, and assets of this Space [79]", async () => {
    const { ref, claude, input, before, after } = await setUp();
    const other = await makeCanvas();
    const theirs = await svc.createTask(OWNER, { spaceId: other.space.id, title: "Elsewhere" });
    const { task: _task, ...noTask } = input;
    void _task;
    await expect(svc.setCompare(claude, ref, noTask)).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/send task or frame, so the comparison has a frame to live in/i) });
    for (const task of [theirs.ref, "T-99999"]) {
      await expect(svc.setCompare(claude, ref, { ...input, task })).rejects.toMatchObject({ status: 400, message: `Task ${task} not found in this Space`, extra: { rule: "task_missing" } });
    }
    await expect(svc.setCompare(claude, ref, { ...input, before: { asset: 999_999, alt: "Checkout page before" } })).rejects.toMatchObject({ status: 400, message: "asset 999999 not found" });
    await expect(svc.setCompare(claude, ref, { ...input, before: { alt: "No picture at all" } } as never)).rejects.toMatchObject({ status: 400 });
    expect((await storedRows(ref)).size).toBe(0);

    // A frame without a task: the title of the comparison names it.
    const res = await svc.setCompare(claude, ref, { frame: "ideas", title: "Logo", before: { asset: before, alt: "Logo sketch, option A" }, after: { asset: after, alt: "Logo sketch, option B" } });
    expect(res).toMatchObject({ frame: "ideas", id: "cmp-ideas" });
    const live = await liveById(ref);
    expect(live.get("ideas")).toMatchObject({ title: "Logo" });
    expect(live.get("ideas")).not.toHaveProperty("task");
    expect(live.get("cmp-ideas")).not.toHaveProperty("task");
    // A long frame key gives a hashed default id.
    const long = "f".repeat(62);
    const hashed = await svc.setCompare(claude, ref, { frame: long, before: { asset: before, alt: "Logo sketch, option A" }, after: { asset: after, alt: "Logo sketch, option B" } });
    expect(hashed.id).toBe(`cmp-${createHash("sha256").update(long).digest("hex").slice(0, 10)}`);
    expect((await liveById(ref)).get(long)).toMatchObject({ title: long });
  });

  it("opens as a slider only for captures of one width or one ratio [77, 179]", async () => {
    const { ref, claude, space, before, after } = await setUp();
    const narrow = await insertAsset(space.id, { width: 1280, height: 2000 });
    const scaled = await insertAsset(space.id, { width: 720, height: 450 });
    const side = (asset: number) => ({ asset, alt: "Checkout page capture" });
    // Equal widths, different heights: the slider is available.
    expect((await svc.setCompare(claude, ref, { frame: "a", mode: "slider", before: side(before), after: side(after) })).warnings).toEqual([]);
    // The same ratio at another size.
    expect((await svc.setCompare(claude, ref, { frame: "b", mode: "slider", before: side(before), after: side(scaled) })).warnings).toEqual([]);
    const res = await svc.setCompare(claude, ref, { frame: "c", mode: "slider", before: side(before), after: side(narrow) });
    expect(res.warnings).toEqual([
      { code: "size_mismatch", id: "cmp-c", message: "The slider needs two captures of the same width. Before is 1440 px wide, after is 1280 px." },
    ]);
    expect((await liveById(ref)).get("cmp-c")).toMatchObject({ mode: "slider" });
    expect((await svc.setCompare(claude, ref, { frame: "d", before: side(before), after: side(narrow) })).warnings).toEqual([]);
  });

  it("checks if_seq against the frame and the comparison", async () => {
    const { ref, claude, task, input } = await setUp();
    await svc.setCompare(claude, ref, input);
    await ops(OWNER, ref, [{ op: "set", id: `cmp-${task}`, mode: "slider" }]);
    await expect(svc.setCompare(claude, ref, { ...input, note: "Changed", ifSeq: 1 })).rejects.toMatchObject({ status: 409, extra: { rule: "stale", seq: 2 } });
    expect((await svc.setCompare(claude, ref, { ...input, note: "Changed", ifSeq: 2 })).seq).toBe(3);
  });

  it("takes a screenshot of a task as `attachment` [73]", async () => {
    const { ref, claude, task, after, input } = await setUp();
    // The start of a PNG file: enough for the type and the pixel size.
    const shot = Buffer.alloc(40);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(shot);
    shot.writeUInt32BE(1440, 16);
    shot.writeUInt32BE(900, 20);
    const att = await svc.addAttachment(claude, task, { data: shot, filename: "before.png" });
    const side = { attachment: `${task}/${att.id}`, alt: "Checkout page, Pay button below the fold" };

    const res = await svc.setCompare(claude, ref, { ...input, before: side });
    const copy = res.assets.before;
    expect(res).toMatchObject({ created: [task, `cmp-${task}`], assets: { after }, warnings: [] });
    const file = await svc.getCanvasAssetFile(claude, ref, copy);
    expect(file).toMatchObject({ contentType: "image/png", filename: "before.png", size: shot.length });
    expect((await liveById(ref)).get(`cmp-${task}`)).toMatchObject({ before: { asset: copy, alt: side.alt }, after: { asset: after } });

    // A retry copies nothing: the bytes are already an asset of the Space.
    const retry = await svc.setCompare(claude, ref, { ...input, before: side });
    expect(retry).toMatchObject({ seq: res.seq, created: [], updated: [], assets: { before: copy, after } });

    await expect(svc.setCompare(claude, ref, { ...input, before: { ...side, attachment: `${task}/999999` } })).rejects.toMatchObject({
      code: "not_found",
      message: `Attachment 999999 not found on ${task}`,
    });
    await expect(svc.setCompare(claude, ref, { ...input, before: { ...side, asset: copy } })).rejects.toMatchObject({ code: "invalid" });
  });
});
