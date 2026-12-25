import { describe, expect, it, vi } from "vitest";
import * as svc from ".";
import { getDb } from "../db";
import { canvasElements } from "../db/schema";
import { MAX_TOMBSTONES_PER_CANVAS } from "@/lib/canvas/limits";
import { changesSince } from "./canvas-changes";
import { canvasRow, insertAsset, makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

// The cleanup itself belongs to the assets unit. Here only the call after the commit is checked.
const cleanup = vi.hoisted(() => vi.fn<(spaceId: string, now?: Date) => Promise<number>>(async () => 0));
vi.mock("./canvas-assets", async (original) => ({ ...(await original<typeof import("./canvas-assets")>()), cleanupOrphanAssets: cleanup }));

setupTestDb();

const DAY = 86_400_000;
const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });

describe("getChanges", () => {
  it("returns nothing when nothing changed, then the changed rows and the removals", async () => {
    const { ref, claude } = await makeCanvas("Shop UI changes");
    await ops(claude, ref, [note("n1"), note("n2"), note("n3")]);
    expect(await svc.getChanges(claude, ref, 1)).toEqual({
      seq: 1,
      reset: false,
      canvas: { ref, title: "Shop UI changes", description: "", archivedAt: null },
      elements: [],
      removed: [],
    });

    await ops(OWNER, ref, [{ op: "set", id: "n1", text: "Changed" }]);
    await ops(OWNER, ref, [{ op: "remove", id: "n2" }]);
    const since1 = await svc.getChanges(claude, ref, 1);
    expect(since1).toMatchObject({ seq: 3, reset: false, removed: [{ id: "n2", seq: 3, by: "owner" }] });
    expect(since1.elements.map((e) => [e.id, e.seq])).toEqual([["n1", 2]]);
    const since2 = await svc.getChanges(claude, ref, 2);
    expect(since2.elements).toEqual([]);
    expect(since2.removed).toEqual([{ id: "n2", seq: 3, by: "owner" }]);
    // From the start: every live element, and the tombstone.
    const all = await svc.getChanges(claude, ref, 0);
    expect(all.elements.map((e) => e.id).sort()).toEqual(["n1", "n3"]);
    expect(all.removed).toHaveLength(1);

    // A rename reaches open tabs through `canvas` [11].
    await svc.updateCanvas(OWNER, ref, { title: "Shop UI and flows" });
    expect(await svc.getChanges(claude, ref, 3)).toMatchObject({ seq: 4, elements: [], removed: [], canvas: { title: "Shop UI and flows" } });
  });

  it("refuses a since that is not a whole number", async () => {
    const { ref, claude } = await makeCanvas();
    for (const since of [-1, 1.5, Number.NaN, 2 ** 53]) await expect(svc.getChanges(claude, ref, since)).rejects.toMatchObject({ status: 400 });
  });

  it("resets a tab whose since is older than the purge or newer than the canvas [116, 117]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1"), note("n2")]);
    await ops(claude, ref, [{ op: "remove", id: "n2" }], {}, { now: new Date(Date.now() - 40 * DAY) });
    await ops(claude, ref, [note("n3")]);
    expect((await canvasRow(ref)).purgedSeq).toBe(2);

    const old = await svc.getChanges(claude, ref, 1);
    expect(old).toMatchObject({ seq: 3, reset: true, removed: [] });
    expect(old.elements.map((e) => e.id).sort()).toEqual(["n1", "n3"]);
    expect((await svc.getChanges(claude, ref, 2)).reset).toBe(false);
    const future = await svc.getChanges(claude, ref, 99);
    expect(future).toMatchObject({ seq: 3, reset: true });
    expect(future.elements).toHaveLength(2);
  });

  it("returns a write that landed between the read of seq and the read of the elements on the next poll [207]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("n1")]);
    const db = await getDb();
    const read = await canvasRow(ref);
    // The write commits after the reader has the canvas row and before it reads the elements.
    await ops(claude, ref, [note("n2")]);
    const poll = await changesSince(db, read, 0);
    expect(poll.seq).toBe(1);
    expect(poll.elements.map((e) => e.id).sort()).toEqual(["n1", "n2"]);
    const next = await svc.getChanges(claude, ref, poll.seq);
    expect(next.seq).toBe(2);
    expect(next.elements.map((e) => e.id)).toEqual(["n2"]);
  });
});

describe("tombstones", () => {
  it("keep only their asset references", async () => {
    const { ref, claude, space } = await makeCanvas();
    const a = await insertAsset(space.id);
    const b = await insertAsset(space.id);
    await ops(claude, ref, [
      { op: "set", id: "f", kind: "frame", title: "A long title that a tombstone must not keep" },
      note("n", { frame: "f", text: "Text that a tombstone must not keep" }),
      { op: "set", id: "img", kind: "image", frame: "f", asset: a, alt: "Checkout page", caption: "Before" },
      { op: "set", id: "cmp", kind: "compare", frame: "f", before: { asset: a, alt: "Checkout before", label: "Old" }, after: { asset: b, alt: "Checkout after" }, note: "Moved" },
    ]);
    await ops(OWNER, ref, [{ op: "remove", id: "f" }]);
    const rows = await storedRows(ref);
    expect(rows.get("f")?.props).toEqual({});
    expect(rows.get("n")?.props).toEqual({});
    expect(rows.get("img")?.props).toEqual({ asset: a });
    expect(rows.get("cmp")?.props).toEqual({ before: { asset: a }, after: { asset: b } });
    for (const id of ["f", "n", "img", "cmp"]) {
      expect(rows.get(id)).toMatchObject({ x: 0, y: 0, w: 0, h: 0, locked: false, seq: 2, createdBy: "claude:shop", updatedBy: "owner" });
      expect(rows.get(id)?.deletedAt).toBeInstanceOf(Date);
    }
    expect(rows.get("n")?.frame).toBe("f");
  });

  it("are purged after 30 days, and the cleanup runs when one of them named an image", async () => {
    const { ref, claude, space } = await makeCanvas();
    const asset = await insertAsset(space.id);
    await ops(claude, ref, [note("old"), note("recent"), note("stays"), { op: "set", id: "img", kind: "image", asset, alt: "Checkout page" }]);
    await ops(claude, ref, [{ op: "remove", id: "old" }], {}, { now: new Date(Date.now() - 31 * DAY) });
    await ops(claude, ref, [{ op: "remove", id: "recent" }], {}, { now: new Date(Date.now() - 29 * DAY) });

    cleanup.mockClear();
    await ops(claude, ref, [{ op: "set", id: "stays", text: "A changing write" }]);
    let rows = await storedRows(ref);
    expect(rows.has("old")).toBe(false);
    expect(rows.has("recent")).toBe(true);
    expect((await canvasRow(ref)).purgedSeq).toBe(2);
    expect(cleanup).not.toHaveBeenCalled();

    await ops(claude, ref, [{ op: "remove", id: "img" }], {}, { now: new Date(Date.now() - 31 * DAY) });
    // A write that changes nothing purges nothing.
    await ops(claude, ref, [{ op: "set", id: "stays", text: "A changing write" }]);
    expect((await storedRows(ref)).has("img")).toBe(true);
    await ops(claude, ref, [{ op: "set", id: "stays", text: "Another changing write" }]);
    rows = await storedRows(ref);
    expect(rows.has("img")).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls[0][0]).toBe(space.id);
    expect((await canvasRow(ref)).purgedSeq).toBe(5);
  });

  it("are purged lowest seq first above 2,000, and purged_seq only rises", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [note("live"), note("last")]);
    const canvas = await canvasRow(ref);
    const db = await getDb();
    const now = new Date();
    const dead = Array.from({ length: MAX_TOMBSTONES_PER_CANVAS + 5 }, (_, i) => ({
      canvasId: canvas.id,
      id: `dead${i}`,
      kind: "note" as const,
      seq: 10 + i,
      createdBy: "claude:shop",
      updatedBy: "claude:shop",
      deletedAt: now,
    }));
    for (let i = 0; i < dead.length; i += 500) await db.insert(canvasElements).values(dead.slice(i, i + 500));

    await ops(claude, ref, [{ op: "remove", id: "last" }]);
    const rows = await storedRows(ref);
    const tombstones = [...rows.values()].filter((r) => r.deletedAt);
    expect(tombstones).toHaveLength(MAX_TOMBSTONES_PER_CANVAS);
    // The six with the lowest seq went: the removal just made (seq 2) and dead0 to dead4.
    expect(rows.has("last")).toBe(false);
    expect(rows.has("dead4")).toBe(false);
    expect(rows.has("dead5")).toBe(true);
    expect((await canvasRow(ref)).purgedSeq).toBe(14);

    // A later purge of lower seqs does not lower it.
    await db.insert(canvasElements).values({ canvasId: canvas.id, id: "ancient", kind: "note", seq: 1, createdBy: "x", updatedBy: "x", deletedAt: new Date(Date.now() - 40 * DAY) });
    await ops(claude, ref, [{ op: "set", id: "live", text: "Changed" }]);
    expect((await storedRows(ref)).has("ancient")).toBe(false);
    expect((await canvasRow(ref)).purgedSeq).toBe(14);
  });
});
