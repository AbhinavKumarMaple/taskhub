/**
 * Versions: full copies of a canvas's live elements (docs/canvas/SPEC.md 5.12).
 */
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db";
import { canvasElements, canvasShares, canvasVersions, type CanvasRow } from "../db/schema";
import { Conflict, Invalid, NotFound } from "../errors";
import { numericId, parse, parseCanvas, saveVersionInput } from "../validation";
import {
  AUTO_VERSION_DAYS,
  AUTO_VERSIONS_KEPT,
  formatBytes,
  formatLimit,
  MAX_NAMED_VERSIONS,
  MAX_VERSION_BYTES_PER_CANVAS,
} from "@/lib/canvas/limits";
import { ELEMENT_FORMAT, upgradeElement, type VersionData } from "@/lib/canvas/types";
import type { Access, CanvasVersion, CanvasVersionFull, RestoreResult, VersionReason } from "@/lib/types";
import { runBatch, toElement, withCanvasWrite, writerOf } from "./canvas-elements";
import { assetInfoFor, buildOutline, storedWarnings, svgIds } from "./canvas-outline";
import { assertNotArchived, canvasRead, loadCanvas } from "./canvases";
import { logActivity, requireOwnerAccess } from "./context";

const DAY_MS = 86_400_000;
const INT4_MAX = 2_147_483_647;
const utcDay = (d: Date) => d.toISOString().slice(0, 10);

const versionCols = (now: Date) => ({
  id: canvasVersions.id,
  seq: canvasVersions.seq,
  label: canvasVersions.label,
  reason: canvasVersions.reason,
  actor: canvasVersions.actor,
  elementCount: canvasVersions.elementCount,
  bytes: canvasVersions.bytes,
  createdAt: canvasVersions.createdAt,
  // A link that is neither revoked nor expired shows this version.
  pinned: sql<boolean>`exists (select 1 from canvas_shares s where s.version_id = "canvas_versions"."id" and s.revoked_at is null and (s.expires_at is null or s.expires_at > ${now.toISOString()}::timestamptz))`,
});

type VersionRow = Omit<CanvasVersion, "pinned"> & { pinned: unknown };
const toVersion = (r: VersionRow): CanvasVersion => ({ ...r, pinned: r.pinned === true || r.pinned === "t" || r.pinned === "true" });

async function versionOf(q: DbOrTx, canvas: CanvasRow, id: number, now: Date): Promise<CanvasVersion> {
  // A number the column cannot hold names no version. Asking the database would be a 500.
  const [row] =
    id > INT4_MAX
      ? []
      : await q
          .select(versionCols(now))
          .from(canvasVersions)
          .where(and(eq(canvasVersions.canvasId, canvas.id), eq(canvasVersions.id, id)));
  if (!row) throw new NotFound(`Version ${id} not found on ${canvas.ref}`);
  return toVersion(row);
}

export async function assertNamedRoom(tx: Tx, canvas: CanvasRow): Promise<void> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(canvasVersions)
    .where(and(eq(canvasVersions.canvasId, canvas.id), isNotNull(canvasVersions.label)));
  if (Number(n) >= MAX_NAMED_VERSIONS) throw new Invalid(`${canvas.ref} already has ${MAX_NAMED_VERSIONS} named versions. Delete one first.`);
}

/**
 * Keeps the newest 10 automatic versions and the first one taken on each of the last 7 UTC days,
 * then deletes the oldest automatic versions while the canvas's versions hold more than 20 MB.
 * Versions in `keep` stay. Returns how many it deleted.
 */
async function prune(tx: Tx, canvas: CanvasRow, now: Date, keep: ReadonlySet<number>, daily: boolean): Promise<number> {
  const autos = await tx
    .select({ id: canvasVersions.id, bytes: canvasVersions.bytes, createdAt: canvasVersions.createdAt })
    .from(canvasVersions)
    .where(and(eq(canvasVersions.canvasId, canvas.id), isNull(canvasVersions.label)))
    .orderBy(canvasVersions.id);
  const doomed = new Set<number>();
  if (daily) {
    const kept = new Set<number>([...keep, ...autos.slice(-AUTO_VERSIONS_KEPT).map((a) => a.id)]);
    const days = new Set(Array.from({ length: AUTO_VERSION_DAYS }, (_, i) => utcDay(new Date(now.getTime() - i * DAY_MS))));
    for (const a of autos) {
      const day = utcDay(a.createdAt);
      if (!days.delete(day)) continue;
      kept.add(a.id);
    }
    for (const a of autos) if (!kept.has(a.id)) doomed.add(a.id);
  }
  const [{ total }] = await tx
    .select({ total: sql<number>`coalesce(sum(${canvasVersions.bytes}), 0)::float8` })
    .from(canvasVersions)
    .where(eq(canvasVersions.canvasId, canvas.id));
  let bytes = Number(total) - autos.filter((a) => doomed.has(a.id)).reduce((sum, a) => sum + a.bytes, 0);
  for (const a of autos) {
    if (bytes <= MAX_VERSION_BYTES_PER_CANVAS) break;
    if (doomed.has(a.id) || keep.has(a.id)) continue;
    doomed.add(a.id);
    bytes -= a.bytes;
  }
  if (doomed.size) await tx.delete(canvasVersions).where(and(eq(canvasVersions.canvasId, canvas.id), inArray(canvasVersions.id, [...doomed])));
  if (bytes > MAX_VERSION_BYTES_PER_CANVAS && !daily)
    throw new Invalid(
      `The versions of ${canvas.ref} hold ${formatBytes(bytes)}; the limit is ${formatLimit(MAX_VERSION_BYTES_PER_CANVAS)}. Delete a named version first.`,
    );
  return doomed.size;
}

/**
 * Copies the live elements of a locked canvas into a version, then prunes automatic versions. When
 * the newest version already has the canvas's `seq`, nothing is taken and that version is returned,
 * labelled with `label` if one is given and it was automatic. A version in `keep` is exempt from the
 * pruning. `pruned` says how many versions were deleted, which is when the asset cleanup is due.
 */
export async function takeVersionTx(
  tx: Tx,
  canvas: CanvasRow,
  input: { reason: VersionReason; actor: string; label?: string; now: Date; keep?: number },
): Promise<{ id: number; taken: boolean; pruned: number }> {
  const named = input.label !== undefined;
  const [newest] = await tx
    .select({ id: canvasVersions.id, seq: canvasVersions.seq, label: canvasVersions.label })
    .from(canvasVersions)
    .where(eq(canvasVersions.canvasId, canvas.id))
    .orderBy(desc(canvasVersions.id))
    .limit(1);
  // The canvas has not changed since that copy.
  if (newest && newest.seq === canvas.seq && !(named && newest.label !== null)) {
    if (named) {
      await assertNamedRoom(tx, canvas);
      await tx.update(canvasVersions).set({ label: input.label }).where(eq(canvasVersions.id, newest.id));
    }
    return { id: newest.id, taken: false, pruned: 0 };
  }
  if (named) await assertNamedRoom(tx, canvas);

  const rows = await tx
    .select()
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvas.id), isNull(canvasElements.deletedAt)))
    .orderBy(canvasElements.createdAt, canvasElements.id);
  const data: VersionData = { format: ELEMENT_FORMAT, title: canvas.title, description: canvas.description, elements: rows.map(toElement) };
  const [row] = await tx
    .insert(canvasVersions)
    .values({
      canvasId: canvas.id,
      seq: canvas.seq,
      label: input.label ?? null,
      reason: input.reason,
      actor: input.actor,
      elementCount: rows.length,
      bytes: Buffer.byteLength(JSON.stringify(data), "utf8"),
      data,
      createdAt: input.now,
    })
    .returning({ id: canvasVersions.id });
  const keep = new Set([row.id, ...(input.keep === undefined ? [] : [input.keep])]);
  return { id: row.id, taken: true, pruned: await prune(tx, canvas, input.now, keep, !named) };
}

/** A named version. Owner and chats. */
export async function saveVersion(access: Access, ref: string, input: { label: string }): Promise<CanvasVersion> {
  const p = parseCanvas(saveVersionInput, input);
  const now = new Date();
  return withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    assertNotArchived(canvas, canvas.ref);
    const v = await takeVersionTx(tx, canvas, { reason: "manual", actor: access.actor, label: p.label, now });
    if (v.pruned) freed();
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Saved version "${p.label}" of ${canvas.ref}`,
    });
    return versionOf(tx, canvas, v.id, now);
  });
}

/** Newest first, without `data`. Works on an archived canvas. */
export async function listVersions(access: Access, ref: string): Promise<CanvasVersion[]> {
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    const rows = await q.select(versionCols(new Date())).from(canvasVersions).where(eq(canvasVersions.canvasId, canvas.id)).orderBy(desc(canvasVersions.id));
    return rows.map(toVersion);
  });
}

/** One version with its elements, read through `upgradeElement`. */
export async function getCanvasVersion(access: Access, ref: string, id: number): Promise<CanvasVersionFull> {
  const versionId = parse(numericId, id);
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    const version = await versionOf(q, canvas, versionId, new Date());
    const [{ data }] = await q.select({ data: canvasVersions.data }).from(canvasVersions).where(eq(canvasVersions.id, versionId));
    return { ...version, title: data.title, description: data.description, elements: data.elements.map((e) => upgradeElement(data.format, e)) };
  });
}

/**
 * The outline of one version, as text. The first line says which copy it is, so it is not read as
 * the canvas of today. Images get their `svg` mark and the warnings that need the stored file.
 */
export async function getVersionOutline(access: Access, ref: string, id: number): Promise<string> {
  const versionId = parse(numericId, id);
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    const version = await versionOf(q, canvas, versionId, new Date());
    const [{ data }] = await q.select({ data: canvasVersions.data }).from(canvasVersions).where(eq(canvasVersions.id, versionId));
    const elements = data.elements.map((e) => upgradeElement(data.format, e));
    const assets = await assetInfoFor(q, canvas.spaceId, elements);
    return buildOutline({ ref: `${canvas.ref} version ${version.id}`, title: data.title, seq: version.seq }, elements, {
      svgAssets: svgIds(assets),
      warnings: storedWarnings(elements, { assets }),
    });
  });
}

/** Owner only. Labelling an automatic version makes it a named one. */
export async function renameVersion(access: Access, ref: string, id: number, input: { label: string }): Promise<CanvasVersion> {
  const versionId = parse(numericId, id);
  const p = parseCanvas(saveVersionInput, input);
  const now = new Date();
  return withCanvasWrite(access, ref, now, async (tx, canvas) => {
    requireOwnerAccess(access);
    assertNotArchived(canvas, canvas.ref);
    const cur = await versionOf(tx, canvas, versionId, now);
    if (cur.label === p.label) return cur;
    if (cur.label === null) await assertNamedRoom(tx, canvas);
    await tx.update(canvasVersions).set({ label: p.label }).where(eq(canvasVersions.id, versionId));
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Named version ${versionId} of ${canvas.ref} "${p.label}"`,
    });
    return { ...cur, label: p.label };
  });
}

/** Owner only. Works on an archived canvas. 409 while a live link pins the version. */
export async function deleteVersion(access: Access, ref: string, id: number): Promise<{ id: number; deleted: true }> {
  const versionId = parse(numericId, id);
  const now = new Date();
  return withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    requireOwnerAccess(access);
    const cur = await versionOf(tx, canvas, versionId, now);
    if (cur.pinned) throw new Conflict("A share link shows this version. Revoke the link first.");
    // The links that pinned it are all revoked or expired. A frozen link never falls back to the live canvas.
    await tx
      .update(canvasShares)
      .set({ revokedAt: sql`coalesce(${canvasShares.revokedAt}, ${now.toISOString()}::timestamptz)`, versionId: null })
      .where(eq(canvasShares.versionId, versionId));
    await tx.delete(canvasVersions).where(eq(canvasVersions.id, versionId));
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Deleted version ${versionId}${cur.label === null ? "" : ` "${cur.label}"`} of ${canvas.ref}`,
    });
    freed();
    return { id: versionId, deleted: true as const };
  });
}

/** Owner only. A restore that changes a row takes a `restore` version of the current state first and returns it as `backup`. */
export async function restoreVersion(access: Access, ref: string, id: number): Promise<RestoreResult> {
  const versionId = parse(numericId, id);
  const now = new Date();
  return withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    requireOwnerAccess(access);
    assertNotArchived(canvas, canvas.ref);
    const cur = await versionOf(tx, canvas, versionId, now);
    const [{ data }] = await tx.select({ data: canvasVersions.data }).from(canvasVersions).where(eq(canvasVersions.id, versionId));
    const elements = data.elements.map((e) => upgradeElement(data.format, e));
    // The batch takes the `restore` version itself, and only when the restore changes a row (5.12).
    // Without `versionKeep`, restoring the oldest automatic version would prune it in this very step.
    // A canvas that already equals the version is its own way back.
    let backup = versionId;
    let skipped: RestoreResult["skipped"] = [];
    const res = await runBatch(
      tx,
      canvas,
      writerOf(access),
      { now, outline: false, onAssetsFreed: freed, versionReason: "restore", versionKeep: versionId, onVersion: (id) => (backup = id) },
      async (batch) => {
        skipped = await batch.restore(elements);
      },
    );
    if (res.seq !== canvas.seq)
      await logActivity(tx, access, {
        spaceId: canvas.spaceId,
        entityType: "canvas",
        entityRef: canvas.ref,
        action: "updated",
        summary: `Restored ${canvas.ref} to version ${versionId}${cur.label === null ? "" : ` "${cur.label}"`}`,
      });
    return { seq: res.seq, restored: [...res.created, ...res.updated], removed: res.removed, skipped, backup: { id: backup } };
  });
}
