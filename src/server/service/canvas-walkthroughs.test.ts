/** The three main uses of docs/canvas/SPEC.md section 1, as service calls. */
import { describe, expect, it } from "vitest";
import * as svc from ".";
import type { Access } from "@/lib/types";
import { insertAsset, liveById } from "./canvas-test-helpers";
import { makeSpace, OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

let shops = 0;
async function shop() {
  const { space, chat } = await makeSpace(`Shop ${++shops}`);
  const claude: Access = { actor: "claude:shop", spaces: chat.spaces };
  const task = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
  return { space, claude, task: task.ref };
}

describe("1.1 before and after record of a UI change", () => {
  it("runs from the chat's first list to the owner's sticky note", async () => {
    const { space, claude, task } = await shop();
    // 1. The list is empty, so the chat creates the canvas. A retry gets the same one.
    expect(await svc.listCanvases(claude)).toEqual([]);
    const made = await svc.createCanvas(claude, { title: "Shop UI changes", description: "Before and after of every UI change" });
    expect((await svc.createCanvas(claude, { title: "Shop UI changes" })).ref).toBe(made.ref);
    const [listed] = await svc.listCanvases(claude);
    expect(listed).toMatchObject({ ref: made.ref, title: "Shop UI changes" });
    const ref = listed.ref;

    // 2. Both screenshots are uploaded first. Uploads belong to another build unit, so the rows are put in.
    const before = await insertAsset(space.id, { width: 1440, height: 900, filename: "before.webp" });
    const after = await insertAsset(space.id, { width: 1440, height: 900, filename: "after.webp" });

    // 3. One call.
    const res = await svc.setCompare(claude, ref, {
      task,
      title: "Pay button",
      before: { asset: before, alt: "Checkout page, Pay button below the fold" },
      after: { asset: after, alt: "Checkout page, Pay button under the order total" },
      note: "Button moved under the total.",
    });

    // 4. The response holds the new seq, the outline of the frame and any warnings.
    expect(res).toMatchObject({ seq: 1, frame: task, id: `cmp-${task}`, assets: { before, after }, warnings: [] });
    expect(res.outline?.split("\n")).toEqual([
      `${ref} "Shop UI changes" seq 1 · 1 frame · 2 elements`,
      expect.stringMatching(new RegExp(`^frame ${task} "${task} Checkout page" column 1216x574 @0,0 \\(task ${task}, by claude:shop, \\d{4}-\\d\\d-\\d\\d, seq 1\\)$`)),
      `  cmp-${task} compare side #${before} -> #${after} "Pay button" note: Button moved under the total. 1168x494 @24,56`,
      "warnings: none",
    ]);

    // Owner side: the frame holds both screenshots, and the task leads to the canvas.
    const canvas = await svc.getCanvas(OWNER, ref, { include: "elements" });
    expect(canvas.frames).toMatchObject([{ id: task, title: `${task} Checkout page`, task, elementCount: 1 }]);
    expect((await svc.getTask(OWNER, task)).canvases).toEqual([{ ref, title: "Shop UI changes", frame: task }]);
    expect((await svc.listCanvases(claude, { task })).map((c) => c.frames)).toEqual([[task]]);
    // The switch to a slider is there, since both captures have one width.
    expect((await svc.applyOps(OWNER, ref, { ops: [{ op: "set", id: `cmp-${task}`, mode: "slider" }] })).warnings).toEqual([]);

    // The owner adds a sticky note next to it.
    const sticky = await svc.applyOps(OWNER, ref, { ops: [{ op: "set", kind: "note", frame: task, style: "sticky", text: "Ask about tax display", x: 24, y: 568 }] });
    const stickyId = sticky.created[0];

    // 5. A later change under the same task is a second comparison with its own id. The first pair stays.
    const newer = await insertAsset(space.id, { width: 1440, height: 900 });
    const second = { task, title: "Pay button colour", before: { asset: after, alt: "Checkout page, grey Pay button" }, after: { asset: newer, alt: "Checkout page, green Pay button" } };
    await expect(svc.setCompare(claude, ref, second)).rejects.toMatchObject({ status: 409, extra: { rule: "compare_exists" } });
    const added = await svc.setCompare(claude, ref, { ...second, id: `cmp-${task}-2` });
    expect(added.created).toEqual([`cmp-${task}-2`]);

    // A later run of the same chat keeps the owner's note, in a retry and in a replace of the whole frame.
    await svc.setCompare(claude, ref, { task, title: "Pay button", before: { asset: before, alt: "Checkout page, Pay button below the fold" }, after: { asset: after, alt: "Checkout page, Pay button under the order total" } });
    const replaced = await svc.replaceFrame(claude, ref, task, {
      elements: [{ id: `cmp-${task}`, title: "Pay button, final" }, { id: `cmp-${task}-2` }, { id: "t-why", kind: "note", text: "**Why**: the old button was below the fold." }],
    });
    // The owner switched the comparison to a slider, so the chat is told it changed what a person edited last.
    expect(replaced.warnings).toMatchObject([
      { code: "kept_person_elements", message: expect.stringContaining(stickyId) },
      { code: "overwrote_person_edit", message: expect.stringContaining(`cmp-${task}`) },
    ]);
    const live = await liveById(ref);
    expect(live.get(stickyId)).toMatchObject({ text: "Ask about tax display", createdBy: "owner" });
    expect(live.get(`cmp-${task}`)).toMatchObject({ title: "Pay button, final", mode: "slider", before: { asset: before } });
    expect(live.get(`cmp-${task}-2`)).toMatchObject({ before: { asset: after }, after: { asset: newer } });
  });
});

describe("1.2 flowchart", () => {
  it("lays out nodes and edges sent without coordinates, and keeps what the owner moved", async () => {
    const { claude } = await shop();
    const { ref } = await svc.createCanvas(claude, { title: "Shop UI changes" });
    const body = {
      summary: "Checkout flow",
      ops: [
        {
          op: "graph",
          frame: "checkout-flow",
          title: "Checkout",
          nodes: [{ id: "co-cart", label: "Cart" }, { id: "co-valid", label: "Card valid?", shape: "diamond" }, { id: "co-charge", label: "Charge" }],
          edges: [["co-cart", "co-valid"], ["co-valid", "co-charge", "yes"], ["co-valid", "co-cart", "no"]],
        },
      ],
    };
    // 1 and 2. Three shapes and three connectors, laid out by the server.
    const res = await svc.applyOps(claude, ref, body);
    expect(res.created).toHaveLength(7);
    const lines = res.outline!.split("\n");
    expect(lines[1]).toMatch(/^frame checkout-flow "Checkout" flow LR /);
    expect(lines.slice(2, 5).map((l) => l.trim().split(" ").slice(0, 3).join(" ")).sort()).toEqual(["co-cart shape rect", "co-charge shape rect", "co-valid shape diamond"]);
    // Rows of one write share one created_at, so their ids decide the order of the connector lines.
    expect(lines.slice(5, 8)).toEqual(["  co-cart -> co-valid", `  co-valid -> co-cart "no"`, `  co-valid -> co-charge "yes"`]);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0]).toMatchObject({ actor: "claude:shop", action: "updated", summary: "Checkout flow" });

    // Sending the same op again changes nothing and moves nothing.
    const again = await svc.applyOps(claude, ref, body);
    expect(again).toMatchObject({ seq: 1, created: [], updated: [], removed: [] });
    expect(again.outline).toBe(res.outline);

    // 3. One label changes. Nothing else moves.
    const placed = await liveById(ref);
    const relabel = await svc.applyOps(claude, ref, { ops: [{ op: "set", id: "co-valid", label: "Card and address valid?" }] });
    expect(relabel.updated).toEqual(["co-valid"]);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0].summary).toBe(`claude:shop changed ${ref}: 1 changed in frame checkout-flow`);

    // The owner drags a box. The arrows follow, because nothing is stored for them.
    const drag = await svc.applyOps(OWNER, ref, { ops: [{ op: "set", id: "co-charge", frame: "checkout-flow", x: 560, y: 240 }] }, { elements: true, outline: false });
    expect(drag.updated).toEqual(["co-charge"]);
    expect(drag.elements).toMatchObject([{ id: "co-charge", x: 560, y: 240 }]);
    // The owner's writes leave no activity row, so a drag does not make every open board refetch.
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0].actor).toBe("claude:shop");

    // The chat's later label change does not undo the drag, because it only sent the label.
    await svc.applyOps(claude, ref, { ops: [{ op: "set", id: "co-charge", label: "Charge the card" }] });
    const live = await liveById(ref);
    expect(live.get("co-charge")).toMatchObject({ label: "Charge the card", x: 560, y: 240 });
    expect(live.get("co-cart")).toMatchObject({ x: placed.get("co-cart")!.x, y: placed.get("co-cart")!.y });
    expect(live.get("co-valid")).toMatchObject({ x: placed.get("co-valid")!.x, y: placed.get("co-valid")!.y, label: "Card and address valid?" });
  });
});

describe("1.3 visual track of change", () => {
  it("lines the frames up in the order they were made, and shows the canvas as it was", async () => {
    const { space, claude, task } = await shop();
    const second = await svc.createTask(OWNER, { spaceId: space.id, title: "Address check" });
    const { ref } = await svc.createCanvas(claude, { title: "Shop UI changes" });
    const shots = [await insertAsset(space.id), await insertAsset(space.id), await insertAsset(space.id)];
    const side = (asset: number) => ({ asset, alt: "Checkout page capture" });

    await svc.setCompare(claude, ref, { task, before: side(shots[0]), after: side(shots[1]) });
    const lastSeen = (await svc.getCanvasSeq(OWNER, ref)).seq;
    await svc.setCompare(claude, ref, { task: second.ref, before: side(shots[1]), after: side(shots[2]) });
    // A chat records a decision as a note in its own frame.
    await svc.applyOps(claude, ref, { ops: [{ op: "set", id: "t-why", kind: "note", frame: second.ref, text: "Postcode is checked before the card." }] });

    // Read in order, the frames are the history: left to right, each with its date and its task.
    const canvas = await svc.getCanvas(OWNER, ref);
    expect(canvas.frames.map((f) => [f.id, f.task])).toEqual([[task, task], [second.ref, second.ref]]);
    expect(canvas.frames[1].x).toBe(canvas.frames[0].x + canvas.frames[0].w + 80);
    expect(canvas.frames.every((f) => /^\d{4}-\d\d-\d\dT/.test(f.createdAt))).toBe(true);
    // The canvas opens on the frame that changed last, and what changed since this browser last looked carries a ring (8.18).
    const newest = [...canvas.frames].sort((a, b) => b.seq - a.seq)[0];
    expect(newest.id).toBe(second.ref);
    const since = await svc.getChanges(OWNER, ref, lastSeen);
    expect(since.elements.map((e) => e.id).sort()).toEqual([second.ref, `cmp-${second.ref}`, "t-why"].sort());

    // The Versions panel shows the canvas as it was before a large change.
    const replaced = await svc.replaceFrame(claude, ref, second.ref, { elements: [], force: true });
    expect(replaced.version).toMatchObject({ reason: "frame_replace" });
    const was = await svc.getCanvasVersion(OWNER, ref, replaced.version!.id);
    expect(was.elements.map((e) => e.id)).toContain("t-why");
    expect((await liveById(ref)).has("t-why")).toBe(false);
    // And the owner can go back to it.
    const restored = await svc.restoreVersion(OWNER, ref, was.id);
    expect(restored.restored.sort()).toEqual([`cmp-${second.ref}`, "t-why"].sort());
  });
});
