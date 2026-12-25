import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import * as svc from ".";
import { getDb } from "../db";
import { canvases, canvasShares, canvasVersions } from "../db/schema";
import { MAX_NAMED_VERSIONS } from "@/lib/canvas/limits";
import type { CanvasElement, VersionData } from "@/lib/types";
import { canvasRow, guestOps, insertAsset, liveById, makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { takeVersionTx } from "./canvas-versions";
import { randomBase32, withTx } from "./context";
import { OWNER, setupTestDb } from "./test-helpers";

// The cleanup itself belongs to the assets unit. Here only the call after the commit is checked.
const cleanup = vi.hoisted(() => vi.fn<(spaceId: string, now?: Date) => Promise<number>>(async () => 0));
vi.mock("./canvas-assets", async (original) => ({ ...(await original<typeof import("./canvas-assets")>()), cleanupOrphanAssets: cleanup }));

// A stand-in for a later release that renamed a note's `body` to `text`: stored versions still hold `body`.
vi.mock("@/lib/canvas/types", async (original) => {
  const real = await original<typeof import("@/lib/canvas/types")>();
  return {
    ...real,
    upgradeElement: (format: number, element: unknown) => {
      const el = real.upgradeElement(format, element) as unknown as Record<string, unknown>;
      if (!("body" in el)) return el as unknown as CanvasElement;
      const { body, ...rest } = el;
      return { ...rest, text: body } as unknown as CanvasElement;
    },
  };
});

setupTestDb();

const DAY = 86_400_000;
const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });

/** A version row put straight into the table. */
async function insertVersion(ref: string, o: { label?: string | null; bytes?: number; createdAt?: Date; data?: VersionData; seq?: number } = {}): Promise<number> {
  const db = await getDb();
  const c = await canvasRow(ref);
  const [row] = await db
    .insert(canvasVersions)
    .values({
      canvasId: c.id,
      seq: o.seq ?? 0,
      label: o.label ?? null,
      reason: o.label ? "manual" : "layout",
      actor: "owner",
      elementCount: o.data?.elements.length ?? 0,
      bytes: o.bytes ?? 100,
      data: o.data ?? { format: 1, title: "t", description: "", elements: [] },
      createdAt: o.createdAt ?? new Date(),
    })
    .returning({ id: canvasVersions.id });
  return row.id;
}

/** One more change, then an automatic version of it taken at `now`. */
async function autoVersion(ref: string, now: Date): Promise<number> {
  await ops(OWNER, ref, [note(`auto-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`, { x: 0, y: 0 })], {}, { outline: false });
  return withTx(async (tx) => {
    const [canvas] = await tx.select().from(canvases).where(eq(canvases.ref, ref)).for("update");
    return (await takeVersionTx(tx, canvas, { reason: "layout", actor: "owner", now })).id;
  });
}

const pin = async (ref: string, versionId: number, extra: Partial<typeof canvasShares.$inferInsert> = {}) => {
  const db = await getDb();
  const id = randomBase32(32);
  await db.insert(canvasShares).values({ id, canvasId: (await canvasRow(ref)).id, mode: "view", frozen: true, versionId, createdBy: "owner", ...extra });
  return id;
};

describe("named versions", () => {
  it("saves, lists, reads, renames and deletes, with activity rows", async () => {
    const { ref, claude } = await makeCanvas("Shop UI changes");
    await ops(claude, ref, [frame("f"), note("n1", { frame: "f" })]);
    const v = await svc.saveVersion(claude, ref, { label: "  Before the checkout redesign " });
    expect(v).toMatchObject({ seq: 1, label: "Before the checkout redesign", reason: "manual", actor: "claude:shop", elementCount: 2, pinned: false });
    expect(v.bytes).toBeGreaterThan(100);
    expect(v.createdAt).toBeInstanceOf(Date);
    // Saving does not change the canvas.
    expect((await canvasRow(ref)).seq).toBe(1);
    await expect(svc.saveVersion(claude, ref, { label: " " })).rejects.toMatchObject({ status: 400 });

    await ops(claude, ref, [{ op: "set", id: "n1", text: "Later" }]);
    const second = await svc.saveVersion(OWNER, ref, { label: "After" });
    expect((await svc.listVersions(claude, ref)).map((x) => [x.id, x.label])).toEqual([[second.id, "After"], [v.id, "Before the checkout redesign"]]);
    expect((await svc.listVersions(claude, ref))[0]).not.toHaveProperty("data");

    const full = await svc.getCanvasVersion(claude, ref, v.id);
    expect(full).toMatchObject({ id: v.id, title: "Shop UI changes", description: "" });
    expect(full.elements.map((e) => e.id)).toEqual(["f", "n1"]);
    expect(full.elements[1]).toMatchObject({ kind: "note", text: "Why", frame: "f", createdBy: "claude:shop" });

    await expect(svc.renameVersion(claude, ref, v.id, { label: "x" })).rejects.toMatchObject({ status: 403, message: "Only the owner can do this" });
    expect(await svc.renameVersion(OWNER, ref, v.id, { label: "Before the redesign" })).toMatchObject({ id: v.id, label: "Before the redesign" });
    await expect(svc.deleteVersion(claude, ref, v.id)).rejects.toMatchObject({ status: 403 });
    cleanup.mockClear();
    expect(await svc.deleteVersion(OWNER, ref, v.id)).toEqual({ id: v.id, deleted: true });
    expect(cleanup).toHaveBeenCalledTimes(1);
    await expect(svc.getCanvasVersion(OWNER, ref, v.id)).rejects.toMatchObject({ status: 404, message: `Version ${v.id} not found on ${ref}` });

    const log = (await svc.listActivity(OWNER, { entityRef: ref })).items.map((a) => a.summary);
    expect(log).toContain(`Saved version "Before the checkout redesign" of ${ref}`);
    expect(log).toContain(`Deleted version ${v.id} "Before the redesign" of ${ref}`);
  });

  it("names the automatic version of the current state instead of copying it again", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f"), note("a", { frame: "f", x: 300, y: 300 })]);
    const moved = await ops(claude, ref, [{ op: "layout", frame: "f" }]);
    // The canvas is at seq 2 and the newest version holds seq 1, so this is a new copy.
    const named = await svc.saveVersion(OWNER, ref, { label: "Tidy" });
    expect(named.id).not.toBe(moved.version!.id);
    expect(named.seq).toBe(2);
    // A second save of the same state is another named version.
    expect((await svc.saveVersion(OWNER, ref, { label: "Tidy again" })).id).not.toBe(named.id);

    const auto = await insertVersion(ref, { seq: 2 });
    const labelled = await svc.saveVersion(OWNER, ref, { label: "Now named" });
    expect(labelled).toMatchObject({ id: auto, label: "Now named", reason: "layout" });
  });

  it("stops at 30 named versions, by a save or by naming an automatic one [91]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [note("n1")]);
    const auto = await insertVersion(ref);
    for (let i = 0; i < MAX_NAMED_VERSIONS; i++) await insertVersion(ref, { label: `Named ${i}` });
    const full = { status: 400, message: `${ref} already has 30 named versions. Delete one first.` };
    await expect(svc.saveVersion(OWNER, ref, { label: "One more" })).rejects.toMatchObject(full);
    await expect(svc.renameVersion(OWNER, ref, auto, { label: "Named now" })).rejects.toMatchObject(full);
    // Renaming one that is already named still works.
    const named = (await svc.listVersions(OWNER, ref)).find((v) => v.label === "Named 0")!;
    expect((await svc.renameVersion(OWNER, ref, named.id, { label: "Renamed" })).label).toBe("Renamed");
  });

  it("deletes the oldest automatic versions above 20 MB, and fails a save that still does not fit [190]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [note("n1")]);
    const mb = 1024 * 1024;
    const named = await insertVersion(ref, { label: "Big", bytes: 7 * mb, seq: 0 });
    const autos = [await insertVersion(ref, { bytes: 5 * mb }), await insertVersion(ref, { bytes: 5 * mb }), await insertVersion(ref, { bytes: 3 * mb })];
    cleanup.mockClear();
    const saved = await svc.saveVersion(OWNER, ref, { label: "Fits after pruning" });
    // 20 MB and a little: the oldest automatic version goes, and that is enough.
    expect((await svc.listVersions(OWNER, ref)).map((v) => v.id).sort((a, b) => a - b)).toEqual([named, autos[1], autos[2], saved.id]);
    expect(cleanup).toHaveBeenCalledTimes(1);

    await insertVersion(ref, { label: "Bigger", bytes: 14 * mb });
    await ops(OWNER, ref, [note("n2")]);
    await expect(svc.saveVersion(OWNER, ref, { label: "Does not fit" })).rejects.toMatchObject({
      status: 400,
      message: `The versions of ${ref} hold 21 MB; the limit is 20 MB. Delete a named version first.`,
    });
    // The failed save rolled back, so the automatic versions it would have deleted are still there.
    expect((await svc.listVersions(OWNER, ref)).some((v) => v.id === autos[2])).toBe(true);
  });

  it("answers 404 for a version id that no row can have", async () => {
    const { ref, claude } = await makeCanvas();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Past the size of the id column: the database would refuse the number itself.
    for (const id of [2_147_483_648, 99_999_999_999]) {
      const missing = { status: 404, code: "not_found", message: `Version ${id} not found on ${ref}` };
      await expect(svc.getCanvasVersion(claude, ref, id)).rejects.toMatchObject(missing);
      await expect(svc.renameVersion(OWNER, ref, id, { label: "Before" })).rejects.toMatchObject(missing);
      await expect(svc.restoreVersion(OWNER, ref, id)).rejects.toMatchObject(missing);
      await expect(svc.deleteVersion(OWNER, ref, id)).rejects.toMatchObject(missing);
      await expect(svc.createShare(OWNER, ref, { versionId: id })).rejects.toMatchObject(missing);
    }
    for (const id of [0, 1.5, "abc" as unknown as number]) await expect(svc.getCanvasVersion(claude, ref, id)).rejects.toMatchObject({ status: 400, code: "invalid" });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it("does not delete a version that a live link shows [95, 96]", async () => {
    const { ref } = await makeCanvas();
    const other = await makeCanvas();
    await ops(OWNER, ref, [note("n1")]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Shared" });
    const dead = [await pin(ref, v.id, { revokedAt: new Date() }), await pin(ref, v.id, { expiresAt: new Date(Date.now() - 1000) })];
    const live = await pin(ref, v.id, { expiresAt: new Date(Date.now() + 60_000) });
    expect((await svc.listVersions(OWNER, ref))[0].pinned).toBe(true);
    await expect(svc.deleteVersion(OWNER, ref, v.id)).rejects.toMatchObject({ status: 409, code: "conflict", message: "A share link shows this version. Revoke the link first." });
    await expect(svc.deleteVersion(OWNER, other.ref, v.id)).rejects.toMatchObject({ status: 404, message: `Version ${v.id} not found on ${other.ref}` });
    await expect(svc.restoreVersion(OWNER, other.ref, v.id)).rejects.toMatchObject({ status: 404 });

    const db = await getDb();
    await db.update(canvasShares).set({ revokedAt: new Date() }).where(eq(canvasShares.id, live));
    expect((await svc.listVersions(OWNER, ref))[0].pinned).toBe(false);
    await svc.deleteVersion(OWNER, ref, v.id);
    // The links that showed it are dead for good: a frozen link never falls back to the live canvas.
    for (const id of [...dead, live]) {
      const [share] = await db.select().from(canvasShares).where(eq(canvasShares.id, id));
      expect(share).toMatchObject({ frozen: true, versionId: null });
      expect(share.revokedAt).toBeInstanceOf(Date);
    }
  });
});

describe("automatic versions", () => {
  it("are taken once per batch, with the first reason of the table [88]", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("flow", { layout: "flow" }), { op: "set", id: "a", kind: "shape", frame: "flow" }, frame("col"), ...Array.from({ length: 25 }, (_, i) => note(`n${i}`, { frame: "col", x: 300, y: 56 + i * 60 }))]);
    const res = await ops(claude, ref, [
      { op: "remove", ids: Array.from({ length: 22 }, (_, i) => `n${i}`) },
      { op: "layout", frame: "col" },
      { op: "graph", frame: "flow", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [["a", "b"]] },
    ]);
    expect(res.version).toMatchObject({ reason: "graph_replace" });
    const versions = await svc.listVersions(OWNER, ref);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ seq: 1, label: null, reason: "graph_replace", actor: "claude:shop", elementCount: 28 });
    // The copy holds the canvas as it was before the batch.
    expect((await svc.getCanvasVersion(OWNER, ref, versions[0].id)).elements.some((e) => e.id === "n0")).toBe(true);

    // The newest version already has the canvas's seq, so a trigger takes no second copy.
    await svc.saveVersion(OWNER, ref, { label: "Named at seq 2" });
    const again = await ops(claude, ref, [{ op: "remove", id: "col" }, { op: "graph", frame: "flow", nodes: [{ id: "a", label: "A" }], edges: [] }]);
    expect(again.removed.length).toBeGreaterThan(3);
    expect(again.version).toBeNull();
    expect(await svc.listVersions(OWNER, ref)).toHaveLength(2);
  });

  it("are not taken for a batch that changes nothing [188]", async () => {
    const { ref, claude } = await makeCanvas();
    const graph = { op: "graph", frame: "flow", nodes: [{ id: "a", label: "A" }, { id: "b", label: "B" }], edges: [["a", "b"]] };
    await ops(claude, ref, [graph]);
    for (let i = 0; i < 10; i++) {
      expect((await ops(claude, ref, [graph])).version).toBeNull();
      expect((await ops(claude, ref, [{ op: "layout", frame: "flow" }])).version).toBeNull();
    }
    expect(await svc.listVersions(OWNER, ref)).toEqual([]);
    expect((await canvasRow(ref)).seq).toBe(1);
  });

  it("are taken for a guest only when the link has not written for an hour", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, Array.from({ length: 30 }, (_, i) => note(`n${i}`, { x: 0, y: i * 60 })));
    const db = await getDb();
    const id = await pin(ref, 0, { frozen: false, versionId: null, mode: "edit", label: "Design review" });
    const share = (lastWriteAt: Date | null) => ({ id, label: "Design review", createdAt: new Date(), lastWriteAt });
    const now = new Date();

    const first = await guestOps(ref, [{ op: "set", id: "n0", text: "Guest" }], { share: share(null), now });
    expect(first.version).toMatchObject({ reason: "guest_edit" });
    const [row] = await db.select().from(canvasShares).where(eq(canvasShares.id, id));
    expect(row.lastWriteAt).toEqual(now);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0]).toMatchObject({ actor: "guest:reviewer", summary: `guest:reviewer edited ${ref} through the link "Design review"` });

    // Within the hour: no version, not even for 21 removals, and no second activity row.
    const soon = await guestOps(ref, [{ op: "remove", ids: Array.from({ length: 21 }, (_, i) => `n${i}`) }], { share: share(now), now: new Date(now.getTime() + 59 * 60_000) });
    expect(soon.removed).toHaveLength(21);
    expect(soon.version).toBeNull();
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items.filter((a) => a.actor === "guest:reviewer")).toHaveLength(1);
    // A write that changes nothing leaves the link's last write alone.
    const later = new Date(now.getTime() + 3 * 3_600_000);
    await guestOps(ref, [{ op: "remove", id: "n0" }], { share: share(now), now: later });
    expect((await db.select().from(canvasShares).where(eq(canvasShares.id, id)))[0].lastWriteAt).toEqual(new Date(now.getTime() + 59 * 60_000));
    const next = await guestOps(ref, [{ op: "set", id: "n25", text: "Hours later" }], { share: share(now), now: later });
    expect(next.version).toMatchObject({ reason: "guest_edit" });
    expect(await svc.listVersions(OWNER, ref)).toHaveLength(2);
  });

  it("keep the newest 10 and the first of each of the last 7 days, and never touch a named one [89, 90]", async () => {
    const { ref } = await makeCanvas();
    const today = new Date(Date.UTC(2026, 11, 24, 12));
    const at = (daysAgo: number, minute: number) => new Date(today.getTime() - daysAgo * DAY + minute * 60_000);
    const ancient = await autoVersion(ref, at(9, 0));
    await ops(OWNER, ref, [note("between")]);
    const named = await svc.saveVersion(OWNER, ref, { label: "Kept for good" });
    const twoDaysAgo = [await autoVersion(ref, at(2, 0)), await autoVersion(ref, at(2, 1)), await autoVersion(ref, at(2, 2))];
    const yesterday = [await autoVersion(ref, at(1, 0)), await autoVersion(ref, at(1, 1))];
    const todays: number[] = [];
    cleanup.mockClear();
    for (let i = 0; i < 12; i++) todays.push(await autoVersion(ref, at(0, i)));

    const left = (await svc.listVersions(OWNER, ref)).map((v) => v.id).sort((a, b) => a - b);
    // The newest 10, the first of each day, and the named one. The 9-day-old copy is outside both rules.
    expect(left).toEqual([named.id, twoDaysAgo[0], yesterday[0], todays[0], ...todays.slice(2)].sort((a, b) => a - b));
    expect(left).not.toContain(ancient);
    expect(left.filter((id) => id !== named.id)).toHaveLength(13);
  });
});

describe("the outline of a version", () => {
  it("names the copy on its first line and marks an SVG image as the live outline does", async () => {
    const { ref, claude, space } = await makeCanvas("Shop UI changes");
    const badge = await insertAsset(space.id, { contentType: "image/svg+xml", filename: "badge.svg", width: 120, height: 40 });
    await ops(claude, ref, [frame("f"), { op: "set", id: "img", kind: "image", frame: "f", asset: badge, alt: "The new discount badge on a product card" }]);
    const v = await svc.saveVersion(claude, ref, { label: "With the badge" });
    await ops(claude, ref, [{ op: "remove", id: "img" }]);

    const lines = (await svc.getVersionOutline(claude, ref.toLowerCase(), v.id)).split("\n");
    expect(lines[0]).toBe(`${ref} version ${v.id} "Shop UI changes" seq 1 · 1 frame · 2 elements`);
    expect(lines.find((l) => l.trim().startsWith("img image"))).toContain(`#${badge} svg "The new discount badge on a product card"`);
    await expect(svc.getVersionOutline(claude, ref, 999_999)).rejects.toMatchObject({ status: 404, message: `Version 999999 not found on ${ref}` });
    const other = await makeCanvas();
    await expect(svc.getVersionOutline(other.claude, ref, v.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("restore", () => {
  it("brings back the version's elements, removes the others, and takes a backup first [92, 93, 186]", async () => {
    const { ref, claude, space } = await makeCanvas("Shop UI changes");
    const asset = await insertAsset(space.id);
    await ops(claude, ref, [
      frame("f"),
      note("n1", { frame: "f", text: "Original" }),
      note("same", { frame: "f", text: "Never changes" }),
      { op: "set", id: "img", kind: "image", frame: "f", asset, alt: "Checkout page" },
      { op: "set", id: "a", kind: "shape", frame: "f" },
      { op: "set", id: "b", kind: "shape", frame: "f" },
      { op: "set", id: "a-b", kind: "connector", from: "a", to: "b" },
    ]);
    await ops(OWNER, ref, [{ op: "set", id: "same", locked: true }]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Good" });

    // Then: n1 becomes a shape, the image and a shape go, a note comes, the canvas is renamed.
    await ops(claude, ref, [{ op: "remove", ids: ["n1", "img", "a"] }, { op: "set", id: "n1", kind: "shape", frame: "f", label: "Now a shape" }, note("extra", { frame: "f" })]);
    await svc.updateCanvas(OWNER, ref, { title: "Renamed since" });
    const seqBefore = (await canvasRow(ref)).seq;

    await expect(svc.restoreVersion(claude, ref, v.id)).rejects.toMatchObject({ status: 403, code: "forbidden" });
    const res = await svc.restoreVersion(OWNER, ref, v.id);
    expect(res.seq).toBe(seqBefore + 1);
    // The frame had grown for the extra note, so its row goes back too.
    expect(res.restored.sort()).toEqual(["a", "a-b", "f", "img", "n1"]);
    expect(res.removed).toEqual(["extra"]);
    expect(res.skipped).toEqual([]);

    const live = await liveById(ref);
    expect([...live.keys()].sort()).toEqual(["a", "a-b", "b", "f", "img", "n1", "same"]);
    // What the restore changed is the restorer's change, on a row that keeps its maker: the feed names the owner to other tabs.
    expect(live.get("n1")).toMatchObject({ kind: "note", text: "Original", createdBy: "claude:shop", updatedBy: "owner", seq: res.seq });
    expect(live.get("b")).toMatchObject({ updatedBy: "claude:shop" });
    expect(live.get("n1")).not.toHaveProperty("label");
    expect(live.get("img")).toMatchObject({ asset, alt: "Checkout page" });
    expect(live.get("a-b")).toMatchObject({ from: "a", to: "b", frame: "f" });
    // Rows that already equal the version keep their seq, and a lock comes back as it was.
    expect(live.get("same")).toMatchObject({ seq: 2, locked: true, updatedBy: "owner" });
    expect(live.get("b")).toMatchObject({ seq: 1 });
    expect((await storedRows(ref)).get("extra")?.deletedAt).toBeInstanceOf(Date);
    // The title is not restored.
    expect((await svc.getCanvas(OWNER, ref)).title).toBe("Renamed since");
    // Open tabs get the result through the change feed.
    const feed = await svc.getChanges(OWNER, ref, seqBefore);
    expect(feed.elements.map((e) => e.id).sort()).toEqual(["a", "a-b", "f", "img", "n1"]);
    expect(feed.removed).toEqual([{ id: "extra", seq: res.seq, by: "owner" }]);

    // The backup undoes the restore.
    const backup = await svc.getCanvasVersion(OWNER, ref, res.backup.id);
    expect(backup).toMatchObject({ reason: "restore", label: null, seq: seqBefore });
    const undo = await svc.restoreVersion(OWNER, ref, res.backup.id);
    expect(undo.removed.sort()).toEqual(["a", "a-b", "img"]);
    expect((await liveById(ref)).get("n1")).toMatchObject({ kind: "shape", label: "Now a shape" });
    expect((await liveById(ref)).has("extra")).toBe(true);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0].summary).toBe(`Restored ${ref} to version ${res.backup.id}`);
  });

  it("restores a frame whose task is gone, and changes nothing when the canvas already equals the version [187]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    await ops(claude, ref, [frame("f", { task: t.ref }), note("n", { frame: "f" })]);
    const v = await svc.saveVersion(OWNER, ref, { label: "With the task" });
    const same = await svc.restoreVersion(OWNER, ref, v.id);
    expect(same).toMatchObject({ seq: 1, restored: [], removed: [], skipped: [], backup: { id: v.id } });

    await ops(claude, ref, [{ op: "remove", id: "f", force: true }]);
    await svc.archiveTask(OWNER, t.ref);
    await svc.deleteTask(OWNER, t.ref);
    const res = await svc.restoreVersion(OWNER, ref, v.id);
    expect(res.restored.sort()).toEqual(["f", "n"]);
    expect((await liveById(ref)).get("f")).toMatchObject({ task: t.ref });
  });

  it("takes no version and logs nothing for a restore that changes no row", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f"), note("n", { frame: "f" })]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Good" });
    await ops(claude, ref, [note("n", { frame: "f", text: "Changed since" })]);
    const first = await svc.restoreVersion(OWNER, ref, v.id);
    expect(first.restored).toEqual(["n"]);
    expect((await svc.getCanvasVersion(OWNER, ref, first.backup.id)).reason).toBe("restore");

    // The canvas now equals the version again, and the newest version is older than the canvas.
    const versions = (await svc.listVersions(OWNER, ref)).map((x) => x.id);
    const activity = (await svc.listActivity(OWNER, { entityRef: ref })).items.length;
    const seq = (await canvasRow(ref)).seq;
    for (let i = 0; i < 3; i++) {
      const same = await svc.restoreVersion(OWNER, ref, v.id);
      // A canvas that already equals the version is its own way back.
      expect(same).toEqual({ seq, restored: [], removed: [], skipped: [], backup: { id: v.id } });
    }
    expect((await svc.listVersions(OWNER, ref)).map((x) => x.id)).toEqual(versions);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items).toHaveLength(activity);
    expect((await canvasRow(ref)).seq).toBe(seq);
  });

  it("calls the backup of a restore that removes more than 20 elements a restore version", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [frame("f")]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Empty frame" });
    await ops(claude, ref, Array.from({ length: 25 }, (_, i) => note(`n${i}`, { frame: "f" })));
    const res = await svc.restoreVersion(OWNER, ref, v.id);
    expect(res.removed).toHaveLength(25);
    expect(await svc.getCanvasVersion(OWNER, ref, res.backup.id)).toMatchObject({ reason: "restore", elementCount: 26 });
  });

  it("leaves out what no longer passes, and says why", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [frame("f"), note("stays", { frame: "f" })]);
    const good = (await svc.getElements(OWNER, ref)).elements;
    const bad = [
      { ...good[1], id: "odd", colour: "red" },
      { ...good[1], id: "orphan", frame: "gone" },
      { ...good[1], id: "s1", kind: "shape", text: undefined },
      { ...good[1], id: "s2", kind: "shape", text: undefined },
      { ...good[1], id: "c1", kind: "connector", from: "s1", to: "nowhere", text: undefined },
      { ...good[1], id: "c2", kind: "connector", from: "s1", to: "s2", text: undefined },
    ];
    const v = await insertVersion(ref, { label: "Odd", data: { format: 1, title: "t", description: "", elements: [...good, ...bad] as CanvasElement[] } });
    const res = await svc.restoreVersion(OWNER, ref, v);
    expect(res.restored.sort()).toEqual(["c2", "s1", "s2"]);
    expect(res.skipped.map((s) => s.id).sort()).toEqual(["c1", "odd", "orphan"]);
    expect(res.skipped.find((s) => s.id === "odd")?.reason).toContain(`unknown field "colour"`);
    expect(res.skipped.find((s) => s.id === "orphan")?.reason).toContain(`"gone"`);
    expect([...(await liveById(ref)).keys()].sort()).toEqual(["c2", "f", "s1", "s2", "stays"]);
  });

  it("works on the oldest automatic version, which the backup would otherwise prune [185]", async () => {
    const { ref } = await makeCanvas();
    const start = Date.UTC(2026, 10, 1, 12);
    const ids: number[] = [];
    for (let i = 0; i < 11; i++) ids.push(await autoVersion(ref, new Date(start + i * 60_000)));
    // Eleven automatic versions of one long-past day: the first is the one the next pruning deletes.
    expect((await svc.listVersions(OWNER, ref)).map((v) => v.id)).toContain(ids[0]);
    await ops(OWNER, ref, [note("later")]);
    const res = await svc.restoreVersion(OWNER, ref, ids[0]);
    expect(res.removed).toHaveLength(11);
    const left = (await svc.listVersions(OWNER, ref)).map((v) => v.id);
    expect(left).toContain(ids[0]);
    expect(left).toContain(res.backup.id);
    expect(left).not.toContain(ids[1]);
  });

  it("is refused on an archived canvas", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [note("n1")]);
    const v = await svc.saveVersion(OWNER, ref, { label: "x" });
    await svc.archiveCanvas(OWNER, ref);
    await expect(svc.restoreVersion(OWNER, ref, v.id)).rejects.toMatchObject({ status: 400, extra: { rule: "archived" } });
  });
});

describe("upgradeElement", () => {
  it("is applied when a version is read and when it is restored [191]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [note("n1", { text: "Now" })]);
    const [stored] = (await svc.getElements(OWNER, ref)).elements;
    const { text: _text, ...rest } = stored as CanvasElement & { text: string };
    void _text;
    const old = { ...rest, body: "Written before the rename" } as unknown as CanvasElement;
    const v = await insertVersion(ref, { label: "Old format", data: { format: 1, title: "t", description: "", elements: [old] } });

    expect((await svc.getCanvasVersion(OWNER, ref, v)).elements[0]).toMatchObject({ id: "n1", text: "Written before the rename" });
    const res = await svc.restoreVersion(OWNER, ref, v);
    expect(res).toMatchObject({ restored: ["n1"], skipped: [] });
    expect((await liveById(ref)).get("n1")).toMatchObject({ text: "Written before the rename" });

    // A format this release does not know cannot be read as if it were current.
    const future = await insertVersion(ref, { label: "Future", data: { format: 99, title: "t", description: "", elements: [stored] } });
    await expect(svc.getCanvasVersion(OWNER, ref, future)).rejects.toThrow("Unknown canvas element format 99");
  });
});
