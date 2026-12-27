/**
 * Canvas images: upload, dedupe, the storage cap, serving and the orphan cleanup
 * (docs/canvas/SPEC.md 5.13).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db";
import { attachments, canvasAssets, canvasElements, spaces, type CanvasRow } from "../db/schema";
import { Invalid, isAppError, NotFound } from "../errors";
import { assertStorable, assetFilename, attachmentRef, parseCanvas } from "../validation";
import {
  GUEST_MAX_ASSET_BYTES,
  GUEST_MAX_IMAGE_PIXELS,
  GUEST_STORAGE_CEILING,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_PIXELS,
  MAX_IMAGE_SIDE,
  MAX_SVG_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  ORPHAN_ASSET_HOURS,
} from "@/lib/canvas/limits";
import type { Access, AssetFileResult, AssetType, CanvasAsset, CanvasAssetUse, ImageStorage, UnusedImagesRemoved } from "@/lib/types";
import { cleanName, ImageStorageFull, imageSize, lockImageStore, sniffImage, totalImageBytes } from "./attachments";
import { checkSvg, looksLikeSvg } from "./canvas-svg";
import { assertNotArchived, canvasRead, canvasTx, cleanupAfterWrite, loadCanvas } from "./canvases";
import { heldForApproval, imageStorageReport, sumUsage } from "./canvas-storage";
import { effectiveSpaces, isOwner, requireOwnerAccess, rowsOf } from "./context";
import { loadTask } from "./tasks";

/** Bytes, SVG as text, or a screenshot that is already on a task (`T-12/45`). */
export type AddCanvasAssetInput = { data: Uint8Array; filename?: string } | { svg: string; filename?: string } | { attachment: string };

/** An image that passed every check that needs no database: type, size, pixels, the SVG check, the hash. */
export type PreparedAsset = {
  data: Uint8Array;
  contentType: AssetType;
  size: number;
  width: number | null;
  height: number | null;
  sha256: string;
  filename: string;
};

const MB = 1_048_576;
const INT4_MAX = 2_147_483_647;
/** Megabytes with one decimal. A file just over `limit` prints one step above it, never as the limit. */
const megabytes = (bytes: number, limit: number) => (Math.max(Math.round((bytes / MB) * 10), Math.round((limit / MB) * 10) + 1) / 10).toFixed(1);

const metaCols = {
  id: canvasAssets.id,
  contentType: canvasAssets.contentType,
  size: canvasAssets.size,
  width: canvasAssets.width,
  height: canvasAssets.height,
  filename: canvasAssets.filename,
  sha256: canvasAssets.sha256,
};
type Meta = { id: number; contentType: string; size: number; width: number | null; height: number | null; filename: string; sha256: string };

const toAsset = (ref: string, m: Meta): Omit<CanvasAsset, "reused"> => ({
  asset: m.id,
  contentType: m.contentType as AssetType,
  size: m.size,
  width: m.width,
  height: m.height,
  filename: m.filename,
  sha256: m.sha256,
  url: `/api/v1/canvases/${ref}/assets/${m.id}`,
});

// ── Checks before any transaction (5.13 steps 2 to 6) ────────────────────────

/**
 * Steps 2 to 6 of 5.13, before any transaction. `guest` applies the limits of a share link and refuses SVG.
 * `svg` says the caller sent SVG as text: the bytes skip the type sniff, so a bad file gets the SVG reason.
 */
export function prepareAsset(data: Uint8Array, opts: { filename?: string; guest?: boolean; svg?: boolean } = {}): PreparedAsset {
  if (!data?.length) throw new Invalid("The file is empty");
  const raster = opts.svg ? null : sniffImage(data);
  let contentType: AssetType;
  let pixels: { width: number; height: number } | null;
  if (raster) {
    contentType = raster;
    if (opts.guest && data.length > GUEST_MAX_ASSET_BYTES)
      throw new Invalid(`The image is ${megabytes(data.length, GUEST_MAX_ASSET_BYTES)} MB; the limit on this link is ${GUEST_MAX_ASSET_BYTES / MB} MB.`);
    if (data.length > MAX_ATTACHMENT_BYTES)
      throw new Invalid(
        `The image is ${megabytes(data.length, MAX_ATTACHMENT_BYTES)} MB; the limit is ${MAX_ATTACHMENT_BYTES / MB} MB. Save it as WebP or JPEG (on macOS: sips -s format jpeg -s formatOptions 80 in.png --out out.jpg) or crop it.`,
      );
    pixels = imageSize(data, raster);
  } else if (opts.svg || looksLikeSvg(data)) {
    contentType = "image/svg+xml";
    if (opts.guest) throw new Invalid("SVG cannot be uploaded through a share link");
    if (data.length > MAX_SVG_BYTES)
      throw new Invalid(`The SVG is ${Math.ceil(data.length / 1024)} KB; the limit is ${MAX_SVG_BYTES / 1024} KB.`);
    const info = checkSvg(data);
    pixels = info.width !== null && info.height !== null ? { width: info.width, height: info.height } : null;
  } else {
    throw new Invalid(
      opts.guest
        ? "Only PNG, JPEG, GIF or WebP images can be uploaded through a share link"
        : "Only PNG, JPEG, GIF, WebP or SVG images can be added to a canvas",
    );
  }

  // A header that claims no pixels is as unreadable as one that is cut short.
  if (pixels && (pixels.width < 1 || pixels.height < 1)) pixels = null;
  if (pixels) {
    const { width, height } = pixels;
    if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE)
      throw new Invalid(
        `The image is ${width} x ${height} px; the limit is ${MAX_IMAGE_SIDE} px a side. Capture at DPR 1 or crop to the changed area.`,
      );
    const limit = opts.guest ? GUEST_MAX_IMAGE_PIXELS : MAX_IMAGE_PIXELS;
    if (width * height > limit)
      throw new Invalid(`The image is ${width} x ${height} px (${Math.ceil((width * height) / 1e6)} MP); the limit is ${limit / 1e6} MP.`);
  } else if (opts.guest) {
    // `imageSize` only reads a header, so a crafted file would otherwise skip the pixel check (5.14).
    throw new Invalid("The image size could not be read. Save it again as PNG, JPEG or WebP.");
  }

  const sha256 = createHash("sha256").update(data).digest("hex");
  return {
    data,
    contentType,
    size: data.length,
    width: pixels?.width ?? null,
    height: pixels?.height ?? null,
    sha256,
    filename: cleanName(opts.filename, contentType, `image-${sha256.slice(0, 8)}`),
  };
}

/** The bytes of a screenshot on a task of the canvas's Space. Every miss is the same 404. */
async function attachmentFile(q: DbOrTx, access: Access, canvas: CanvasRow, input: string): Promise<{ data: Buffer; filename: string }> {
  const { task, id } = parseCanvas(attachmentRef, input, "attachment");
  const missing = new NotFound(`Attachment ${id} not found on ${task}`);
  if (id > INT4_MAX) throw missing;
  const t = await loadTask(q, access, task).catch((err) => {
    throw isAppError(err) && err.code === "not_found" ? missing : err;
  });
  if (t.spaceId !== canvas.spaceId) throw missing;
  const [file] = await q
    .select({ data: attachments.data, filename: attachments.filename })
    .from(attachments)
    .where(and(eq(attachments.id, id), eq(attachments.taskId, t.id)));
  if (!file) throw missing;
  return file;
}

async function prepareInput(q: DbOrTx, access: Access, canvas: CanvasRow, input: AddCanvasAssetInput): Promise<PreparedAsset> {
  if ("attachment" in input) {
    const file = await attachmentFile(q, access, canvas, input.attachment);
    return prepareAsset(file.data, { filename: file.filename });
  }
  const filename = parseCanvas(assetFilename.optional(), input.filename, "filename");
  if ("svg" in input) {
    if (typeof input.svg !== "string") throw new Invalid("svg must be the SVG markup as text");
    assertStorable(input.svg, "svg");
    return prepareAsset(new TextEncoder().encode(input.svg), { filename, svg: true });
  }
  return prepareAsset(input.data, { filename });
}

// ── Storing (5.13 steps 7 to 11) ─────────────────────────────────────────────

/** Steps 7 to 10 of 5.13 inside the caller's transaction: the locks, reuse by hash, the storage check, the insert. */
export async function storeAssetTx(
  tx: Tx,
  spaceId: string,
  asset: PreparedAsset,
  opts: { actor: string; now: Date; shareId?: string; guest?: boolean },
): Promise<{ id: number; reused: boolean }> {
  // The cleanup takes a conflicting lock on the Space row, so it cannot delete the row this call is about to hand out.
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("share");
  await lockImageStore(tx);

  const reuse = async () => {
    const [row] = await tx
      .update(canvasAssets)
      .set({ touchedAt: opts.now })
      .where(and(eq(canvasAssets.spaceId, spaceId), eq(canvasAssets.sha256, asset.sha256)))
      .returning({ id: canvasAssets.id });
    return row ? { id: row.id, reused: true } : null;
  };
  const existing = await reuse();
  if (existing) return existing;

  const total = await totalImageBytes(tx);
  // Counted with the new image, so links can never use the last 60 MB.
  if (opts.guest && total + asset.size > GUEST_STORAGE_CEILING) throw new Invalid("Image storage is nearly full. Ask the owner.");
  if (total + asset.size > MAX_TOTAL_ATTACHMENT_BYTES) throw new ImageStorageFull();

  const [row] = await tx
    .insert(canvasAssets)
    .values({
      spaceId,
      sha256: asset.sha256,
      contentType: asset.contentType,
      size: asset.size,
      width: asset.width,
      height: asset.height,
      filename: asset.filename,
      data: Buffer.from(asset.data),
      createdBy: opts.actor,
      createdAt: opts.now,
      touchedAt: opts.now,
      shareId: opts.shareId ?? null,
    })
    .onConflictDoNothing({ target: [canvasAssets.spaceId, canvasAssets.sha256] })
    .returning({ id: canvasAssets.id });
  if (row) return { id: row.id, reused: false };
  // Another upload of the same bytes won the insert.
  const winner = await reuse();
  if (!winner) throw new Error("canvas asset: the insert met a conflict and the row is not there");
  return winner;
}

/** Stores one image for the canvas's Space. The same bytes twice give the same asset, with `reused: true`. */
export async function addCanvasAsset(access: Access, ref: string, input: AddCanvasAssetInput): Promise<CanvasAsset> {
  const now = new Date();
  // Everything up to the hash runs before the transaction, so no lock is held while the bytes are parsed.
  const { canvas, prepared } = await canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    assertNotArchived(canvas, canvas.ref);
    return { canvas, prepared: await prepareInput(q, access, canvas, input) };
  });
  const store = () =>
    canvasTx(canvas.ref, async (tx) => {
      const { id, reused } = await storeAssetTx(tx, canvas.spaceId, prepared, { actor: access.actor, now });
      const [meta] = await tx.select(metaCols).from(canvasAssets).where(eq(canvasAssets.id, id));
      return { ...toAsset(canvas.ref, meta), reused };
    });
  try {
    return await store();
  } catch (err) {
    if (!(err instanceof ImageStorageFull)) throw err;
    await cleanupEverySpace(now);
    return store();
  }
}

// ── Reading ──────────────────────────────────────────────────────────────────

function assetIdsOf(kind: string, props: Record<string, unknown> | null): number[] {
  const side = (v: unknown) => (v as { asset?: unknown } | null | undefined)?.asset;
  const ids = kind === "image" ? [props?.asset] : kind === "compare" ? [side(props?.before), side(props?.after)] : [];
  return ids.filter((id): id is number => typeof id === "number");
}

/** The assets that live elements of the canvas name, without bytes. */
export function listCanvasAssets(access: Access, ref: string): Promise<CanvasAssetUse[]> {
  return canvasRead(ref, () => assetsInUse(access, ref));
}

async function assetsInUse(access: Access, ref: string): Promise<CanvasAssetUse[]> {
  const q = await getDb();
  const canvas = await loadCanvas(q, access, ref);
  const rows = await q
    .select({ id: canvasElements.id, kind: canvasElements.kind, props: canvasElements.props })
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvas.id), isNull(canvasElements.deletedAt), inArray(canvasElements.kind, ["image", "compare"])))
    .orderBy(asc(canvasElements.id));
  const usedBy = new Map<number, string[]>();
  for (const r of rows)
    for (const id of new Set(assetIdsOf(r.kind, r.props as Record<string, unknown> | null))) usedBy.set(id, [...(usedBy.get(id) ?? []), r.id]);
  if (!usedBy.size) return [];
  const found = await q
    .select(metaCols)
    .from(canvasAssets)
    .where(and(eq(canvasAssets.spaceId, canvas.spaceId), inArray(canvasAssets.id, [...usedBy.keys()])))
    .orderBy(asc(canvasAssets.id));
  return found.map((m) => ({ ...toAsset(canvas.ref, m), usedBy: usedBy.get(m.id) ?? [] }));
}

/** Whether an `If-None-Match` header names the ETag `"<sha256>"`. */
export function etagMatches(ifNoneMatch: string | null | undefined, sha256: string): boolean {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(",").some((tag) => {
    const t = tag.trim();
    return t === "*" || t.replace(/^W\//, "") === `"${sha256}"`;
  });
}

/** The bytes, or `notModified` when `ifNoneMatch` holds the asset's ETag. 404 `Asset 93 not found on CV-3`. */
export function getCanvasAssetFile(
  access: Access,
  ref: string,
  id: number,
  opts: { ifNoneMatch?: string | null } = {},
): Promise<AssetFileResult> {
  return canvasRead(ref, () => assetFile(access, ref, id, opts));
}

async function assetFile(access: Access, ref: string, id: number, opts: { ifNoneMatch?: string | null }): Promise<AssetFileResult> {
  const q = await getDb();
  const canvas = await loadCanvas(q, access, ref);
  const missing = new NotFound(`Asset ${id} not found on ${canvas.ref}`);
  if (!Number.isInteger(id) || id < 1 || id > INT4_MAX) throw missing;
  const inSpace = and(eq(canvasAssets.id, id), eq(canvasAssets.spaceId, canvas.spaceId));
  // The picture of a guest's request that waits for approval is the owner's to read, not a chat's.
  if (!isOwner(access) && (await heldForApproval(q, canvas.spaceId, id))) throw missing;
  const fileOf = (m: Meta) => ({ contentType: m.contentType as AssetType, filename: m.filename, size: m.size, sha256: m.sha256 });
  if (opts.ifNoneMatch) {
    // The access check is done: a matching tag is answered without selecting the bytes.
    const [meta] = await q.select(metaCols).from(canvasAssets).where(inSpace);
    if (!meta) throw missing;
    if (etagMatches(opts.ifNoneMatch, meta.sha256)) return { notModified: true, ...fileOf(meta) };
  }
  const [row] = await q
    .select({ ...metaCols, data: canvasAssets.data })
    .from(canvasAssets)
    .where(inSpace);
  if (!row) throw missing;
  return { notModified: false, ...fileOf(row), data: row.data };
}

/**
 * The top-level figures are totals over the whole database, because the cap covers it. `spaces` breaks
 * the same figures down for the caller's Spaces, and names no other Space. A chat may read the totals:
 * they are sums and name nothing.
 *
 * `hideOthers` is for the owner's browser while "Hide other Spaces" is on: the Canvases page then
 * withholds every figure that includes a hidden Space, and so must the API that browser can call.
 * The top-level figures are then the sum of the Spaces the caller may see.
 */
export async function getImageStorage(access: Access, opts: { hideOthers?: boolean; now?: Date } = {}): Promise<ImageStorage> {
  return canvasRead("image storage", async () => {
    const { total, spaces } = await imageStorageReport(await getDb(), access, opts.now);
    return { ...(opts.hideOthers ? sumUsage(spaces) : total), limitBytes: MAX_TOTAL_ATTACHMENT_BYTES, spaces };
  });
}

// ── Orphan cleanup ───────────────────────────────────────────────────────────

/** Every asset id that a live element, a tombstone, a version or the snapshot of a request of the Space names. */
async function namedAssetIds(q: DbOrTx, spaceId: string): Promise<Set<number>> {
  const elements = sql`canvas_elements e join canvases c on c.id = e.canvas_id where c.space_id = ${spaceId}`;
  const versions = sql`canvas_versions v join canvases c on c.id = v.canvas_id where c.space_id = ${spaceId}`;
  const rows = rowsOf<{ id: string | null }>(
    await q.execute(sql`
      select e.props->>'asset' as id from ${elements}
      union select e.props->'before'->>'asset' from ${elements}
      union select e.props->'after'->>'asset' from ${elements}
      union select jsonb_path_query(v.data, '$.elements[*].asset') #>> '{}' from ${versions}
      union select jsonb_path_query(v.data, '$.elements[*].before.asset') #>> '{}' from ${versions}
      union select jsonb_path_query(v.data, '$.elements[*].after.asset') #>> '{}' from ${versions}
      union select r.snapshot_asset_id::text from canvas_requests r where r.space_id = ${spaceId} and r.snapshot_asset_id is not null`),
  );
  return new Set(rows.map((r) => Number(r.id)).filter((id) => Number.isInteger(id)));
}

/**
 * Deletes the assets of a Space that no live element, tombstone or version names and that have not
 * been touched for 24 hours. Returns how many it deleted. Runs in its own transaction, after the
 * write that deleted a canvas, pruned a version or purged a tombstone of an image has committed.
 */
export async function cleanupOrphanAssets(spaceId: string, now: Date = new Date()): Promise<number> {
  return (await removeOrphans(spaceId, now)).removed;
}

async function removeOrphans(spaceId: string, now: Date): Promise<UnusedImagesRemoved> {
  const cutoff = new Date(now.getTime() - ORPHAN_ASSET_HOURS * 3_600_000);
  return canvasTx("asset cleanup", async (tx) => {
    // Conflicts with the `for share` lock of a write that is about to name an asset, so the two never interleave.
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("no key update");
    const old = await tx
      .select({ id: canvasAssets.id, size: canvasAssets.size })
      .from(canvasAssets)
      .where(and(eq(canvasAssets.spaceId, spaceId), lt(canvasAssets.touchedAt, cutoff)));
    if (!old.length) return { removed: 0, bytes: 0 };
    const named = await namedAssetIds(tx, spaceId);
    const orphans = old.filter((o) => !named.has(o.id));
    const ids = orphans.map((o) => o.id);
    for (let i = 0; i < ids.length; i += 1000) await tx.delete(canvasAssets).where(inArray(canvasAssets.id, ids.slice(i, i + 1000)));
    return { removed: ids.length, bytes: orphans.reduce((n, o) => n + o.size, 0) };
  });
}

/**
 * "Remove unused images" on the Canvases page: the orphan cleanup, now, for the caller's Spaces (or
 * the ones named). Owner only. It keeps what the cleanup always keeps: an image that a version or a
 * removed element can still bring back, and one stored in the last 24 hours.
 */
export async function removeUnusedImages(access: Access, input: { spaces?: string[] } = {}, now: Date = new Date()): Promise<UnusedImagesRemoved> {
  requireOwnerAccess(access);
  const scope = effectiveSpaces(access, input.spaces);
  const held = await (await getDb()).selectDistinct({ spaceId: canvasAssets.spaceId }).from(canvasAssets);
  const done: UnusedImagesRemoved = { removed: 0, bytes: 0 };
  for (const { spaceId } of held) {
    if (scope !== "all" && !scope.includes(spaceId)) continue;
    const r = await removeOrphans(spaceId, now);
    done.removed += r.removed;
    done.bytes += r.bytes;
  }
  return done;
}

/** The cleanup for every Space that holds an asset, each in its own transaction. Runs before a full store refuses an upload. */
async function cleanupEverySpace(now: Date): Promise<void> {
  const rows = await (await getDb()).selectDistinct({ spaceId: canvasAssets.spaceId }).from(canvasAssets);
  for (const r of rows) await cleanupAfterWrite(r.spaceId, now);
}
