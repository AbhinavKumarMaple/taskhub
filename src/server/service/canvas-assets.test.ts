import { createHash } from "node:crypto";
import { and, eq, gt, isNotNull, sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as svc from ".";
import { getDb, type Tx } from "../db";
import { attachments, canvasAssets, canvasElements, canvases, canvasShares, tasks } from "../db/schema";
import {
  GUEST_MAX_ASSET_BYTES,
  GUEST_STORAGE_CEILING,
  MAX_ATTACHMENT_BYTES,
  MAX_SVG_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from "@/lib/canvas/limits";
import { cleanName } from "./attachments";
import { cleanupOrphanAssets, etagMatches, prepareAsset, storeAssetTx } from "./canvas-assets";
import { makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { randomBase32, withTx } from "./context";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

const HOUR = 3_600_000;
const STORAGE_FULL = "Image storage is full (300 MB across task screenshots and canvas images). Delete old screenshots or unused canvas images first.";
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

let salt = 0;
/** A file that starts like a PNG of the given size. `bytes` pads it; every call gives other bytes. */
function png(width = 1440, height = 900, bytes = 64): Buffer {
  const b = Buffer.alloc(Math.max(bytes, 40));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.writeUInt32BE(++salt, 32);
  return b;
}

function jpeg(width: number, height: number): Buffer {
  const b = Buffer.alloc(48);
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).copy(b);
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]).copy(b, 20);
  b.writeUInt16BE(height, 25);
  b.writeUInt16BE(width, 27);
  b.writeUInt32BE(++salt, 40);
  return b;
}

function gif(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  b.write("GIF89a", "latin1");
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  b.writeUInt32BE(++salt, 16);
  return b;
}

function webp(width: number, height: number): Buffer {
  const b = Buffer.alloc(40);
  b.write("RIFF", 0, "latin1");
  b.write("WEBPVP8X", 8, "latin1");
  b.writeUIntLE(width - 1, 24, 3);
  b.writeUIntLE(height - 1, 27, 3);
  b.writeUInt32BE(++salt, 32);
  return b;
}

const svgText = (body = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><!-- ${++salt} -->${body}</svg>`;

async function assetRow(id: number) {
  const [row] = await (await getDb()).select().from(canvasAssets).where(eq(canvasAssets.id, id));
  return row;
}

/** Moves an asset's `touched_at` into the past. */
async function age(id: number, hours: number, from = new Date()) {
  await (await getDb())
    .update(canvasAssets)
    .set({ touchedAt: new Date(from.getTime() - hours * HOUR) })
    .where(eq(canvasAssets.id, id));
}

const image = (id: string, asset: number, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "image", asset, alt: "Checkout page with the Pay button", ...extra });

/** A row that claims `size` bytes without holding them, to fill the store. */
async function fakeAsset(spaceId: string, size: number, o: { hoursOld?: number; shareId?: string } = {}): Promise<number> {
  const data = Buffer.from(`filler ${++salt}`);
  const [row] = await (await getDb())
    .insert(canvasAssets)
    .values({
      spaceId,
      sha256: sha(data),
      contentType: "image/png",
      size,
      filename: "filler.png",
      data,
      createdBy: "owner",
      touchedAt: new Date(Date.now() - (o.hoursOld ?? 0) * HOUR),
      shareId: o.shareId ?? null,
    })
    .returning({ id: canvasAssets.id });
  return row.id;
}

async function fakeAttachment(taskRef: string, size: number): Promise<void> {
  const db = await getDb();
  const [task] = await db.select({ id: tasks.id }).from(tasks).where(eq(tasks.ref, taskRef));
  await db.insert(attachments).values({ taskId: task.id, filename: "filler.png", contentType: "image/png", size, actor: "owner", data: Buffer.from("x") });
}

const BIG = 10 * 1024 * 1024;
/** Removes the filler rows, so one test's full store is not the next test's. */
async function emptyFillers() {
  const db = await getDb();
  await db.delete(canvasAssets).where(gt(canvasAssets.size, BIG));
  await db.delete(attachments).where(gt(attachments.size, BIG));
}

const usedBytes = async () => {
  const s = await svc.getImageStorage(OWNER);
  return s.attachmentBytes + s.canvasAssetBytes;
};

describe("prepareAsset", () => {
  it("takes the type from the bytes and reads the size [70]", () => {
    expect(prepareAsset(png(1440, 900), { filename: "after.png" })).toMatchObject({ contentType: "image/png", width: 1440, height: 900, size: 64, filename: "after.png" });
    expect(prepareAsset(jpeg(800, 600), { filename: "shot" })).toMatchObject({ contentType: "image/jpeg", width: 800, height: 600, filename: "shot.jpg" });
    expect(prepareAsset(gif(32, 16))).toMatchObject({ contentType: "image/gif", width: 32, height: 16 });
    expect(prepareAsset(webp(1280, 720))).toMatchObject({ contentType: "image/webp", width: 1280, height: 720 });
    // The name says PNG, the bytes say JPEG: the bytes win, and the extension follows them.
    expect(prepareAsset(jpeg(10, 10), { filename: "shot.png" })).toMatchObject({ contentType: "image/jpeg", filename: "shot.jpg" });
    const file = png();
    expect(prepareAsset(file).sha256).toBe(sha(file));
  });

  it("refuses bytes that are not an image, whatever the name says [70]", () => {
    const pdf = Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n");
    expect(() => prepareAsset(pdf, { filename: "shot.png" })).toThrow("Only PNG, JPEG, GIF, WebP or SVG images can be added to a canvas");
    expect(() => prepareAsset(Buffer.from("<html><svg/></html>"), { filename: "x.svg" })).toThrow("Only PNG, JPEG, GIF, WebP or SVG images");
    expect(() => prepareAsset(Buffer.from([0xff, 0xfe, 0x3c, 0x00]))).toThrow("Only PNG, JPEG, GIF, WebP or SVG images");
  });

  it("refuses an empty file", () => {
    expect(() => prepareAsset(new Uint8Array())).toThrow("The file is empty");
  });

  it("refuses a raster image over 3 MB and says how to shrink it [71]", () => {
    const big = png(1440, 900, Math.round(3.4 * 1024 * 1024));
    expect(() => prepareAsset(big)).toThrow(
      "The image is 3.4 MB; the limit is 3 MB. Save it as WebP or JPEG (on macOS: sips -s format jpeg -s formatOptions 80 in.png --out out.jpg) or crop it.",
    );
    expect(() => prepareAsset(png(10, 10, MAX_ATTACHMENT_BYTES + 1))).toThrow("The image is 3.1 MB; the limit is 3 MB.");
    expect(prepareAsset(png(10, 10, MAX_ATTACHMENT_BYTES)).size).toBe(MAX_ATTACHMENT_BYTES);
  });

  it("refuses an SVG over 200 KB", () => {
    const big = svgText(`<desc>${"a".repeat(310 * 1024 - 100)}</desc>`);
    expect(() => prepareAsset(Buffer.from(big))).toThrow(/^The SVG is 310 KB; the limit is 200 KB\.$/);
    expect(() => prepareAsset(Buffer.from(svgText(`<desc>${"a".repeat(MAX_SVG_BYTES)}</desc>`)))).toThrow("the limit is 200 KB.");
  });

  it("refuses a side over 10,000 px", () => {
    expect(() => prepareAsset(png(1440, 12000))).toThrow(
      "The image is 1440 x 12000 px; the limit is 10000 px a side. Capture at DPR 1 or crop to the changed area.",
    );
    expect(() => prepareAsset(png(10001, 10))).toThrow("the limit is 10000 px a side");
    expect(() => prepareAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="10"/>'))).toThrow("the limit is 10000 px a side");
  });

  it("refuses more than 40 megapixels, even in a small file [175]", () => {
    expect(() => prepareAsset(png(9000, 9000, 200 * 1024))).toThrow("The image is 9000 x 9000 px (81 MP); the limit is 40 MP.");
    expect(prepareAsset(png(8000, 5000))).toMatchObject({ width: 8000, height: 5000 });
  });

  it("stores an unreadable size as unknown for the owner and for chats", () => {
    const cut = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, ++salt]);
    expect(prepareAsset(cut)).toMatchObject({ contentType: "image/png", width: null, height: null });
    expect(prepareAsset(png(0, 900))).toMatchObject({ width: null, height: null });
    expect(prepareAsset(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"/>'))).toMatchObject({
      contentType: "image/svg+xml",
      width: null,
      height: null,
    });
  });

  it("checks an SVG and reads its size from the viewBox", () => {
    expect(prepareAsset(Buffer.from(svgText('<rect width="120" height="40" rx="8"/>')), { filename: "logo" })).toMatchObject({
      contentType: "image/svg+xml",
      width: 120,
      height: 40,
      filename: "logo.svg",
    });
    expect(() => prepareAsset(Buffer.from(svgText("<script>alert(1)</script>")))).toThrow("SVG rejected: <script> is not allowed (line 1)");
    // A file with a DOCTYPE is recognised as SVG, so the answer names the DOCTYPE.
    expect(() => prepareAsset(Buffer.from(`<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "a" "b">\n${svgText()}`))).toThrow("SVG rejected: <!DOCTYPE is not allowed (line 2)");
  });

  it("names the file after its hash when it came without a name", () => {
    const file = webp(10, 10);
    expect(prepareAsset(file).filename).toBe(`image-${sha(file).slice(0, 8)}.webp`);
    expect(prepareAsset(file, { filename: "///" }).filename).toBe("___.webp");
    expect(prepareAsset(file, { filename: "\u202e\u0000" }).filename).toBe(`image-${sha(file).slice(0, 8)}.webp`);
  });

  describe("through a share link", () => {
    it("allows 1 MB and 16 megapixels", () => {
      expect(prepareAsset(png(4000, 4000, GUEST_MAX_ASSET_BYTES), { guest: true })).toMatchObject({ width: 4000, height: 4000 });
      const big = png(100, 100, Math.round(1.6 * 1024 * 1024));
      expect(() => prepareAsset(big, { guest: true })).toThrow(/^The image is 1\.6 MB; the limit on this link is 1 MB\.$/);
      expect(() => prepareAsset(png(5000, 4000), { guest: true })).toThrow("The image is 5000 x 4000 px (20 MP); the limit is 16 MP.");
      expect(() => prepareAsset(png(10001, 1), { guest: true })).toThrow("the limit is 10000 px a side");
    });

    it("refuses SVG", () => {
      expect(() => prepareAsset(Buffer.from(svgText()), { guest: true })).toThrow("SVG cannot be uploaded through a share link");
      expect(() => prepareAsset(Buffer.from("plain text"), { guest: true })).toThrow("Only PNG, JPEG, GIF or WebP images can be uploaded through a share link");
    });

    it("refuses an image whose size cannot be read", () => {
      const cut = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
      expect(() => prepareAsset(cut, { guest: true })).toThrow("The image size could not be read. Save it again as PNG, JPEG or WebP.");
      expect(() => prepareAsset(png(0, 0), { guest: true })).toThrow("The image size could not be read.");
    });
  });
});

describe("cleanName", () => {
  it("knows the SVG type and its extension", () => {
    expect(cleanName("logo.svg", "image/svg+xml", "image-9f2c1a7b")).toBe("logo.svg");
    expect(cleanName("logo", "image/svg+xml", "image-9f2c1a7b")).toBe("logo.svg");
    expect(cleanName("logo.SVG", "image/png", "image-9f2c1a7b")).toBe("logo.png");
    expect(cleanName("shot.jpeg", "image/svg+xml", "image-9f2c1a7b")).toBe("shot.svg");
  });

  it("falls back to the given base", () => {
    expect(cleanName(undefined, "image/webp", "image-9f2c1a7b")).toBe("image-9f2c1a7b.webp");
    expect(cleanName("  ", "image/svg+xml", "image-9f2c1a7b")).toBe("image-9f2c1a7b.svg");
    expect(cleanName("", "image/png", "screenshot-T-12")).toBe("screenshot-T-12.png");
  });

  it("drops path separators and anything that is not plain", () => {
    expect(cleanName("../../etc/passwd.png", "image/png", "x")).toBe(".._.._etc_passwd.png");
    expect(cleanName('a"b\r\nc.png', "image/png", "x")).toBe("abc.png");
  });
});

describe("addCanvasAsset", () => {
  it("stores an image and returns the asset", async () => {
    const { ref, space, claude } = await makeCanvas();
    const file = webp(1440, 900);
    const a = await svc.addCanvasAsset(claude, ref, { data: file, filename: "checkout-after.webp" });
    expect(a).toEqual({
      asset: a.asset,
      contentType: "image/webp",
      size: file.length,
      width: 1440,
      height: 900,
      filename: "checkout-after.webp",
      sha256: sha(file),
      reused: false,
      url: `/api/v1/canvases/${ref}/assets/${a.asset}`,
    });
    const row = await assetRow(a.asset);
    expect(row).toMatchObject({ spaceId: space.id, createdBy: "claude:shop", shareId: null });
    expect(Buffer.compare(row.data, file)).toBe(0);
    // An upload writes no activity row (5.15).
    const activity = await svc.listActivity(OWNER, { entityRef: ref });
    expect(activity.items.map((x) => x.action)).toEqual(["created"]);
  });

  it("takes SVG as text, checks it, and names what is wrong", async () => {
    const { ref, claude } = await makeCanvas();
    const text = svgText('<rect width="120" height="40" rx="8"/>');
    const a = await svc.addCanvasAsset(claude, ref, { svg: text });
    expect(a).toMatchObject({ contentType: "image/svg+xml", width: 120, height: 40, size: Buffer.byteLength(text), reused: false });
    expect(a.filename).toBe(`image-${a.sha256.slice(0, 8)}.svg`);

    await expect(svc.addCanvasAsset(claude, ref, { svg: svgText("\n<script>alert(1)</script>") })).rejects.toMatchObject({
      code: "invalid",
      message: "SVG rejected: <script> is not allowed (line 2)",
    });
    // Text sent as SVG is judged as SVG, so the answer says what is wrong with it.
    await expect(svc.addCanvasAsset(claude, ref, { svg: "<html/>" })).rejects.toMatchObject({ message: "SVG rejected: the root element must be <svg>, not <html> (line 1)" });
    await expect(svc.addCanvasAsset(claude, ref, { svg: "" })).rejects.toMatchObject({ message: "The file is empty" });
    await expect(svc.addCanvasAsset(claude, ref, { svg: `${svgText()}\ud800` })).rejects.toMatchObject({ message: "svg holds a character that cannot be stored." });
    await expect(svc.addCanvasAsset(claude, ref, { svg: 7 as unknown as string })).rejects.toMatchObject({ code: "invalid" });
  });

  it("recognises SVG sent as bytes", async () => {
    const { ref, claude } = await makeCanvas();
    const a = await svc.addCanvasAsset(claude, ref, { data: Buffer.from(svgText()), filename: "bag.svg" });
    expect(a).toMatchObject({ contentType: "image/svg+xml", filename: "bag.svg" });
    await expect(svc.addCanvasAsset(claude, ref, { data: Buffer.from(svgText('<a href="https://example.com"/>')) })).rejects.toMatchObject({
      message: "SVG rejected: <a> is not allowed (line 1)",
    });
  });

  it("refuses an upload named shot.png whose bytes are a PDF [70]", async () => {
    const { ref, claude } = await makeCanvas();
    await expect(svc.addCanvasAsset(claude, ref, { data: Buffer.from("%PDF-1.7 ..."), filename: "shot.png" })).rejects.toMatchObject({
      code: "invalid",
      status: 400,
      message: "Only PNG, JPEG, GIF, WebP or SVG images can be added to a canvas",
    });
  });

  it("refuses a file name over 200 characters", async () => {
    const { ref, claude } = await makeCanvas();
    await expect(svc.addCanvasAsset(claude, ref, { data: png(), filename: "a".repeat(201) })).rejects.toMatchObject({ code: "invalid" });
  });

  it("returns the first asset for the same bytes in one Space [68]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Another sheet" });
    const file = png();
    const a = await svc.addCanvasAsset(claude, ref, { data: file, filename: "first.png" });
    const before = await usedBytes();
    await age(a.asset, 30);

    // Two uploads of the same bytes give one row, also from another canvas of the Space and under another name.
    const b = await svc.addCanvasAsset(OWNER, second.ref, { data: Buffer.from(file), filename: "second.png" });
    expect(b).toMatchObject({ asset: a.asset, reused: true, filename: "first.png", sha256: a.sha256, url: `/api/v1/canvases/${second.ref}/assets/${a.asset}` });
    expect(await usedBytes()).toBe(before);
    const db = await getDb();
    expect(await db.select({ id: canvasAssets.id }).from(canvasAssets).where(eq(canvasAssets.sha256, a.sha256))).toHaveLength(1);
    // The reuse set `touched_at` again, and kept who stored it first.
    const row = await assetRow(a.asset);
    expect(Date.now() - row.touchedAt.getTime()).toBeLessThan(60_000);
    expect(row.createdBy).toBe("claude:shop");
  });

  it("stores the same bytes once per Space: a hash never links Spaces [69]", async () => {
    const one = await makeCanvas();
    const two = await makeCanvas();
    const file = png();
    const a = await svc.addCanvasAsset(one.claude, one.ref, { data: file });
    const b = await svc.addCanvasAsset(two.claude, two.ref, { data: file });
    expect(b.reused).toBe(false);
    expect(b.asset).not.toBe(a.asset);
    expect(b.sha256).toBe(a.sha256);
    expect((await assetRow(b.asset)).spaceId).toBe(two.space.id);
  });

  it("gives one row and no error for two uploads of the same new bytes at the same moment [176]", async () => {
    const { ref, claude } = await makeCanvas();
    const file = png();
    const [a, b] = await Promise.all([svc.addCanvasAsset(claude, ref, { data: file }), svc.addCanvasAsset(OWNER, ref, { data: file })]);
    expect(a.asset).toBe(b.asset);
    expect([a.reused, b.reused].sort()).toEqual([false, true]);
  });

  it("refuses an archived canvas, and a canvas of another Space is a 404", async () => {
    const { ref, claude } = await makeCanvas();
    const other = await makeCanvas();
    await expect(svc.addCanvasAsset(other.claude, ref, { data: png() })).rejects.toMatchObject({ code: "not_found", message: `Canvas ${ref} not found` });
    await svc.archiveCanvas(OWNER, ref);
    await expect(svc.addCanvasAsset(claude, ref, { data: png() })).rejects.toMatchObject({ code: "invalid", message: `${ref} is archived. Restore it to edit.` });
  });
});

describe("storeAssetTx", () => {
  // The real time, not a fixed date: once a fixed date is a day old, these rows are orphans that a full
  // store clears away, and the storage tests further down then find room they should not.
  const now = new Date();

  it("falls back to the stored row when the insert meets a conflict [176]", async () => {
    const { space } = await makeCanvas();
    const asset = prepareAsset(png());
    const first = await withTx((tx) => storeAssetTx(tx, space.id, asset, { actor: "owner", now }));
    expect(first.reused).toBe(false);

    // The hash look-up misses once, as it does for an upload that started before the other one committed.
    const second = await withTx((tx) => {
      let blind = true;
      const racing = new Proxy(tx, {
        get(target, prop) {
          if (prop === "update" && blind) {
            blind = false;
            return () => ({ set: () => ({ where: () => ({ returning: async () => [] }) }) });
          }
          const value = Reflect.get(target, prop, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      return storeAssetTx(racing as Tx, space.id, asset, { actor: "claude:shop", now: new Date(now.getTime() + HOUR) });
    });
    expect(second).toEqual({ id: first.id, reused: true });
    const row = await assetRow(first.id);
    expect(row.createdBy).toBe("owner");
    expect(row.touchedAt.toISOString()).toBe(new Date(now.getTime() + HOUR).toISOString());
  });

  it("stamps a new row with the caller's time, actor and share link, and a reused row keeps its own", async () => {
    const { space, canvas } = await makeCanvas();
    const db = await getDb();
    const shareId = randomBase32(32);
    await db.insert(canvasShares).values({ id: shareId, canvasId: canvas.id, mode: "edit", createdBy: "owner" });

    const asset = prepareAsset(png(), { guest: true });
    const stored = await withTx((tx) => storeAssetTx(tx, space.id, asset, { actor: "guest:reviewer", now, shareId, guest: true }));
    expect(await assetRow(stored.id)).toMatchObject({ shareId, createdBy: "guest:reviewer", createdAt: now, touchedAt: now });

    const owners = prepareAsset(png());
    const kept = await withTx((tx) => storeAssetTx(tx, space.id, owners, { actor: "owner", now }));
    const again = await withTx((tx) => storeAssetTx(tx, space.id, owners, { actor: "guest:reviewer", now, shareId, guest: true }));
    expect(again).toEqual({ id: kept.id, reused: true });
    expect(await assetRow(kept.id)).toMatchObject({ shareId: null, createdBy: "owner" });

    const storage = await svc.getImageStorage(OWNER);
    expect(storage.linkAssetBytes).toBe(
      (await db.select({ size: canvasAssets.size }).from(canvasAssets).where(isNotNull(canvasAssets.shareId))).reduce((n, r) => n + r.size, 0),
    );
  });
});

describe("the shared image store", () => {
  afterEach(emptyFillers);

  it("reports attachments, canvas images and the part that came through links", async () => {
    const { ref, space, chat, canvas } = await makeCanvas();
    const before = await svc.getImageStorage(chat);
    expect(before.limitBytes).toBe(MAX_TOTAL_ATTACHMENT_BYTES);

    const task = await svc.createTask(chat, { spaceId: space.id, title: "Checkout page" });
    const shot = png();
    await svc.addAttachment(chat, task.ref, { data: shot });
    const file = png(10, 10, 500);
    await svc.addCanvasAsset(chat, ref, { data: file });
    const shareId = randomBase32(32);
    await (await getDb()).insert(canvasShares).values({ id: shareId, canvasId: canvas.id, mode: "edit", createdBy: "owner" });
    await fakeAsset(space.id, BIG + 7, { shareId });

    expect(await svc.getImageStorage(OWNER)).toMatchObject({
      attachmentBytes: before.attachmentBytes + shot.length,
      canvasAssetBytes: before.canvasAssetBytes + file.length + BIG + 7,
      linkAssetBytes: before.linkAssetBytes + BIG + 7,
      limitBytes: MAX_TOTAL_ATTACHMENT_BYTES,
    });
  });

  it("counts a task screenshot against a canvas upload", async () => {
    const { ref, space, claude } = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const file = png(10, 10, 1000);
    await fakeAttachment(task.ref, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()) - file.length + 1);
    await expect(svc.addCanvasAsset(claude, ref, { data: file })).rejects.toMatchObject({ code: "invalid", status: 400, message: STORAGE_FULL });
    // One byte less on the task and the same image fits exactly.
    await emptyFillers();
    await fakeAttachment(task.ref, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()) - file.length);
    expect((await svc.addCanvasAsset(claude, ref, { data: file })).reused).toBe(false);
    expect(await usedBytes()).toBe(MAX_TOTAL_ATTACHMENT_BYTES);
  });

  it("counts a canvas image against a task screenshot: addAttachment fails when canvas images fill the store", async () => {
    const { space, claude } = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const shot = png(10, 10, 1000);
    await fakeAsset(space.id, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()) - shot.length + 1);
    await expect(svc.addAttachment(claude, task.ref, { data: shot })).rejects.toMatchObject({ code: "invalid", message: STORAGE_FULL });
    expect(await svc.listAttachments(claude, task.ref)).toEqual([]);
    await emptyFillers();
    await fakeAsset(space.id, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()) - shot.length);
    expect((await svc.addAttachment(claude, task.ref, { data: shot })).size).toBe(shot.length);
  });

  it("runs the cleanup in every Space before it refuses an upload [72]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const elsewhere = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const known = await svc.addCanvasAsset(claude, ref, { data: png() });
    const stale = await svc.addCanvasAsset(elsewhere.claude, elsewhere.ref, { data: png() });
    await age(stale.asset, 25);
    const fresh = await svc.addCanvasAsset(elsewhere.claude, elsewhere.ref, { data: png() });
    await fakeAttachment(task.ref, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()));

    await expect(svc.addCanvasAsset(claude, ref, { data: png(10, 10, 5000) })).rejects.toMatchObject({ code: "invalid", message: STORAGE_FULL });
    // The cleanup ran, in the other Space too: the orphan is gone, and what is younger than 24 hours stayed.
    expect(await assetRow(stale.asset)).toBeUndefined();
    expect(await assetRow(fresh.asset)).toBeDefined();
    expect(await assetRow(known.asset)).toBeDefined();

    // Bytes that are already stored still come back, because nothing new is stored.
    const row = await assetRow(known.asset);
    expect(await svc.addCanvasAsset(claude, ref, { data: row.data })).toMatchObject({ asset: known.asset, reused: true });
  });

  it("stores the upload when the cleanup made room for it [72]", async () => {
    const { ref, claude } = await makeCanvas();
    const elsewhere = await makeCanvas();
    const orphan = await fakeAsset(elsewhere.space.id, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()), { hoursOld: 25 });
    const a = await svc.addCanvasAsset(claude, ref, { data: png() });
    expect(a.reused).toBe(false);
    expect(await assetRow(orphan)).toBeUndefined();
  });

  it("stores only what fits when twenty uploads arrive at 299 MB [177]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const size = 100_000;
    // Room for two files and half of a third.
    await fakeAsset(space.id, MAX_TOTAL_ATTACHMENT_BYTES - (await usedBytes()) - 2.5 * size);
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => svc.addCanvasAsset(claude, ref, { data: png(100, 100, size) })));
    const stored = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(stored).toHaveLength(2);
    expect(refused).toHaveLength(18);
    for (const r of refused) expect(r.reason).toMatchObject({ code: "invalid", message: STORAGE_FULL });
    expect(await usedBytes()).toBeLessThanOrEqual(MAX_TOTAL_ATTACHMENT_BYTES);
  });

  it("keeps the last 60 MB from uploads through a share link", async () => {
    const { space } = await makeCanvas();
    const now = new Date();
    const asset = prepareAsset(png(100, 100, 2000), { guest: true });
    await fakeAsset(space.id, GUEST_STORAGE_CEILING - (await usedBytes()) - asset.size + 1);
    await expect(withTx((tx) => storeAssetTx(tx, space.id, asset, { actor: "guest:reviewer", now, guest: true }))).rejects.toMatchObject({
      code: "invalid",
      message: "Image storage is nearly full. Ask the owner.",
    });
    // The owner and chats may still use that room.
    expect((await withTx((tx) => storeAssetTx(tx, space.id, asset, { actor: "owner", now }))).reused).toBe(false);
    // And a guest who sends bytes that are already stored gets them back.
    expect(await withTx((tx) => storeAssetTx(tx, space.id, asset, { actor: "guest:reviewer", now, guest: true }))).toMatchObject({ reused: true });
  });
});

describe("a screenshot of a task as a canvas image", () => {
  it("copies the bytes once [73]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const shot = png(1440, 900);
    const att = await svc.addAttachment(claude, task.ref, { data: shot, filename: "before.png" });

    const a = await svc.addCanvasAsset(claude, ref, { attachment: `${task.ref}/${att.id}` });
    expect(a).toMatchObject({ contentType: "image/png", width: 1440, height: 900, filename: "before.png", sha256: sha(shot), reused: false });
    expect(await svc.addCanvasAsset(claude, ref, { attachment: `${task.ref.toLowerCase()}/${att.id}` })).toMatchObject({ asset: a.asset, reused: true });
    const file = await svc.getCanvasAssetFile(claude, ref, a.asset);
    expect(file.notModified === false && Buffer.compare(file.data, shot)).toBe(0);
  });

  it("answers the same 404 for a missing attachment, a missing task and a task in another Space [73]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const other = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const foreign = await svc.createTask(other.claude, { spaceId: other.space.id, title: "Other shop" });
    const att = await svc.addAttachment(other.claude, foreign.ref, { data: png() });
    const mine = await svc.addAttachment(claude, task.ref, { data: png() });

    const notFound = (attachment: string, message: string) =>
      expect(svc.addCanvasAsset(claude, ref, { attachment })).rejects.toMatchObject({ code: "not_found", status: 404, message });
    await notFound(`${task.ref}/999999`, `Attachment 999999 not found on ${task.ref}`);
    await notFound("T-99999/45", "Attachment 45 not found on T-99999");
    await notFound(`${foreign.ref}/${att.id}`, `Attachment ${att.id} not found on ${foreign.ref}`);
    // An attachment id of another task does not resolve under this one.
    await notFound(`${task.ref}/${att.id}`, `Attachment ${att.id} not found on ${task.ref}`);
    await notFound(`${task.ref}/99999999999`, `Attachment 99999999999 not found on ${task.ref}`);
    // The owner sees both Spaces, and still cannot copy across them.
    await expect(svc.addCanvasAsset(OWNER, ref, { attachment: `${foreign.ref}/${att.id}` })).rejects.toMatchObject({
      code: "not_found",
      message: `Attachment ${att.id} not found on ${foreign.ref}`,
    });
    // A chat that cannot see the canvas learns nothing about the task.
    await expect(svc.addCanvasAsset(other.claude, ref, { attachment: `${task.ref}/${mine.id}` })).rejects.toMatchObject({ message: `Canvas ${ref} not found` });
    await expect(svc.addCanvasAsset(claude, ref, { attachment: "45" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("keeps the canvas image when the task is deleted [74]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const task = await svc.createTask(claude, { spaceId: space.id, title: "Checkout page" });
    const shot = png();
    const att = await svc.addAttachment(claude, task.ref, { data: shot });
    const a = await svc.addCanvasAsset(claude, ref, { attachment: `${task.ref}/${att.id}` });
    await ops(claude, ref, [image("shot", a.asset)]);

    await svc.archiveTask(claude, task.ref);
    await svc.deleteTask(claude, task.ref);
    await expect(svc.getAttachmentFile(OWNER, task.ref, att.id)).rejects.toMatchObject({ code: "not_found" });
    const file = await svc.getCanvasAssetFile(claude, ref, a.asset);
    expect(file.notModified === false && Buffer.compare(file.data, shot)).toBe(0);
  });
});

describe("using and serving an asset", () => {
  it("refuses an element that names an asset of another Space [75]", async () => {
    const one = await makeCanvas();
    const two = await makeCanvas();
    const a = await svc.addCanvasAsset(one.claude, one.ref, { data: png() });
    await expect(ops(two.claude, two.ref, [image("logo", a.asset)])).rejects.toMatchObject({
      code: "invalid",
      message: `op 1 (set "logo"): asset ${a.asset} not found`,
    });
    // The owner holds both Spaces and gets the same answer.
    await expect(ops(OWNER, two.ref, [image("logo", a.asset)])).rejects.toMatchObject({ message: `op 1 (set "logo"): asset ${a.asset} not found` });
    expect((await ops(one.claude, one.ref, [image("logo", a.asset)])).created).toEqual(["logo"]);
  });

  it("serves the bytes to who can see the canvas, and answers 304 for a matching ETag without reading them", async () => {
    const { ref, claude } = await makeCanvas();
    const file = png();
    const a = await svc.addCanvasAsset(claude, ref, { data: file, filename: "after.png" });

    const got = await svc.getCanvasAssetFile(claude, ref, a.asset);
    expect(got).toMatchObject({ notModified: false, contentType: "image/png", filename: "after.png", size: file.length, sha256: a.sha256 });
    expect(got.notModified === false && Buffer.compare(got.data, file)).toBe(0);

    const cached = await svc.getCanvasAssetFile(claude, ref, a.asset, { ifNoneMatch: `"${a.sha256}"` });
    expect(cached).toEqual({ notModified: true, contentType: "image/png", filename: "after.png", size: file.length, sha256: a.sha256 });
    expect((await svc.getCanvasAssetFile(claude, ref, a.asset, { ifNoneMatch: '"something-else"' })).notModified).toBe(false);
    expect((await svc.getCanvasAssetFile(claude, ref, a.asset, { ifNoneMatch: null })).notModified).toBe(false);

    // An archived canvas is still readable.
    await svc.archiveCanvas(OWNER, ref);
    expect((await svc.getCanvasAssetFile(claude, ref, a.asset)).notModified).toBe(false);
  });

  it("answers 404 for an asset of another Space, a missing asset and a canvas the caller cannot see", async () => {
    const one = await makeCanvas();
    const two = await makeCanvas();
    const a = await svc.addCanvasAsset(one.claude, one.ref, { data: png() });
    const missing = (p: Promise<unknown>, message: string) => expect(p).rejects.toMatchObject({ code: "not_found", status: 404, message });
    await missing(svc.getCanvasAssetFile(two.claude, two.ref, a.asset), `Asset ${a.asset} not found on ${two.ref}`);
    await missing(svc.getCanvasAssetFile(OWNER, two.ref, a.asset), `Asset ${a.asset} not found on ${two.ref}`);
    // The 304 comes after the access check, never before it.
    await missing(svc.getCanvasAssetFile(two.claude, two.ref, a.asset, { ifNoneMatch: `"${a.sha256}"` }), `Asset ${a.asset} not found on ${two.ref}`);
    await missing(svc.getCanvasAssetFile(two.claude, one.ref, a.asset, { ifNoneMatch: "*" }), `Canvas ${one.ref} not found`);
    await missing(svc.getCanvasAssetFile(one.claude, one.ref, 999_999), `Asset 999999 not found on ${one.ref}`);
    for (const id of [0, -1, 1.5, Number.NaN, 2 ** 40]) await missing(svc.getCanvasAssetFile(one.claude, one.ref, id), `Asset ${id} not found on ${one.ref}`);
  });

  it("reads If-None-Match as a list of tags", () => {
    const tag = "9f2c";
    expect(etagMatches(`"${tag}"`, tag)).toBe(true);
    expect(etagMatches(`W/"${tag}"`, tag)).toBe(true);
    expect(etagMatches(`"a", "${tag}" , "b"`, tag)).toBe(true);
    expect(etagMatches("*", tag)).toBe(true);
    expect(etagMatches(tag, tag)).toBe(false);
    expect(etagMatches('"9f2"', tag)).toBe(false);
    expect(etagMatches("", tag)).toBe(false);
    expect(etagMatches(undefined, tag)).toBe(false);
  });

  it("lists the assets that live elements of the canvas name, with who uses them", async () => {
    const { ref, space, claude } = await makeCanvas();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Another sheet" });
    const before = await svc.addCanvasAsset(claude, ref, { data: png(), filename: "before.png" });
    const after = await svc.addCanvasAsset(claude, ref, { data: png(), filename: "after.png" });
    const unused = await svc.addCanvasAsset(claude, ref, { data: png() });
    const elsewhere = await svc.addCanvasAsset(claude, second.ref, { data: png() });
    const gone = await svc.addCanvasAsset(claude, ref, { data: png() });
    expect(await svc.listCanvasAssets(claude, ref)).toEqual([]);

    await ops(claude, ref, [image("shot", after.asset), image("old", gone.asset), { op: "set", id: "note", kind: "note", text: "Why" }]);
    await ops(claude, ref, [{ op: "remove", id: "old" }]);
    await ops(claude, second.ref, [image("other", elsewhere.asset)]);
    await svc.setCompare(claude, ref, {
      frame: "pay-button",
      title: "Pay button",
      before: { asset: before.asset, alt: "Checkout page, Pay button below the fold" },
      after: { asset: after.asset, alt: "Checkout page, Pay button under the order total" },
    });

    const list = await svc.listCanvasAssets(claude, ref);
    expect(list.map((a) => [a.asset, a.usedBy])).toEqual([
      [before.asset, ["cmp-pay-button"]],
      [after.asset, ["cmp-pay-button", "shot"]],
    ]);
    expect(list[0]).toEqual({
      asset: before.asset,
      contentType: "image/png",
      size: before.size,
      width: 1440,
      height: 900,
      filename: "before.png",
      sha256: before.sha256,
      url: `/api/v1/canvases/${ref}/assets/${before.asset}`,
      usedBy: ["cmp-pay-button"],
    });
    expect(list.some((a) => a.asset === unused.asset || a.asset === elsewhere.asset || a.asset === gone.asset)).toBe(false);
    const other = await makeCanvas();
    await expect(svc.listCanvasAssets(other.claude, ref)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("cleanupOrphanAssets", () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const compare = (id: string, before: number, after: number) => ({
    op: "set",
    id,
    kind: "compare",
    before: { asset: before, alt: "Checkout page, Pay button below the fold" },
    after: { asset: after, alt: "Checkout page, Pay button under the order total" },
  });
  /** Stores an image and makes it `hours` old, counted from `from`. */
  async function stored(access: svc.Access, ref: string, hours = 25, from = now): Promise<number> {
    const a = await svc.addCanvasAsset(access, ref, { data: png() });
    await age(a.asset, hours, from);
    return a.asset;
  }
  const exists = async (id: number) => (await assetRow(id)) !== undefined;

  it("deletes an asset that nothing names once it is untouched for 24 hours [85, 86]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const old = await stored(claude, ref, 25);
    const justOver = await stored(claude, ref, 24.01);
    const justUnder = await stored(claude, ref, 23.99);
    const fresh = await stored(claude, ref, 5 / 60);
    expect(await cleanupOrphanAssets(space.id, now)).toBe(2);
    expect([await exists(old), await exists(justOver), await exists(justUnder), await exists(fresh)]).toEqual([false, false, true, true]);
    expect(await cleanupOrphanAssets(space.id, now)).toBe(0);
  });

  it("keeps an asset that a live element names, as an image or as either side of a compare", async () => {
    const { ref, space, claude } = await makeCanvas();
    const [shot, before, after, orphan] = [await stored(claude, ref), await stored(claude, ref), await stored(claude, ref), await stored(claude, ref)];
    await ops(claude, ref, [image("shot", shot), compare("cmp", before, after)]);
    expect(await cleanupOrphanAssets(space.id, now)).toBe(1);
    expect([await exists(shot), await exists(before), await exists(after), await exists(orphan)]).toEqual([true, true, true, false]);
  });

  it("keeps an asset that only an element of another canvas of the Space names, archived or not", async () => {
    const { ref, space, claude } = await makeCanvas();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Another sheet" });
    const id = await stored(claude, ref);
    await ops(claude, second.ref, [image("shot", id)]);
    await svc.archiveCanvas(OWNER, second.ref);
    expect(await cleanupOrphanAssets(space.id, now)).toBe(0);
    expect(await exists(id)).toBe(true);
  });

  it("keeps an asset that only a tombstone names", async () => {
    const { ref, space, claude } = await makeCanvas();
    const [shot, before, after] = [await stored(claude, ref), await stored(claude, ref), await stored(claude, ref)];
    await ops(claude, ref, [image("shot", shot), compare("cmp", before, after)]);
    await ops(claude, ref, [
      { op: "remove", id: "shot" },
      { op: "remove", id: "cmp" },
    ]);
    const rows = await storedRows(ref);
    expect(rows.get("shot")).toMatchObject({ props: { asset: shot } });
    expect(rows.get("shot")?.deletedAt).not.toBeNull();
    expect(await svc.listVersions(OWNER, ref)).toEqual([]);

    expect(await cleanupOrphanAssets(space.id, now)).toBe(0);
    expect([await exists(shot), await exists(before), await exists(after)]).toEqual([true, true, true]);

    // Once the tombstones are purged nothing names them.
    await (await getDb()).delete(canvasElements).where(isNotNull(canvasElements.deletedAt));
    expect(await cleanupOrphanAssets(space.id, now)).toBe(3);
  });

  it("keeps an asset that only a version names, and deleting that version frees it [85]", async () => {
    const { ref, space, claude, canvas } = await makeCanvas();
    const [shot, before, after] = [await stored(claude, ref), await stored(claude, ref), await stored(claude, ref)];
    await ops(claude, ref, [image("shot", shot), compare("cmp", before, after)]);
    const version = await svc.saveVersion(OWNER, ref, { label: "With pictures" });
    await ops(claude, ref, [
      { op: "remove", id: "shot" },
      { op: "remove", id: "cmp" },
    ]);
    const db = await getDb();
    await db.delete(canvasElements).where(and(eq(canvasElements.canvasId, canvas.id), isNotNull(canvasElements.deletedAt)));

    expect(await cleanupOrphanAssets(space.id, now)).toBe(0);
    expect([await exists(shot), await exists(before), await exists(after)]).toEqual([true, true, true]);

    // `deleteVersion` runs the cleanup itself, after its own commit, with the time of the call.
    for (const id of [shot, before, after]) await age(id, 25);
    await svc.deleteVersion(OWNER, ref, version.id);
    expect([await exists(shot), await exists(before), await exists(after)]).toEqual([false, false, false]);
  });

  it("starts the 24 hours again when an upload reuses the asset [182]", async () => {
    const { ref, space, claude } = await makeCanvas();
    const file = png();
    const a = await svc.addCanvasAsset(claude, ref, { data: file });
    await age(a.asset, 30);
    const again = await svc.addCanvasAsset(claude, ref, { data: file });
    expect(again).toMatchObject({ asset: a.asset, reused: true });
    // A cleanup runs before the caller places the image: the asset stays.
    expect(await cleanupOrphanAssets(space.id)).toBe(0);
    expect(await exists(a.asset)).toBe(true);
    await ops(claude, ref, [image("shot", again.asset)]);
    expect(await cleanupOrphanAssets(space.id, new Date(Date.now() + 48 * HOUR))).toBe(0);
  });

  it("leaves the assets of other Spaces alone", async () => {
    const one = await makeCanvas();
    const two = await makeCanvas();
    const mine = await stored(one.claude, one.ref);
    const theirs = await stored(two.claude, two.ref);
    expect(await cleanupOrphanAssets(one.space.id, now)).toBe(1);
    expect([await exists(mine), await exists(theirs)]).toEqual([false, true]);
  });

  it("runs after a canvas is deleted, and frees what only that canvas named", async () => {
    const { ref, space, claude } = await makeCanvas();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Another sheet" });
    // `deleteCanvas` takes the time itself, so these ages count from the real clock.
    const today = new Date();
    const [only, shared, young] = [await stored(claude, ref, 25, today), await stored(claude, ref, 25, today), await stored(claude, ref, 23, today)];
    await ops(claude, ref, [image("a", only), image("b", shared), image("c", young)]);
    await ops(claude, second.ref, [image("b", shared)]);
    await svc.archiveCanvas(OWNER, ref);
    await svc.deleteCanvas(OWNER, ref);
    expect([await exists(only), await exists(shared), await exists(young)]).toEqual([false, true, true]);
  });

  it("deletes many orphans in one run", async () => {
    const { space } = await makeCanvas();
    const db = await getDb();
    const rows = Array.from({ length: 2500 }, (_, i) => {
      const data = Buffer.from(`orphan ${space.id} ${i}`);
      return { spaceId: space.id, sha256: sha(data), contentType: "image/png", size: data.length, filename: "o.png", data, createdBy: "owner", touchedAt: new Date(now.getTime() - 48 * HOUR) };
    });
    for (let i = 0; i < rows.length; i += 500) await db.insert(canvasAssets).values(rows.slice(i, i + 500));
    expect(await cleanupOrphanAssets(space.id, now)).toBe(2500);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(canvasAssets).where(eq(canvasAssets.spaceId, space.id));
    expect(Number(n)).toBe(0);
  });

  it("never fails the write that triggered it", async () => {
    const { ref, claude } = await makeCanvas();
    const id = await stored(claude, ref);
    await ops(claude, ref, [image("shot", id)]);
    await svc.archiveCanvas(OWNER, ref);
    const db = await getDb();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // The first transaction is the delete. The second is the cleanup, and it fails.
    const real = db.transaction.bind(db);
    let calls = 0;
    const broken = vi.spyOn(db, "transaction").mockImplementation(((...args: Parameters<typeof real>) =>
      ++calls === 2 ? Promise.reject(new Error("connection lost")) : real(...args)) as typeof db.transaction);
    try {
      expect(await svc.deleteCanvas(OWNER, ref)).toEqual({ ref, deleted: true });
    } finally {
      broken.mockRestore();
    }
    expect(log).toHaveBeenCalledWith(expect.stringContaining("canvas asset cleanup failed"));
    log.mockRestore();
    expect(await db.select().from(canvases).where(eq(canvases.ref, ref))).toEqual([]);
    expect(await exists(id)).toBe(true);
  });
});
