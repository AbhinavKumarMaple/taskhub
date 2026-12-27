import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import * as svc from ".";
import { getDb } from "../db";
import { canvasAssets, canvasShares, canvasVersions } from "../db/schema";
import type { Access } from "@/lib/types";
import * as assetsModule from "./canvas-assets";
import * as changesModule from "./canvas-changes";
import * as elementsModule from "./canvas-elements";
import * as framesModule from "./canvas-frames";
import * as outlineModule from "./canvas-outline";
import * as requestsModule from "./canvas-requests";
import * as sharesModule from "./canvas-shares";
import { canvasRow, liveById, ops, storedRows } from "./canvas-test-helpers";
import * as versionsModule from "./canvas-versions";
import * as canvasesModule from "./canvases";
import { makeSpace, OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

let salt = 0;
function png(): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(1440, 16);
  b.writeUInt32BE(900, 20);
  b.writeUInt32BE(++salt, 32);
  return b;
}

const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });
const image = (id: string, asset: number, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "image", asset, alt: "Checkout page", ...extra });

type World = Awaited<ReturnType<typeof build>>;
let w: World;

/** Space Alpha with a chat that holds its key, and Space Bravo with a canvas that has one of everything. */
async function build() {
  const A = await makeSpace("Alpha shop");
  const B = await makeSpace("Bravo shop");
  const chatA: Access = { actor: "claude:alpha", spaces: await svc.resolveKeys([A.space.key]) };
  const chatB: Access = { actor: "claude:bravo", spaces: await svc.resolveKeys([B.space.key]) };
  const nobody: Access = { actor: "claude:none", spaces: [] };

  const bTask = await svc.createTask(OWNER, { spaceId: B.space.id, title: "Zebra checkout page" });
  const bShot = await svc.addAttachment(OWNER, bTask.ref, { data: png(), filename: "before.png" });
  const b = await svc.createCanvas(OWNER, { spaceId: B.space.id, title: "Zebra UI changes", description: "Zebra crossing plans" });
  const asset = (await svc.addCanvasAsset(OWNER, b.ref, { data: png() })).asset;
  await ops(chatB, b.ref, [frame(bTask.ref), note("why", { frame: bTask.ref, text: "Zebra reasons" }), image("shot", asset, { frame: bTask.ref })]);
  const version = await svc.saveVersion(OWNER, b.ref, { label: "Zebra before" });
  const share = await svc.createShare(OWNER, b.ref, { mode: "edit", label: "Zebra review" });

  const aTask = await svc.createTask(chatA, { title: "Alpha checkout page" });
  const a = await svc.createCanvas(chatA, { title: "Alpha UI changes" });
  await ops(chatA, a.ref, [frame("flow"), note("mine", { frame: "flow" })]);
  return { A, B, chatA, chatB, nobody, a, b, aTask, bTask, bShot, asset, version, share };
}

beforeAll(async () => {
  w = await build();
});

/** Everything about Bravo's canvas that a write could change. */
async function fingerprint(ref: string) {
  const db = await getDb();
  const c = await canvasRow(ref);
  const rows = await storedRows(ref);
  return {
    canvas: { seq: c.seq, title: c.title, description: c.description, archivedAt: c.archivedAt, updatedBy: c.updatedBy },
    elements: [...rows.values()].map((r) => [r.id, r.seq, r.deletedAt === null]).sort(),
    versions: (await db.select({ id: canvasVersions.id, label: canvasVersions.label }).from(canvasVersions).where(eq(canvasVersions.canvasId, c.id))).sort((x, y) => x.id - y.id),
    shares: (await db.select({ id: canvasShares.id, label: canvasShares.label, revokedAt: canvasShares.revokedAt, expiresAt: canvasShares.expiresAt }).from(canvasShares).where(eq(canvasShares.canvasId, c.id))).sort((x, y) => (x.id < y.id ? -1 : 1)),
    assets: (await db.select({ id: canvasAssets.id }).from(canvasAssets).where(eq(canvasAssets.spaceId, c.spaceId))).length,
    activity: (await svc.listActivity(OWNER, { entityRef: ref })).items.length,
  };
}

/**
 * Every service function that takes an `Access` and a canvas ref, called the way a chat would call
 * it. A function added to a canvas service file must be listed here or in `NOT_BY_REF`, or the
 * last test of this file fails.
 */
const BY_REF: Record<string, (access: Access, ref: string) => Promise<unknown>> = {
  loadCanvas: async (a, r) => canvasesModule.loadCanvas(await getDb(), a, r),
  withCanvasWrite: (a, r) =>
    elementsModule.withCanvasWrite(a, r, new Date(), async () => {
      throw new Error("the write reached the canvas");
    }),
  getCanvas: (a, r) => svc.getCanvas(a, r, { include: "elements" }),
  getCanvasSeq: (a, r) => svc.getCanvasSeq(a, r),
  getOutline: (a, r) => svc.getOutline(a, r),
  getElements: (a, r) => svc.getElements(a, r, { frame: [w.bTask.ref] }),
  getChanges: (a, r) => svc.getChanges(a, r, 0),
  applyOps: (a, r) => svc.applyOps(a, r, { ops: [note("intruder")] }),
  replaceFrame: (a, r) => svc.replaceFrame(a, r, w.bTask.ref, { title: "Taken over", elements: [], force: true }),
  removeFrame: (a, r) => svc.removeFrame(a, r, w.bTask.ref, { force: true }),
  setCompare: (a, r) => svc.setCompare(a, r, { frame: w.bTask.ref, before: { asset: w.asset, alt: "Before" }, after: { asset: w.asset, alt: "After" } }),
  addCanvasAsset: (a, r) => svc.addCanvasAsset(a, r, { data: png() }),
  listCanvasAssets: (a, r) => svc.listCanvasAssets(a, r),
  getCanvasAssetFile: (a, r) => svc.getCanvasAssetFile(a, r, w.asset),
  saveVersion: (a, r) => svc.saveVersion(a, r, { label: "Intruder" }),
  listVersions: (a, r) => svc.listVersions(a, r),
  getCanvasVersion: (a, r) => svc.getCanvasVersion(a, r, w.version.id),
  getVersionOutline: (a, r) => svc.getVersionOutline(a, r, w.version.id),
  renameVersion: (a, r) => svc.renameVersion(a, r, w.version.id, { label: "Renamed" }),
  restoreVersion: (a, r) => svc.restoreVersion(a, r, w.version.id),
  deleteVersion: (a, r) => svc.deleteVersion(a, r, w.version.id),
  createShare: (a, r) => svc.createShare(a, r, { expiresIn: 3600 }),
  listShares: (a, r) => svc.listShares(a, r),
  updateShare: (a, r) => svc.updateShare(a, r, w.share.id, { label: "Mine now" }),
  revokeShare: (a, r) => svc.revokeShare(a, r, w.share.id, { removeImages: true }),
  purgeShareRequests: (a, r) => svc.purgeShareRequests(a, r, w.share.id),
  createRequest: (a, r) => svc.createRequest(a, r, { body: "Taken over", elements: [], idempotencyKey: "intruder-key-0001" }),
  listCanvasRequests: (a, r) => svc.listCanvasRequests(a, r),
  getRequestPulse: (a, r) => svc.getRequestPulse(a, r),
  updateCanvas: (a, r) => svc.updateCanvas(a, r, { title: "Taken over" }),
  archiveCanvas: (a, r) => svc.archiveCanvas(a, r),
  restoreCanvas: (a, r) => svc.restoreCanvas(a, r),
  deleteCanvas: (a, r) => svc.deleteCanvas(a, r),
};

/** Exported functions of the canvas service files that are not reached with an `Access` and a ref. */
const NOT_BY_REF: Record<string, readonly string[]> = {
  "scoped by the caller's Spaces, tested below": ["listCanvases", "createCanvas"],
  "scoped by the caller's Spaces, tested in canvas-folders.test.ts": ["listCanvasFolders", "renameCanvasFolder"],
  "sums over the whole store that name nothing, and a breakdown scoped by the caller's Spaces, tested in canvas-storage.test.ts": ["getImageStorage"],
  "owner only and scoped by the caller's Spaces, tested in canvas-storage.test.ts": ["removeUnusedImages"],
  "take a row or a transaction that a checked caller already holds": [
    "applyOpsTx",
    "runBatch",
    "Batch",
    "liveElements",
    "changesSince",
    "readOutline",
    "assetInfoFor",
    "takeVersionTx",
    "assertNamedRoom",
    "storeAssetTx",
    "purgeLinkRequestsTx",
    "countRead",
    "canvasTx",
    "canvasRead",
    "assertNotArchived",
  ],
  "take a Space id from server code only, never from a caller": ["cleanupOrphanAssets", "cleanupAfterWrite"],
  "take the result of resolveShare: one canvas, no Access": ["resolveShare", "shareSnapshot", "shareSeq", "heldShareSeq", "shareChanges", "shareAssetFile", "shareApplyOps", "shareUploadImage"],
  "take the result of resolveShare, tested in canvas-requests.test.ts": ["shareCreateRequest", "shareListRequests", "shareEditRequest", "shareCancelRequest", "shareRequestSnapshot"],
  "reached by a request ref, which answers 404 outside the caller's Spaces, tested in canvas-requests.test.ts": [
    "getRequest",
    "claimRequest",
    "setRequestStatus",
    "replyToRequest",
    "getRequestSnapshot",
    "editRequest",
    "approveRequest",
    "declineRequest",
    "cancelRequest",
  ],
  "scoped by the caller's Spaces, tested in canvas-requests.test.ts": ["listRequests", "listenForRequests", "offerRequestToHook", "ackHookOffer"],
  "touch no stored data": [
    "writerOf",
    "toElement",
    "canvasDbError",
    "prepareAsset",
    "etagMatches",
    "guestActor",
    "forgetShareMemory",
    "rememberDead",
    "linkUnavailable",
    "isActiveShare",
    "canAsk",
    "span",
    "windowOver",
    "waitSeconds",
    "buildOutline",
    "storedWarnings",
    "overlapWarning",
    "frameOverlapWarning",
    "clipWarning",
    "sliderWarning",
    "altWarnings",
    "duplicateConnectorWarning",
    "nearLimitWarning",
    "svgIds",
  ],
};

describe("a chat with the key of Space A, on a canvas of Space B [1]", () => {
  const notFound = (ref: string) => ({ status: 404, code: "not_found", message: `Canvas ${ref} not found` });

  it.each(Object.keys(BY_REF))("%s answers 404 and changes nothing", async (name) => {
    const before = await fingerprint(w.b.ref);
    for (const access of [w.chatA, w.nobody]) {
      await expect(BY_REF[name](access, w.b.ref), access.actor).rejects.toMatchObject(notFound(w.b.ref));
      // The ref is case-insensitive on input, and the answer stays the same.
      await expect(BY_REF[name](access, w.b.ref.toLowerCase()), access.actor).rejects.toMatchObject(notFound(w.b.ref));
    }
    expect(await fingerprint(w.b.ref)).toEqual(before);
  });

  it.each(Object.keys(BY_REF))("%s answers a canvas that does not exist the same way", async (name) => {
    for (const access of [w.chatA, OWNER]) await expect(BY_REF[name](access, "CV-999999"), access.actor).rejects.toMatchObject(notFound("CV-999999"));
  });

  it("gets the same 404 for an archived canvas of Space B, which only its owner could delete or restore", async () => {
    const extra = await svc.createCanvas(OWNER, { spaceId: w.B.space.id, title: "Zebra archive" });
    await svc.archiveCanvas(OWNER, extra.ref);
    for (const name of ["getCanvas", "restoreCanvas", "deleteCanvas", "listShares", "listVersions", "applyOps"])
      await expect(BY_REF[name](w.chatA, extra.ref), name).rejects.toMatchObject(notFound(extra.ref));
    expect((await canvasRow(extra.ref)).archivedAt).toBeInstanceOf(Date);
  });

  it("is not just a canvas that answers 404 to everyone: the chat of Space B gets through", async () => {
    const control = await svc.createCanvas(w.chatB, { title: "Zebra control" });
    const asset = (await svc.addCanvasAsset(w.chatB, control.ref, { data: png() })).asset;
    await ops(w.chatB, control.ref, [frame(w.bTask.ref), image("shot", asset, { frame: w.bTask.ref })]);
    const version = await svc.saveVersion(w.chatB, control.ref, { label: "Control" });
    const share = await svc.createShare(OWNER, control.ref, { mode: "edit" });
    const saved = w;
    w = { ...w, b: control, asset, version, share };
    try {
      const outcomes = new Map<string, string>();
      for (const name of Object.keys(BY_REF)) {
        if (name === "withCanvasWrite") {
          await expect(BY_REF[name](w.chatB, control.ref)).rejects.toThrow("the write reached the canvas");
          continue;
        }
        const err = await BY_REF[name](w.chatB, control.ref).then(
          () => null,
          (e: { code?: string; message: string }) => e,
        );
        expect(err?.message, name).not.toBe(`Canvas ${control.ref} not found`);
        outcomes.set(name, err ? String(err.code) : "ok");
      }
      // What a chat may do on a canvas of its own Space, and what stays with the owner.
      const ownerOnly = [
        "renameVersion",
        "restoreVersion",
        "deleteVersion",
        "listShares",
        "updateShare",
        "revokeShare",
        "purgeShareRequests",
        "createRequest",
        "listCanvasRequests",
        "getRequestPulse",
        "deleteCanvas",
      ];
      for (const [name, outcome] of outcomes) expect(outcome, name).toBe(ownerOnly.includes(name) ? "forbidden" : "ok");
    } finally {
      w = saved;
    }
  });

  it("cannot list, search or count the canvases of Space B", async () => {
    const mine = [w.a.ref];
    expect((await svc.listCanvases(w.chatA)).map((c) => c.ref)).toEqual(mine);
    expect((await svc.listCanvases(w.chatA, { includeArchived: true })).map((c) => c.ref)).toEqual(mine);
    expect(await svc.listCanvases(w.chatA, { spaces: [w.B.space.id] })).toEqual([]);
    expect(await svc.listCanvases(w.chatA, { q: "zebra", includeArchived: true })).toEqual([]);
    expect(await svc.listCanvases(w.chatA, { task: w.bTask.ref })).toEqual([]);
    expect(await svc.listCanvases(w.nobody, { includeArchived: true })).toEqual([]);
    // The owner, and the chat of Space B, do find them.
    expect((await svc.listCanvases(OWNER, { task: w.bTask.ref })).map((c) => c.ref)).toContain(w.b.ref);
    expect((await svc.listCanvases(w.chatB, { q: "zebra" })).map((c) => c.ref)).toContain(w.b.ref);

    for (const opts of [{}, { types: ["canvas" as const] }, { spaces: [w.B.space.id] }, { includeArchived: true }]) {
      expect(await svc.search(w.chatA, "zebra", opts)).toEqual([]);
      expect(await svc.search(w.chatA, w.b.ref, opts)).toEqual([]);
    }
    expect((await svc.search(w.chatA, "alpha", { types: ["canvas"] })).map((r) => r.ref)).toEqual(mine);
    expect((await svc.search(OWNER, "zebra", { types: ["canvas"] })).map((r) => r.ref)).toContain(w.b.ref);

    expect((await svc.getNavCounts(w.chatA)).canvases).toBe(1);
    expect((await svc.getNavCounts(w.chatA, { spaces: [w.B.space.id] })).canvases).toBe(0);
    expect((await svc.getNavCounts(w.nobody)).canvases).toBe(0);
    expect((await svc.getNavCounts(OWNER, { spaces: [w.B.space.id] })).canvases).toBeGreaterThanOrEqual(1);

    const seen = (await svc.listActivity(w.chatA, { limit: 200 })).items;
    expect(seen.filter((x) => x.entityRef === w.b.ref || x.summary.includes(w.b.ref) || /zebra/i.test(x.summary))).toEqual([]);
    expect((await svc.listActivity(w.chatA, { entityRef: w.b.ref })).items).toEqual([]);
    expect((await svc.getTask(w.chatA, w.aTask.ref)).canvases).toEqual([]);
  });

  it("cannot create a canvas in Space B", async () => {
    const before = (await svc.listCanvases(OWNER, { spaces: [w.B.space.id], includeArchived: true })).length;
    await expect(svc.createCanvas(w.chatA, { spaceId: w.B.space.id, title: "Planted" })).rejects.toMatchObject({ status: 404, code: "not_found" });
    await expect(svc.createCanvas(w.nobody, { title: "Planted" })).rejects.toMatchObject({ status: 404, code: "not_found" });
    // The same title as a canvas of Space B gives the chat a new canvas of its own, not that one.
    const own = await svc.createCanvas(w.chatA, { title: "Zebra UI changes" });
    expect(own.ref).not.toBe(w.b.ref);
    expect(own.space.id).toBe(w.A.space.id);
    expect(own).not.toHaveProperty("existing");
    await svc.archiveCanvas(w.chatA, own.ref);
    expect((await svc.listCanvases(OWNER, { spaces: [w.B.space.id], includeArchived: true })).length).toBe(before);
  });

  it("cannot pull anything of Space B onto its own canvas", async () => {
    const { chatA, a, asset, bTask, bShot } = w;
    const seq = (await canvasRow(a.ref)).seq;
    const assetMissing = { status: 400, code: "invalid", message: expect.stringContaining(`asset ${asset} not found`) };
    await expect(ops(chatA, a.ref, [image("stolen", asset)])).rejects.toMatchObject(assetMissing);
    await expect(svc.setCompare(chatA, a.ref, { frame: "flow", before: { asset, alt: "Before" }, after: { asset, alt: "After" } })).rejects.toMatchObject(assetMissing);
    await expect(svc.replaceFrame(chatA, a.ref, "flow", { elements: [{ id: "stolen", kind: "image", asset, alt: "Theirs" }] })).rejects.toMatchObject(assetMissing);
    await expect(svc.getCanvasAssetFile(chatA, a.ref, asset)).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect((await svc.listCanvasAssets(chatA, a.ref)).map((x) => x.asset)).not.toContain(asset);

    const taskMissing = { status: 400, code: "invalid", message: expect.stringContaining(`Task ${bTask.ref} not found in this Space`) };
    await expect(ops(chatA, a.ref, [frame("linked", { task: bTask.ref })])).rejects.toMatchObject(taskMissing);
    await expect(svc.setCompare(chatA, a.ref, { task: bTask.ref, before: { asset: 1, alt: "Before" }, after: { asset: 1, alt: "After" } })).rejects.toMatchObject(taskMissing);
    // The same answer as for a task that does not exist at all.
    await expect(ops(chatA, a.ref, [frame("linked", { task: "T-999999" })])).rejects.toMatchObject({ status: 400, message: expect.stringContaining("Task T-999999 not found in this Space") });
    // A frame keyed by a task ref of Space B is an ordinary frame: no link, and no title from that task.
    const untitled = await ops(chatA, a.ref, [{ op: "set", id: bTask.ref, kind: "frame" }]).catch((e: Error) => e.message);
    expect(untitled).toEqual(expect.stringContaining("title"));
    expect(untitled).not.toMatch(/zebra/i);
    await ops(chatA, a.ref, [frame(bTask.ref)]);
    const keyed = (await liveById(a.ref)).get(bTask.ref);
    expect(keyed).toMatchObject({ kind: "frame", title: bTask.ref });
    expect(keyed).not.toHaveProperty("task");
    expect((await svc.getTask(OWNER, bTask.ref)).canvases.map((c) => c.ref)).not.toContain(a.ref);

    const shotMissing = { status: 404, code: "not_found", message: `Attachment ${bShot.id} not found on ${bTask.ref}` };
    await expect(svc.addCanvasAsset(chatA, a.ref, { attachment: `${bTask.ref}/${bShot.id}` })).rejects.toMatchObject(shotMissing);
    // The owner cannot move a screenshot across Spaces by accident either.
    await expect(svc.addCanvasAsset(OWNER, a.ref, { attachment: `${bTask.ref}/${bShot.id}` })).rejects.toMatchObject(shotMissing);
    expect((await canvasRow(a.ref)).seq).toBe(seq + 1);
  });

  it("gains nothing from the id of a version or a link of Space B on its own canvas", async () => {
    const { chatA, a, version, share } = w;
    const versionMissing = { status: 404, code: "not_found", message: `Version ${version.id} not found on ${a.ref}` };
    await expect(svc.getCanvasVersion(chatA, a.ref, version.id)).rejects.toMatchObject(versionMissing);
    await expect(svc.getCanvasVersion(OWNER, a.ref, version.id)).rejects.toMatchObject(versionMissing);
    await expect(svc.restoreVersion(OWNER, a.ref, version.id)).rejects.toMatchObject(versionMissing);
    await expect(svc.deleteVersion(OWNER, a.ref, version.id)).rejects.toMatchObject(versionMissing);
    await expect(svc.createShare(OWNER, a.ref, { versionId: version.id })).rejects.toMatchObject(versionMissing);
    const linkMissing = { status: 404, code: "not_found", message: `Link not found on ${a.ref}` };
    await expect(svc.updateShare(OWNER, a.ref, share.id, { label: "x" })).rejects.toMatchObject(linkMissing);
    await expect(svc.revokeShare(OWNER, a.ref, share.id)).rejects.toMatchObject(linkMissing);
    // A chat is stopped before the look-up, so it learns nothing about share ids.
    await expect(svc.updateShare(chatA, a.ref, share.id, { label: "x" })).rejects.toMatchObject({ status: 403 });
    await expect(svc.revokeShare(chatA, a.ref, share.id)).rejects.toMatchObject({ status: 403 });
    expect((await svc.listShares(OWNER, w.b.ref)).find((s) => s.id === share.id)).toMatchObject({ status: "active", label: "Zebra review" });
  });

  it("holds both Spaces only with both keys", async () => {
    const both: Access = { actor: "claude:both", spaces: await svc.resolveKeys([w.A.space.key, w.B.space.key]) };
    expect((await svc.listCanvases(both)).map((c) => c.ref).sort()).toEqual(expect.arrayContaining([w.a.ref, w.b.ref]));
    expect((await svc.getCanvas(both, w.b.ref)).ref).toBe(w.b.ref);
    expect(await svc.resolveKeys(["sk_" + "a".repeat(32)])).toEqual([]);
  });
});

describe("a chat on a canvas of its own Space [94, 136]", () => {
  const OWNER_ONLY = { status: 403, code: "forbidden" };

  it("cannot delete the canvas, restore, rename or delete a version, or list, change or revoke links", async () => {
    const { chatB, b, version, share } = w;
    const before = await fingerprint(b.ref);
    await expect(svc.deleteCanvas(chatB, b.ref)).rejects.toMatchObject({ ...OWNER_ONLY, message: "Only the owner can delete a canvas for good. Archive it instead." });
    for (const name of ["restoreVersion", "renameVersion", "deleteVersion", "listShares", "updateShare", "revokeShare", "purgeShareRequests", "listCanvasRequests", "getRequestPulse"])
      await expect(BY_REF[name](chatB, b.ref), name).rejects.toMatchObject({ ...OWNER_ONLY, message: "Only the owner can do this" });
    // The same on a share or version id that is not there: the role is judged before the id.
    await expect(svc.revokeShare(chatB, b.ref, "a".repeat(32))).rejects.toMatchObject(OWNER_ONLY);
    await expect(svc.restoreVersion(chatB, b.ref, 999_999)).rejects.toMatchObject(OWNER_ONLY);
    expect(await fingerprint(b.ref)).toEqual(before);
    expect(version.label).toBe("Zebra before");
    expect((await svc.listShares(OWNER, b.ref)).map((s) => s.id)).toEqual([share.id]);

    // An archived canvas stays the owner's to delete.
    const old = await svc.createCanvas(chatB, { title: "Zebra old" });
    await svc.archiveCanvas(chatB, old.ref);
    await expect(svc.deleteCanvas(chatB, old.ref)).rejects.toMatchObject(OWNER_ONLY);
    expect(await svc.deleteCanvas(OWNER, old.ref)).toEqual({ ref: old.ref, deleted: true });
  });

  it("can make only a short view link, and reads no link it did not make", async () => {
    const { chatB, b } = w;
    await expect(svc.createShare(chatB, b.ref, { mode: "edit", expiresIn: 3600 })).rejects.toMatchObject(OWNER_ONLY);
    await expect(svc.createShare(chatB, b.ref, {})).rejects.toMatchObject(OWNER_ONLY);
    await expect(svc.createShare(chatB, b.ref, { freeze: true, expiresIn: 3600 })).rejects.toMatchObject(OWNER_ONLY);
    const own = await svc.createShare(chatB, b.ref, { expiresIn: 3600 });
    expect(own).toMatchObject({ mode: "view", frozen: false, createdBy: "claude:bravo" });
    // Its second call returns its own link, never the owner's edit link.
    const again = await svc.createShare(chatB, b.ref, { expiresIn: 3600 });
    expect(again).toMatchObject({ id: own.id, existing: true });
    expect(again.id).not.toBe(w.share.id);
    await svc.revokeShare(OWNER, b.ref, own.id);
  });
});

describe("the list of canvas functions", () => {
  it("names every exported function of the canvas service files", () => {
    const modules = [canvasesModule, elementsModule, changesModule, framesModule, outlineModule, versionsModule, assetsModule, sharesModule, requestsModule];
    const exported = modules.flatMap((m) => Object.entries(m).filter(([, v]) => typeof v === "function").map(([k]) => k)).sort();
    const listed = [...Object.keys(BY_REF), ...Object.values(NOT_BY_REF).flat()].sort();
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed).toEqual(exported);
  });
});
