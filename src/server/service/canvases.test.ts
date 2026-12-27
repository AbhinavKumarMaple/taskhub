import { eq } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it, vi } from "vitest";
import * as svc from ".";
import * as database from "../db";
import { getDb } from "../db";
import { canvasElements, canvases, canvasShares, canvasVersions } from "../db/schema";
import { MAX_CANVASES_PER_SPACE } from "@/lib/canvas/limits";
import type { Access } from "@/lib/types";
import { Invalid } from "../errors";
import { canvasRow, insertAsset, makeCanvas, ops } from "./canvas-test-helpers";
import { canvasDbError } from "./canvases";
import { randomBase32 } from "./context";
import { makeSpace, OWNER, setupTestDb } from "./test-helpers";

// The cleanup itself belongs to the assets unit. Here only the call after the commit is checked.
const cleanup = vi.hoisted(() => vi.fn<(spaceId: string, now?: Date) => Promise<number>>(async () => 0));
vi.mock("./canvas-assets", async (original) => ({ ...(await original<typeof import("./canvas-assets")>()), cleanupOrphanAssets: cleanup }));

setupTestDb();

const actions = async (ref: string) => (await svc.listActivity(OWNER, { entityRef: ref })).items.map((a) => a.action).reverse();

describe("canvas lifecycle", () => {
  it("creates, reads, renames, archives, restores and deletes, with activity rows [3, 5, 6]", async () => {
    const { space, chat } = await makeSpace("Shop");
    const claude: Access = { actor: "claude:shop", spaces: chat.spaces };
    const made = await svc.createCanvas(claude, { title: "  Shop UI changes ", description: "Before and after of every UI change" });
    expect(made).toMatchObject({
      ref: expect.stringMatching(/^CV-\d+$/),
      space: { id: space.id, name: "Shop" },
      title: "Shop UI changes",
      description: "Before and after of every UI change",
      seq: 0,
      elementSeq: 0,
      frameCount: 0,
      elementCount: 0,
      activeLinks: 0,
      createdBy: "claude:shop",
      updatedBy: "claude:shop",
      archivedAt: null,
      frames: [],
      looseCount: 0,
    });
    expect(made.existing).toBeUndefined();
    const ref = made.ref;

    // A ref is accepted in any letter case.
    expect((await svc.getCanvas(claude, ref.toLowerCase())).ref).toBe(ref);
    expect(await svc.getCanvasSeq(claude, ref)).toEqual({ seq: 0, archivedAt: null });

    const renamed = await svc.updateCanvas(OWNER, ref, { title: "Shop UI and flows" });
    expect(renamed).toMatchObject({ title: "Shop UI and flows", seq: 1, updatedBy: "owner", createdBy: "claude:shop" });
    // A new title moves the canvas seq and no element's: the lists show no unseen dot for it (8.18).
    expect(renamed.elementSeq).toBe(0);
    // No change means no write.
    expect((await svc.updateCanvas(OWNER, ref, { title: "Shop UI and flows" })).seq).toBe(1);
    await expect(svc.updateCanvas(OWNER, ref, { title: "  " })).rejects.toMatchObject({ status: 400 });

    await expect(svc.deleteCanvas(OWNER, ref)).rejects.toMatchObject({ status: 400, message: `Archive ${ref} before deleting it` });
    const archived = await svc.archiveCanvas(claude, ref);
    expect(archived.seq).toBe(2);
    expect(archived.archivedAt).toBeInstanceOf(Date);
    expect((await svc.archiveCanvas(claude, ref)).seq).toBe(2);

    // Archived: reads work, writes do not.
    const refused = { status: 400, code: "invalid", message: `${ref} is archived. Restore it to edit.`, extra: { rule: "archived" } };
    await expect(svc.applyOps(claude, ref, { ops: [{ op: "set", id: "n", kind: "note" }] })).rejects.toMatchObject(refused);
    await expect(svc.updateCanvas(OWNER, ref, { title: "x" })).rejects.toMatchObject(refused);
    await expect(svc.saveVersion(OWNER, ref, { label: "x" })).rejects.toMatchObject(refused);
    await expect(svc.replaceFrame(claude, ref, "f", { title: "F", elements: [] })).rejects.toMatchObject(refused);
    expect((await svc.getChanges(claude, ref, 0)).canvas.archivedAt).toBeInstanceOf(Date);
    expect(await svc.getOutline(claude, ref)).toContain(`${ref} "Shop UI and flows" seq 2`);
    expect(await svc.listCanvases(claude)).toEqual([]);
    expect((await svc.listCanvases(claude, { archivedOnly: true })).map((c) => c.ref)).toEqual([ref]);

    const restored = await svc.restoreCanvas(claude, ref);
    expect(restored).toMatchObject({ seq: 3, archivedAt: null });

    await svc.archiveCanvas(OWNER, ref);
    expect(await svc.deleteCanvas(OWNER, ref)).toEqual({ ref, deleted: true });
    await expect(svc.getCanvas(OWNER, ref)).rejects.toMatchObject({ status: 404, message: `Canvas ${ref} not found` });
    expect(await actions(ref)).toEqual(["created", "updated", "archived", "restored", "archived", "deleted"]);
  });

  it("needs a Space when a chat holds two, and hides other Spaces [1, 2]", async () => {
    const a = await makeSpace();
    const b = await makeSpace();
    const both: Access = { actor: "chat", spaces: [a.space.id, b.space.id] };
    await expect(svc.createCanvas(both, { title: "Shop UI changes" })).rejects.toMatchObject({
      status: 404,
      message: "Space not found: pass spaceId (or exactly one space key)",
    });
    const made = await svc.createCanvas(both, { title: "Shop UI changes", spaceId: b.space.id });
    await expect(svc.getCanvas(a.chat, made.ref)).rejects.toMatchObject({ status: 404, message: `Canvas ${made.ref} not found` });
    await expect(svc.getCanvas(a.chat, "CV-999999")).rejects.toMatchObject({ status: 404, message: "Canvas CV-999999 not found" });
    await expect(svc.getCanvas(a.chat, "nope")).rejects.toMatchObject({ status: 400 });
    expect((await svc.listCanvases(a.chat)).map((c) => c.ref)).toEqual([]);
  });

  it("returns the existing canvas to a chat that creates the same title [4, 139]", async () => {
    const { space, chat } = await makeSpace();
    const first = await svc.createCanvas(chat, { title: "Shop UI changes" });
    const again = await svc.createCanvas({ actor: "other-chat", spaces: chat.spaces }, { title: "  shop ui CHANGES" });
    expect(again).toMatchObject({ ref: first.ref, existing: true, createdBy: "chat" });
    // The owner may create a second one.
    const second = await svc.createCanvas(OWNER, { title: "Shop UI changes", spaceId: space.id });
    expect(second.ref).not.toBe(first.ref);
    expect(second.existing).toBeUndefined();
    // An archived canvas does not count.
    await svc.archiveCanvas(OWNER, first.ref);
    await svc.archiveCanvas(OWNER, second.ref);
    const third = await svc.createCanvas(chat, { title: "Shop UI changes" });
    expect(third.existing).toBeUndefined();
    expect((await svc.listActivity(OWNER, { entityRef: first.ref })).items.filter((a) => a.action === "created")).toHaveLength(1);
  });

  it("lets only the owner delete [136]", async () => {
    const { ref, claude } = await makeCanvas();
    await svc.archiveCanvas(claude, ref);
    await expect(svc.deleteCanvas(claude, ref)).rejects.toMatchObject({
      status: 403,
      code: "forbidden",
      message: "Only the owner can delete a canvas for good. Archive it instead.",
    });
    expect((await svc.getCanvas(OWNER, ref)).ref).toBe(ref);
  });

  it("stops at 200 canvases in a Space, on create and on restore [10, 137]", async () => {
    const { space } = await makeSpace();
    const archived = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Archived one" });
    await svc.archiveCanvas(OWNER, archived.ref);
    const db = await getDb();
    await db.insert(canvases).values(
      Array.from({ length: MAX_CANVASES_PER_SPACE }, (_, i) => ({ ref: `CV-9${String(i).padStart(4, "0")}`, spaceId: space.id, title: `Canvas ${i}`, createdBy: "owner", updatedBy: "owner" })),
    );
    const full = { status: 400, message: "This Space already has 200 canvases. Archive one first." };
    await expect(svc.createCanvas(OWNER, { spaceId: space.id, title: "One too many" })).rejects.toMatchObject(full);
    await expect(svc.restoreCanvas(OWNER, archived.ref)).rejects.toMatchObject(full);
    await svc.archiveCanvas(OWNER, "CV-90000");
    expect((await svc.restoreCanvas(OWNER, archived.ref)).archivedAt).toBeNull();
  });

  it("still deletes a version and revokes nothing by restoring, while archived [138]", async () => {
    const { ref } = await makeCanvas();
    await ops(OWNER, ref, [{ op: "set", id: "n1", kind: "note" }]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Before the redesign" });
    await svc.archiveCanvas(OWNER, ref);
    expect((await svc.listVersions(OWNER, ref)).map((x) => x.id)).toEqual([v.id]);
    expect(await svc.deleteVersion(OWNER, ref, v.id)).toEqual({ id: v.id, deleted: true });
    expect(await svc.listVersions(OWNER, ref)).toEqual([]);
  });

  it("deletes elements, versions and shares with the canvas", async () => {
    const { ref, space } = await makeCanvas();
    const asset = await insertAsset(space.id);
    await ops(OWNER, ref, [{ op: "set", id: "i", kind: "image", asset, alt: "Checkout page" }]);
    const v = await svc.saveVersion(OWNER, ref, { label: "Kept" });
    const row = await canvasRow(ref);
    const db = await getDb();
    // A link that pins the version, put straight into the table: share links belong to another build unit.
    await db.insert(canvasShares).values({ id: randomBase32(32), canvasId: row.id, mode: "view", frozen: true, versionId: v.id, createdBy: "owner" });

    await svc.archiveCanvas(OWNER, ref);
    cleanup.mockClear();
    await svc.deleteCanvas(OWNER, ref);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.calls[0][0]).toBe(space.id);
    expect(await db.select().from(canvasElements).where(eq(canvasElements.canvasId, row.id))).toEqual([]);
    expect(await db.select().from(canvasVersions).where(eq(canvasVersions.canvasId, row.id))).toEqual([]);
    expect(await db.select().from(canvasShares).where(eq(canvasShares.canvasId, row.id))).toEqual([]);
  });
});

describe("database errors", () => {
  it("turns a lock timeout into busy, and keeps a statement's parameters out of what is thrown", () => {
    expect(canvasDbError(Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" }), "CV-3")).toMatchObject({ code: "busy", status: 503, retryAfter: 1 });
    const failed = new DrizzleQueryError("insert into canvas_elements ...", ["secret note text"], Object.assign(new Error("boom"), { code: "22P05" }));
    const out = canvasDbError(failed, "CV-3") as Error & { code: string; status: number };
    expect(out).toMatchObject({ code: "internal", status: 500, message: "Internal error" });
    expect(JSON.stringify(out) + out.message + String(out.stack)).not.toContain("secret note text");
    const mine = new Invalid("x");
    expect(canvasDbError(mine, "CV-3")).toBe(mine);
    const bug = new TypeError("not a database error");
    expect(canvasDbError(bug, "CV-3")).toBe(bug);
  });

  it("logs only the code when a read fails, and throws no statement", async () => {
    const { ref, claude } = await makeCanvas();
    const failed = new DrizzleQueryError("select ... from canvases where ref = $1", ["secret parameter"], Object.assign(new Error("boom"), { code: "57014" }));
    const reads: Record<string, () => Promise<unknown>> = {
      listCanvases: () => svc.listCanvases(claude),
      getCanvas: () => svc.getCanvas(claude, ref, { include: "elements" }),
      getCanvasSeq: () => svc.getCanvasSeq(claude, ref),
      getElements: () => svc.getElements(claude, ref),
      getChanges: () => svc.getChanges(claude, ref, 0),
      getOutline: () => svc.getOutline(claude, ref),
      listVersions: () => svc.listVersions(claude, ref),
      getCanvasVersion: () => svc.getCanvasVersion(claude, ref, 1),
      listCanvasAssets: () => svc.listCanvasAssets(claude, ref),
      getCanvasAssetFile: () => svc.getCanvasAssetFile(claude, ref, 1),
      getImageStorage: () => svc.getImageStorage(claude),
      listShares: () => svc.listShares(OWNER, ref),
      addCanvasAsset: () => svc.addCanvasAsset(claude, ref, { svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>` }),
    };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = vi.spyOn(database, "getDb").mockRejectedValue(failed);
    try {
      for (const [name, read] of Object.entries(reads)) {
        const err = await read().then(
          () => null,
          (e: Error & { code?: string; status?: number }) => e,
        );
        expect(err, name).toMatchObject({ status: 500, code: "internal", message: "Internal error" });
        expect(String(err?.stack) + String(err?.cause), name).not.toContain("secret parameter");
      }
    } finally {
      broken.mockRestore();
    }
    const logged = log.mock.calls.flat().map(String);
    log.mockRestore();
    expect(logged).toHaveLength(Object.keys(reads).length);
    for (const line of logged) expect(line).toMatch(/^canvas [\w ()-]+: database error 57014$/);
  });
});

describe("listing and reading", () => {
  it("lists with counts, newest change first, and filters by words", async () => {
    const { space, chat } = await makeSpace();
    const a = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop UI changes", description: "Before and after" });
    const b = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Flows", description: "Checkout flow" });
    await ops(chat, a.ref, [{ op: "set", id: "f", kind: "frame", title: "F" }, { op: "set", id: "n", kind: "note", frame: "f" }, { op: "set", id: "loose", kind: "note" }]);
    const row = await canvasRow(a.ref);
    const db = await getDb();
    await db.insert(canvasShares).values([
      { id: randomBase32(32), canvasId: row.id, mode: "view", createdBy: "owner" },
      { id: randomBase32(32), canvasId: row.id, mode: "view", createdBy: "owner", revokedAt: new Date() },
      { id: randomBase32(32), canvasId: row.id, mode: "edit", createdBy: "owner", expiresAt: new Date(Date.now() - 1000) },
    ]);

    const list = await svc.listCanvases(chat);
    expect(list.map((c) => c.ref)).toEqual([a.ref, b.ref]);
    expect(list[0]).toMatchObject({ seq: 1, elementSeq: 1, frameCount: 1, elementCount: 3, activeLinks: 1, updatedBy: "chat", description: "Before and after" });
    expect(list[0]).not.toHaveProperty("frames");
    expect((await svc.listCanvases(chat, { q: "flow checkout" })).map((c) => c.ref)).toEqual([b.ref]);
    expect((await svc.listCanvases(chat, { q: a.ref.toLowerCase() })).map((c) => c.ref)).toEqual([a.ref]);

    const full = await svc.getCanvas(chat, a.ref);
    expect(full.frames).toMatchObject([{ id: "f", title: "F", layout: "column", task: null, x: 0, y: 0, elementCount: 1, createdBy: "chat", seq: 1 }]);
    expect(full.looseCount).toBe(1);
    expect(full.elements).toBeUndefined();
    const withElements = await svc.getCanvas(chat, a.ref, { include: "elements" });
    expect(withElements.elements?.map((e) => e.id).sort()).toEqual(["f", "loose", "n"]);
    expect(withElements.frames).toEqual(full.frames);
  });

  it("finds the canvases of a task, with the frames that hold it [141]", async () => {
    const { ref, claude, space } = await makeCanvas();
    const other = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Other" });
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    const asset = await insertAsset(space.id);
    await ops(claude, ref, [
      { op: "set", id: t.ref, kind: "frame" },
      { op: "set", id: "side", kind: "frame", title: "Side" },
      { op: "set", id: "cmp", kind: "compare", frame: "side", task: t.ref, before: { asset, alt: "Checkout before" }, after: { asset, alt: "Checkout after" } },
      { op: "set", id: "gone", kind: "frame", title: "Gone", task: t.ref },
    ]);
    await ops(claude, ref, [{ op: "remove", id: "gone" }]);
    const list = await svc.listCanvases(claude, { task: t.ref.toLowerCase() });
    expect(list.map((c) => [c.ref, c.frames])).toEqual([[ref, [t.ref, "side"]]]);
    expect(list.some((c) => c.ref === other.ref)).toBe(false);
    await expect(svc.listCanvases(claude, { task: "twelve" })).rejects.toMatchObject({ status: 400 });
    expect((await svc.getTask(claude, t.ref)).canvases).toEqual([
      { ref, title: expect.any(String), frame: t.ref },
      { ref, title: expect.any(String), frame: "side" },
    ]);
  });

  it("reads elements by frame, ids and kind, and names what is missing", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [
      { op: "set", id: "T-12", kind: "frame", title: "Checkout page", layout: "flow" },
      { op: "set", id: "a", kind: "shape", frame: "T-12" },
      { op: "set", id: "b", kind: "shape", frame: "T-12" },
      { op: "set", id: "a-b", kind: "connector", from: "a", to: "b" },
      { op: "set", id: "loose", kind: "note" },
    ]);
    const inFrame = await svc.getElements(claude, ref, { frame: "T-12" });
    expect(inFrame.seq).toBe(1);
    expect(inFrame.elements.map((e) => e.id)).toEqual(["T-12", "a", "b", "a-b"]);
    expect(inFrame.missing).toBeUndefined();
    expect((await svc.getElements(claude, ref, { frame: "none" })).elements.map((e) => e.id)).toEqual(["loose"]);
    expect((await svc.getElements(claude, ref, { kind: "shape" })).elements.map((e) => e.id)).toEqual(["a", "b"]);
    const some = await svc.getElements(claude, ref, { ids: "a,loose,nope", frame: ["t-12", "a"] });
    expect(some.elements).toEqual([]);
    expect(some.missing).toEqual(["t-12", "a", "nope"]);
    expect((await svc.getElements(claude, ref, { ids: ["a", "nope"] })).missing).toEqual(["nope"]);
    // A canvas holds at most 1,000 elements and 100 frames, so a longer list is refused before it becomes a query.
    const many = (n: number) => Array.from({ length: n }, (_, i) => `n${i}`);
    await expect(svc.getElements(claude, ref, { ids: many(1001) })).rejects.toMatchObject({ status: 400, message: "ids can hold at most 1,000 items." });
    await expect(svc.getElements(claude, ref, { frame: many(102) })).rejects.toMatchObject({ status: 400, message: "frame can hold at most 101 items." });
    await expect(svc.getOutline(claude, ref, { frame: many(102).join(",") })).rejects.toMatchObject({ status: 400, message: "frame can hold at most 101 items." });
    expect((await svc.getElements(claude, ref, { ids: many(1000) })).missing).toHaveLength(1000);
  });
});
