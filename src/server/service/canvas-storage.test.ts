import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as svc from ".";
import { getDb } from "../db";
import { attachments, canvasAssets, tasks } from "../db/schema";
import { MAX_TOTAL_ATTACHMENT_BYTES } from "@/lib/canvas/limits";
import { canvasLine } from "../mcp/format";
import { canvasImageUsage } from "./canvas-storage";
import { makeCanvas, ops } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

const HOUR = 3_600_000;
let salt = 0;

/** An asset row that claims `size` bytes. `hoursOld` moves its last touch into the past, so the cleanup may take it. */
async function asset(spaceId: string, size: number, o: { hoursOld?: number } = {}): Promise<number> {
  const data = Buffer.from(`storage ${++salt}`);
  const [row] = await (await getDb())
    .insert(canvasAssets)
    .values({
      spaceId,
      sha256: createHash("sha256").update(data).digest("hex"),
      contentType: "image/png",
      size,
      width: 800,
      height: 600,
      filename: `shot-${salt}.png`,
      data,
      createdBy: "owner",
      touchedAt: new Date(Date.now() - (o.hoursOld ?? 0) * HOUR),
    })
    .returning({ id: canvasAssets.id });
  return row.id;
}

async function screenshot(taskRef: string, size: number): Promise<void> {
  const db = await getDb();
  const [task] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.ref, taskRef));
  await db.insert(attachments).values({ taskId: task.id, filename: "shot.png", contentType: "image/png", size, actor: "owner", data: Buffer.from("x") });
}

const image = (id: string, assetId: number) => ({ op: "set", id, kind: "image", asset: assetId, alt: "Checkout page with the Pay button" });
const compare = (id: string, before: number, after: number) => ({
  op: "set",
  id,
  kind: "compare",
  before: { asset: before, alt: "Checkout page before" },
  after: { asset: after, alt: "Checkout page after" },
});

const figures = (s: { attachmentBytes: number; canvasAssetBytes: number; unusedBytes: number; unusedCount: number; imageCount: number }) => ({
  attachmentBytes: s.attachmentBytes,
  canvasAssetBytes: s.canvasAssetBytes,
  unusedBytes: s.unusedBytes,
  unusedCount: s.unusedCount,
  imageCount: s.imageCount,
});

describe("what one canvas uses", () => {
  it("counts each image once, whatever uses it, in the list and on the canvas", async () => {
    const { ref, space, chat } = await makeCanvas();
    const [a, b, c] = [await asset(space.id, 1000), await asset(space.id, 2000), await asset(space.id, 4000)];
    expect(await svc.getCanvas(chat, ref)).toMatchObject({ imageBytes: 0, imageCount: 0 });

    // `a` is on the canvas twice and inside a comparison: it still counts once.
    await ops(chat, ref, [image("one", a), image("two", a), compare("cmp", a, b)]);
    expect(await svc.getCanvas(chat, ref)).toMatchObject({ imageBytes: 3000, imageCount: 2 });
    const [listed] = await svc.listCanvases(chat, { q: ref });
    expect(listed).toMatchObject({ ref, imageBytes: 3000, imageCount: 2 });

    // A removed element no longer counts, though its tombstone keeps the image stored.
    await ops(chat, ref, [image("three", c), { op: "remove", id: "cmp" }]);
    expect(await svc.getCanvas(chat, ref)).toMatchObject({ imageBytes: 5000, imageCount: 2 });
  });

  it("counts an image on every canvas that uses it, and once in what the Space stores", async () => {
    const { ref, space, chat } = await makeCanvas();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Second sheet" });
    const empty = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Empty sheet" });
    const [shared, own] = [await asset(space.id, 5000), await asset(space.id, 700)];
    await ops(chat, ref, [image("shared", shared)]);
    await ops(chat, second.ref, [image("shared", shared), image("own", own)]);

    const list = await svc.listCanvases(chat);
    const sizes = Object.fromEntries(list.map((c) => [c.ref, [c.imageBytes, c.imageCount]]));
    expect(sizes).toEqual({ [ref]: [5000, 1], [second.ref]: [5700, 2], [empty.ref]: [0, 0] });

    const storage = await svc.getImageStorage(chat);
    expect(storage.spaces).toHaveLength(1);
    expect(storage.spaces[0]).toMatchObject({ space: { id: space.id }, canvasAssetBytes: 5700, imageCount: 2, unusedBytes: 0, unusedCount: 0 });
    // The rows add up to more than the Space stores.
    expect(list.reduce((n, c) => n + c.imageBytes, 0)).toBeGreaterThan(storage.spaces[0].canvasAssetBytes);
  });

  it("reads a whole list in one query and leaves out what names nothing", async () => {
    const { ref, space, chat, canvas } = await makeCanvas();
    const other = await makeCanvas();
    const theirs = await asset(other.space.id, 9000);
    const mine = await asset(space.id, 1200);
    await ops(chat, ref, [image("mine", mine)]);
    await ops(other.chat, other.ref, [image("theirs", theirs)]);
    // An element that names an image of another Space, as no write through the service can: it counts nothing.
    await (await getDb()).execute(sql`update canvas_elements set props = jsonb_set(props, '{asset}', ${String(mine)}::jsonb) where canvas_id = ${other.canvas.id}`);
    const usage = await canvasImageUsage(await getDb(), [canvas.id, other.canvas.id, 2_000_000_000]);
    expect([...usage]).toEqual([[canvas.id, { imageBytes: 1200, imageCount: 1 }]]);
    expect(await canvasImageUsage(await getDb(), [])).toEqual(new Map());
  });

  it("names the images on a canvas_list line only when there are some", async () => {
    const { ref, space, chat } = await makeCanvas();
    const [before] = await svc.listCanvases(chat, { q: ref });
    expect(canvasLine(before)).not.toContain("image");
    await ops(chat, ref, [image("shot", await asset(space.id, 3 * 1_048_576))]);
    const [after] = await svc.listCanvases(chat, { q: ref });
    expect(canvasLine(after)).toContain("1 image (3.0 MB), seq");
  });
});

describe("the storage report", () => {
  it("gives the true stored total and a breakdown for the caller's Spaces only", async () => {
    const shop = await makeCanvas();
    const blog = await makeCanvas();
    const before = await svc.getImageStorage(OWNER);

    const used = await asset(shop.space.id, 10_000);
    await asset(shop.space.id, 2_500);
    await asset(blog.space.id, 40_000);
    await ops(shop.chat, shop.ref, [image("used", used)]);
    const task = await svc.createTask(shop.chat, { spaceId: shop.space.id, title: "Checkout page" });
    await screenshot(task.ref, 300);

    const forShop = await svc.getImageStorage(shop.chat);
    expect(forShop.limitBytes).toBe(MAX_TOTAL_ATTACHMENT_BYTES);
    expect(forShop.spaces.map((s) => s.space.id)).toEqual([shop.space.id]);
    expect(forShop.spaces[0]).toMatchObject({
      attachmentBytes: 300,
      attachmentCount: 1,
      canvasAssetBytes: 12_500,
      imageCount: 2,
      unusedBytes: 2_500,
      unusedCount: 1,
      linkAssetBytes: 0,
    });
    // The total is the whole store, whoever asks: the cap covers it.
    expect(figures(forShop)).toEqual({
      attachmentBytes: before.attachmentBytes + 300,
      canvasAssetBytes: before.canvasAssetBytes + 52_500,
      unusedBytes: before.unusedBytes + 42_500,
      unusedCount: before.unusedCount + 2,
      imageCount: before.imageCount + 3,
    });
    expect(figures(await svc.getImageStorage(OWNER))).toEqual(figures(forShop));

    const forBlog = await svc.getImageStorage(blog.chat);
    expect(forBlog.spaces).toHaveLength(1);
    expect(forBlog.spaces[0]).toMatchObject({ space: { id: blog.space.id }, canvasAssetBytes: 40_000, unusedBytes: 40_000, attachmentBytes: 0 });
    // A caller with no Space gets the sums and no Space.
    expect((await svc.getImageStorage({ actor: "nobody", spaces: [] })).spaces).toEqual([]);
    // The owner sees both, and the breakdown adds up to no more than the total.
    const all = await svc.getImageStorage(OWNER);
    const ids = all.spaces.map((s) => s.space.id);
    expect(ids).toEqual(expect.arrayContaining([shop.space.id, blog.space.id]));
    expect(all.spaces.reduce((n, s) => n + s.canvasAssetBytes, 0)).toBeLessThanOrEqual(all.canvasAssetBytes);
  });

  it("leaves an archived Space out of the breakdown and keeps it in the total", async () => {
    const { space } = await makeCanvas();
    await asset(space.id, 7_000);
    const before = await svc.getImageStorage(OWNER);
    expect(before.spaces.some((s) => s.space.id === space.id)).toBe(true);
    await svc.archiveSpace(OWNER, space.id);
    const after = await svc.getImageStorage(OWNER);
    expect(after.spaces.some((s) => s.space.id === space.id)).toBe(false);
    expect(after.canvasAssetBytes).toBe(before.canvasAssetBytes);
  });
});

describe("remove unused images", () => {
  it("removes what nothing can bring back, in the caller's Spaces only, and says how much", async () => {
    const shop = await makeCanvas();
    const blog = await makeCanvas();
    const used = await asset(shop.space.id, 1_000, { hoursOld: 48 });
    const fresh = await asset(shop.space.id, 2_000);
    const old = await asset(shop.space.id, 4_000, { hoursOld: 48 });
    const kept = await asset(shop.space.id, 8_000, { hoursOld: 48 });
    const theirs = await asset(blog.space.id, 16_000, { hoursOld: 48 });
    // `kept` was on the canvas and was removed: its tombstone can still bring it back.
    await ops(shop.chat, shop.ref, [image("used", used), image("kept", kept)]);
    await ops(shop.chat, shop.ref, [{ op: "remove", id: "kept" }]);

    const focused = { actor: "owner", spaces: [shop.space.id], owner: true };
    // Three images are on no canvas. One of them can go: `fresh` is too new and `kept` can come back.
    // The page shows both figures, so its button never promises more than it does.
    const before = (await svc.getImageStorage(focused)).spaces[0];
    expect(before).toMatchObject({ unusedBytes: 14_000, unusedCount: 3, removableBytes: 4_000, removableCount: 1 });
    expect(await svc.removeUnusedImages(focused)).toEqual({ removed: before.removableCount, bytes: before.removableBytes });

    const left = async (id: number) => (await (await getDb()).select({ id: canvasAssets.id }).from(canvasAssets).where(eq(canvasAssets.id, id))).length === 1;
    expect([await left(used), await left(fresh), await left(old), await left(kept), await left(theirs)]).toEqual([true, true, false, true, true]);
    expect((await svc.getImageStorage(focused)).spaces[0]).toMatchObject({ unusedBytes: 10_000, unusedCount: 2, removableBytes: 0, removableCount: 0 });
    // A day later the new one can go too. The one a removed element can bring back still cannot.
    const tomorrow = new Date(Date.now() + 25 * 3_600_000);
    expect((await svc.getImageStorage(focused, { now: tomorrow })).spaces[0]).toMatchObject({ unusedBytes: 10_000, unusedCount: 2, removableBytes: 2_000, removableCount: 1 });
    expect(await svc.removeUnusedImages(focused, {}, tomorrow)).toEqual({ removed: 1, bytes: 2_000 });
    // Again: nothing more to take.
    expect(await svc.removeUnusedImages(focused)).toEqual({ removed: 0, bytes: 0 });
    // A Space the caller does not hold is not touched, even when named.
    expect(await svc.removeUnusedImages(focused, { spaces: [blog.space.id] })).toEqual({ removed: 0, bytes: 0 });
    expect(await left(theirs)).toBe(true);
  });

  it("counts an image only a saved version holds as unused and not as removable, for as long as the version exists", async () => {
    const shop = await makeCanvas();
    const pic = await asset(shop.space.id, 88_000, { hoursOld: 48 });
    await ops(shop.chat, shop.ref, [image("pic", pic)]);
    await svc.saveVersion(OWNER, shop.ref, { label: "With the picture" });
    await ops(shop.chat, shop.ref, [{ op: "remove", id: "pic" }]);
    // The tombstone is purged in time. The version then still names the image.
    await (await getDb()).execute(sql`delete from canvas_elements where id = 'pic' and deleted_at is not null`);
    const focused = { actor: "owner", spaces: [shop.space.id], owner: true };
    expect((await svc.getImageStorage(focused)).spaces[0]).toMatchObject({ unusedBytes: 88_000, unusedCount: 1, removableBytes: 0, removableCount: 0 });
    expect(await svc.removeUnusedImages(focused)).toEqual({ removed: 0, bytes: 0 });
  });

  it("is for the owner", async () => {
    const { chat } = await makeCanvas();
    await expect(svc.removeUnusedImages(chat)).rejects.toMatchObject({ status: 403 });
  });
});
