/**
 * Share links (docs/canvas/SPEC.md 5.14). The functions that serve a guest take the result of
 * `resolveShare` and never an `Access`: a link reaches its one canvas through them and nothing else.
 */
import { and, desc, eq, gt, gte, inArray, isNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { getDb, type Tx } from "../db";
import { canvasAssets, canvasElements, canvases, canvasRequests, canvasShares, canvasVersions, spaces, type CanvasRow, type CanvasShareRow } from "../db/schema";
import { Conflict, Forbidden, Invalid, NotFound, RateLimited } from "../errors";
import { parseShareToken, SHARE_ID_PATTERN, sharePath, shareToken } from "../share-token";
import {
  createShareInput,
  guestUploadInput,
  parseCanvas,
  parseGuestOpsInput,
  revokeShareInput,
  seqNumber,
  updateShareInput,
  type CreateShareInput,
  type GuestUploadInput,
  type UpdateShareInput,
} from "../validation";
import {
  CHAT_SHARE_MAX_SECONDS,
  CHAT_SHARE_REUSE_MIN_SECONDS,
  DEAD_SHARE_MEMORY_SECONDS,
  formatLimit,
  GUEST_MAX_LAYOUT_OPS_PER_BATCH,
  GUEST_MAX_OPS_PER_BATCH,
  GUEST_NAME_MAX,
  GUEST_UPLOAD_BYTES_PER_LINK,
  GUEST_UPLOADS_PER_10_MIN,
  GUEST_WRITES_PER_DAY,
  GUEST_WRITES_PER_MINUTE,
  MAX_CHAT_SHARES_PER_CANVAS,
  MAX_SHARES_PER_CANVAS,
  PAST_SHARE_DAYS,
  SHARE_ASSET_BYTES_PER_HOUR,
  SHARE_LAST_USED_MINUTES,
  SHARE_MAX_EXPIRY_SECONDS,
} from "@/lib/canvas/limits";
import { upgradeElement, type ErrorRule } from "@/lib/canvas/types";
import type {
  Access,
  AssetFileResult,
  AssetType,
  CanvasElement,
  CanvasShare,
  OpsResponse,
  RevokeResult,
  ShareChanges,
  ShareSeq,
  ShareSnapshot,
  Writer,
} from "@/lib/types";
import { etagMatches, prepareAsset, storeAssetTx } from "./canvas-assets";
import { changesSince } from "./canvas-changes";
import { applyOpsTx, liveElements, toElement, withCanvasWrite, writerOf, type ApplyOpsOptions } from "./canvas-elements";
import { assertNamedRoom, takeVersionTx } from "./canvas-versions";
import { assertNotArchived, canvasRead, canvasTx, cleanupAfterWrite, loadCanvas } from "./canvases";
import { isOwner, logActivity, randomBase32, requireOwnerAccess, rowsOf } from "./context";
import { freeAt, noteRequestChange, shareRequestsVersion } from "./request-pulse";

/**
 * A live link and its canvas. `version` is the pinned version of a frozen link, and null otherwise.
 * It reaches that one canvas through the functions below and nothing else.
 */
export type ResolvedShare = { share: CanvasShareRow; canvas: CanvasRow; version: { id: number; seq: number } | null };

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const INT4_MAX = 2_147_483_647;

const WRITE_WINDOW_MS = MINUTE;
const UPLOAD_WINDOW_MS = 10 * MINUTE;
const READ_WINDOW_MS = HOUR;
const SEQ_HOLD_MS = 2 * SECOND;
const READ_FLUSH_MS = 10 * SECOND;
const DEAD_MEMORY_MAX = 5000;

const CHAT_LINK_MESSAGE = "A chat can create view links that expire within 24 hours. Ask the owner for other links.";

const unavailable = () => new NotFound("Link not available");
/** The one 404 of a dead or wrong link, for the request routes of a link (section 15). */
export const linkUnavailable = unavailable;
const viewOnly = () => new Forbidden("This link is view only", { rule: "not_allowed" satisfies ErrorRule });

const stamp = (d: Date) => sql`${d.toISOString()}::timestamptz`;
const hasExpired = (share: { expiresAt: Date | null }, now: Date) => !!share.expiresAt && share.expiresAt.getTime() <= now.getTime();
const isActive = (share: { expiresAt: Date | null; revokedAt: Date | null }, now: Date) => !share.revokedAt && !hasExpired(share, now);
export const isActiveShare = isActive;
const activeAt = (now: Date) => and(isNull(canvasShares.revokedAt), or(isNull(canvasShares.expiresAt), gt(canvasShares.expiresAt, now)));

/** `7 days`, `1 hour`, `20 seconds`: the largest unit that fits. */
export function span(seconds: number, round: (n: number) => number = Math.round): string {
  const [size, unit] = seconds >= 86_400 ? [86_400, "day"] : seconds >= 3600 ? [3600, "hour"] : seconds >= 60 ? [60, "minute"] : [1, "second"];
  const n = Math.max(1, round(seconds / size));
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** A share read. A Drizzle error message holds the statement's parameters, so only its code is logged (5.1). */
const guarded = canvasRead;

// ── What one server instance remembers (5.14, 11.1 row 13) ───────────────────

/** True while `at` is at most `ms` before `now`. A time after `now` never counts. */
const within = (at: number, now: Date, ms: number) => now.getTime() >= at && now.getTime() - at < ms;

/** Share ids found revoked, expired or missing, with the time they were found. Those states are final. */
const deadShares = new Map<string, number>();
const heldSeqs = new Map<string, { at: number; value: ShareSeq }>();
/** Image bytes served through a link and not yet written to its row. */
const readCounters = new Map<string, { pending: number; flushedAt: number | null }>();

export function rememberDead(id: string, now: Date): void {
  if (deadShares.size >= DEAD_MEMORY_MAX) {
    for (const [key, at] of deadShares) if (!within(at, now, DEAD_SHARE_MEMORY_SECONDS * SECOND)) deadShares.delete(key);
    if (deadShares.size >= DEAD_MEMORY_MAX) deadShares.clear();
  }
  deadShares.set(id, now.getTime());
  heldSeqs.delete(id);
  readCounters.delete(id);
}

const knownDead = (id: string, now: Date) => {
  const at = deadShares.get(id);
  return at !== undefined && within(at, now, DEAD_SHARE_MEMORY_SECONDS * SECOND);
};

/** Drops everything this instance remembers about share links. For tests. */
export function forgetShareMemory(): void {
  deadShares.clear();
  heldSeqs.clear();
  readCounters.clear();
}

// ── Resolve ──────────────────────────────────────────────────────────────────

/**
 * One query. Every failure is the same 404 `Link not available`: a token that does not parse, a
 * missing, revoked or expired link, an archived canvas or Space, a frozen link without its version.
 * A link found revoked, expired or missing is answered from memory for the next 10 minutes.
 */
export async function resolveShare(token: string, now: Date = new Date()): Promise<ResolvedShare> {
  const id = parseShareToken(token);
  if (!id || knownDead(id, now)) throw unavailable();
  const [row] = await guarded("share link", async () =>
    (await getDb())
      .select({
        share: canvasShares,
        canvas: canvases,
        spaceArchivedAt: spaces.archivedAt,
        versionId: canvasVersions.id,
        versionSeq: canvasVersions.seq,
      })
      .from(canvasShares)
      .innerJoin(canvases, eq(canvases.id, canvasShares.canvasId))
      .innerJoin(spaces, eq(spaces.id, canvases.spaceId))
      .leftJoin(canvasVersions, and(eq(canvasVersions.id, canvasShares.versionId), eq(canvasVersions.canvasId, canvases.id)))
      .where(eq(canvasShares.id, id)),
  );
  if (!row || !isActive(row.share, now)) {
    rememberDead(id, now);
    throw unavailable();
  }
  // A restore brings these back, so they are not remembered.
  if (row.canvas.archivedAt || row.spaceArchivedAt) throw unavailable();
  const version = row.versionId === null || row.versionSeq === null ? null : { id: row.versionId, seq: row.versionSeq };
  if (row.share.frozen && !version) throw unavailable();

  const used = row.share.lastUsedAt?.getTime();
  if (used === undefined || now.getTime() - used > SHARE_LAST_USED_MINUTES * MINUTE) {
    const cutoff = new Date(now.getTime() - SHARE_LAST_USED_MINUTES * MINUTE);
    await guarded(row.canvas.ref, async () =>
      (await getDb())
        .update(canvasShares)
        .set({ lastUsedAt: now })
        .where(and(eq(canvasShares.id, id), or(isNull(canvasShares.lastUsedAt), lt(canvasShares.lastUsedAt, cutoff)))),
    );
  }
  return { share: row.share, canvas: row.canvas, version: row.share.frozen ? version : null };
}

// ── Links as the owner sees them ─────────────────────────────────────────────

function toShare(row: CanvasShareRow, now: Date): CanvasShare {
  return {
    id: row.id,
    mode: row.mode,
    label: row.label,
    token: shareToken(row.id),
    path: sharePath(row.id),
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    status: row.revokedAt ? "revoked" : hasExpired(row, now) ? "expired" : "active",
    frozen: row.frozen,
    versionId: row.versionId,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    lastWriteAt: row.lastWriteAt,
    uploadBytes: Number(row.uploadBytes),
    directRequests: row.directRequests,
  };
}

/** The new expiry an input asks for: a time, null for permanent, or undefined when it names none. */
function expiryOf(p: { expiresIn?: number; expiresAt?: Date | null }, now: Date): Date | null | undefined {
  if (p.expiresIn !== undefined) return new Date(now.getTime() + p.expiresIn * SECOND);
  if (!p.expiresAt) return p.expiresAt;
  const ahead = p.expiresAt.getTime() - now.getTime();
  if (ahead <= 0 || ahead > SHARE_MAX_EXPIRY_SECONDS * SECOND)
    throw new Invalid("expires_at must be a time in the future, at most 365 days ahead. Leave it out for a permanent link.");
  return p.expiresAt;
}

const expiryText = (expiresAt: Date | null, now: Date) =>
  expiresAt ? `expires in ${span((expiresAt.getTime() - now.getTime()) / SECOND)}` : "permanent";

const linkName = (share: { mode: string; label: string; frozen: boolean }) =>
  `${share.frozen ? "frozen " : ""}${share.mode} link${share.label ? ` "${share.label}"` : ""}`;

/** The share row of this canvas, locked. Taken after the canvas row, as the lock order of 5.9 says. */
async function lockShare(tx: Tx, canvas: CanvasRow, id: string): Promise<CanvasShareRow> {
  const missing = new NotFound(`Link not found on ${canvas.ref}`);
  if (typeof id !== "string" || !SHARE_ID_PATTERN.test(id)) throw missing;
  const [row] = await tx
    .select()
    .from(canvasShares)
    .where(and(eq(canvasShares.id, id), eq(canvasShares.canvasId, canvas.id)))
    .for("update");
  if (!row) throw missing;
  return row;
}

/** The version a new frozen link pins: an existing one, or a copy of the canvas as it is now. */
async function pinVersion(
  tx: Tx,
  canvas: CanvasRow,
  access: Access,
  p: { freeze?: boolean; versionId?: number; label?: string },
  now: Date,
  freed: () => void,
): Promise<number | null> {
  if (p.versionId !== undefined) {
    const [v] =
      p.versionId > INT4_MAX
        ? []
        : await tx
            .select({ id: canvasVersions.id, label: canvasVersions.label })
            .from(canvasVersions)
            .where(and(eq(canvasVersions.canvasId, canvas.id), eq(canvasVersions.id, p.versionId)));
    if (!v) throw new NotFound(`Version ${p.versionId} not found on ${canvas.ref}`);
    if (v.label === null) {
      // Pruning only looks at automatic versions, so a pinned version must be a named one (5.12).
      await assertNamedRoom(tx, canvas);
      await tx.update(canvasVersions).set({ label: "Pinned by a link" }).where(eq(canvasVersions.id, v.id));
    }
    return v.id;
  }
  if (!p.freeze) return null;
  const [newest] = await tx
    .select({ id: canvasVersions.id, seq: canvasVersions.seq, label: canvasVersions.label })
    .from(canvasVersions)
    .where(eq(canvasVersions.canvasId, canvas.id))
    .orderBy(desc(canvasVersions.id))
    .limit(1);
  // The canvas has not changed since a named copy: the link pins that one.
  if (newest && newest.seq === canvas.seq && newest.label !== null) return newest.id;
  // No day in the label: every list shows the version's own time beside it, in the reader's time zone.
  const taken = await takeVersionTx(tx, canvas, {
    reason: "share_freeze",
    actor: access.actor,
    label: p.label ? `Shared: ${p.label}` : "Shared copy",
    now,
  });
  if (taken.pruned) freed();
  return taken.id;
}

/**
 * Owner, or a chat for a view link of at most 24 hours. Returns `token` and `path`, never an absolute
 * URL. A chat gets its link that is still usable back, with `existing: true`.
 */
export async function createShare(access: Access, ref: string, input: CreateShareInput = {}, now: Date = new Date()): Promise<CanvasShare> {
  const p = parseCanvas(createShareInput, input ?? {});
  const revoked: string[] = [];
  const share = await withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    assertNotArchived(canvas, canvas.ref);
    const mode = p.mode ?? "view";
    const frozen = !!p.freeze || p.versionId !== undefined;
    const expiresAt = expiryOf(p, now) ?? null;
    const chat = !isOwner(access);
    const ofCanvas = eq(canvasShares.canvasId, canvas.id);
    const byChat = ne(canvasShares.createdBy, "owner");

    if (chat) {
      if (mode !== "view" || frozen || !expiresAt || expiresAt.getTime() - now.getTime() > CHAT_SHARE_MAX_SECONDS * SECOND)
        throw new Forbidden(CHAT_LINK_MESSAGE);
      // A retried call makes no second link.
      const [usable] = await tx
        .select()
        .from(canvasShares)
        .where(
          and(
            ofCanvas,
            byChat,
            eq(canvasShares.mode, "view"),
            eq(canvasShares.frozen, false),
            isNull(canvasShares.revokedAt),
            gte(canvasShares.expiresAt, new Date(now.getTime() + CHAT_SHARE_REUSE_MIN_SECONDS * SECOND)),
          ),
        )
        .orderBy(desc(canvasShares.createdAt), desc(canvasShares.id))
        .limit(1);
      if (usable) return { ...toShare(usable, now), existing: true };
    }

    const active = await tx
      .select({ id: canvasShares.id })
      .from(canvasShares)
      .where(and(ofCanvas, activeAt(now), chat ? byChat : eq(canvasShares.createdBy, "owner")))
      .orderBy(canvasShares.createdAt, canvasShares.id);
    if (chat) {
      // A chat cannot revoke a link, so its oldest ones make room.
      revoked.push(...active.slice(0, Math.max(0, active.length - MAX_CHAT_SHARES_PER_CANVAS + 1)).map((a) => a.id));
      if (revoked.length) await tx.update(canvasShares).set({ revokedAt: now }).where(inArray(canvasShares.id, revoked));
    } else if (active.length >= MAX_SHARES_PER_CANVAS) {
      throw new Invalid(`${canvas.ref} already has ${MAX_SHARES_PER_CANVAS} active links. Revoke one first.`);
    }

    const versionId = await pinVersion(tx, canvas, access, p, now, freed);
    const [row] = await tx
      .insert(canvasShares)
      .values({
        id: randomBase32(32),
        canvasId: canvas.id,
        mode,
        label: p.label ?? "",
        frozen,
        versionId,
        expiresAt,
        // Only the owner reaches here with a mode that can ask: a chat's link is always `view`.
        directRequests: !!p.directRequests && mode !== "view",
        createdBy: access.actor,
        createdAt: now,
      })
      .returning();
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Created ${mode === "view" || frozen ? "a" : "an"} ${frozen ? "frozen " : ""}${mode} link for ${canvas.ref} (${expiryText(expiresAt, now)})${
        revoked.length ? " and revoked the oldest link made by a chat" : ""
      }`,
    });
    return toShare(row, now);
  });
  for (const id of revoked) rememberDead(id, now);
  return share;
}

/**
 * Owner only. Every link of the canvas, newest first, after deleting those that were revoked or
 * expired more than 30 days ago. Works on an archived canvas.
 */
export async function listShares(access: Access, ref: string, now: Date = new Date()): Promise<CanvasShare[]> {
  const canvas = await guarded(ref, async () => loadCanvas(await getDb(), access, ref));
  requireOwnerAccess(access);
  const cutoff = new Date(now.getTime() - PAST_SHARE_DAYS * DAY);
  const rows = await guarded(canvas.ref, async () =>
    (await getDb()).select().from(canvasShares).where(eq(canvasShares.canvasId, canvas.id)).orderBy(desc(canvasShares.createdAt), desc(canvasShares.id)),
  );
  const past = (r: CanvasShareRow) => (!!r.revokedAt && r.revokedAt < cutoff) || (!!r.expiresAt && r.expiresAt < cutoff);
  if (rows.some(past))
    await withCanvasWrite(access, ref, now, async (tx, locked) => {
      await tx
        .delete(canvasShares)
        .where(and(eq(canvasShares.canvasId, locked.id), or(lt(canvasShares.revokedAt, cutoff), lt(canvasShares.expiresAt, cutoff))));
    });
  const shown = rows.filter((r) => !past(r));
  const edit = shown.filter((r) => r.mode === "edit").map((r) => r.id);
  const stored = edit.length
    ? await guarded(canvas.ref, async () =>
        (await getDb())
          .select({ shareId: canvasAssets.shareId, count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${canvasAssets.size}), 0)::float8` })
          .from(canvasAssets)
          .where(and(eq(canvasAssets.spaceId, canvas.spaceId), inArray(canvasAssets.shareId, edit)))
          .groupBy(canvasAssets.shareId),
      )
    : [];
  const images = new Map(stored.map((s) => [s.shareId, { count: Number(s.count), bytes: Number(s.bytes) }]));
  const asking = shown.filter((r) => r.mode !== "view").map((r) => r.id);
  const waiting = asking.length
    ? await guarded(canvas.ref, async () =>
        (await getDb())
          .select({ shareId: canvasRequests.shareId, count: sql<number>`count(*)::int` })
          .from(canvasRequests)
          .where(and(eq(canvasRequests.canvasId, canvas.id), inArray(canvasRequests.shareId, asking), eq(canvasRequests.status, "pending_approval")))
          .groupBy(canvasRequests.shareId),
      )
    : [];
  const pending = new Map(waiting.map((w) => [w.shareId, Number(w.count)]));
  return shown.map((r) => ({
    ...toShare(r, now),
    ...(r.mode === "edit" ? { images: images.get(r.id) ?? { count: 0, bytes: 0 } } : {}),
    ...(r.mode === "view" ? {} : { pendingRequests: pending.get(r.id) ?? 0 }),
  }));
}

/** Owner only. `expiresAt: null` makes the link permanent. A revoked or expired link cannot be extended. */
export async function updateShare(access: Access, ref: string, id: string, input: UpdateShareInput, now: Date = new Date()): Promise<CanvasShare> {
  const p = parseCanvas(updateShareInput, input ?? {});
  return withCanvasWrite(access, ref, now, async (tx, canvas) => {
    requireOwnerAccess(access);
    assertNotArchived(canvas, canvas.ref);
    const cur = await lockShare(tx, canvas, id);
    // Dropping these would answer 200 to a request the link did not follow, such as "make this edit link view only".
    if ((p.mode !== undefined && p.mode !== cur.mode) || (p.frozen !== undefined && p.frozen !== cur.frozen))
      throw new Invalid("The mode of a link and whether it is frozen cannot change. Revoke this link and create a new one.");
    if (cur.revokedAt) throw new Invalid("This link was revoked. Create a new one.");
    const wantsExpiry = p.expiresIn !== undefined || p.expiresAt !== undefined;
    // Dead links are remembered by the server and by whoever was told, so an expired one stays dead.
    if (wantsExpiry && hasExpired(cur, now)) throw new Invalid("This link has expired. Create a new one.");
    const expiry = expiryOf(p, now);

    if (p.directRequests && cur.mode === "view") throw new Invalid("A view link sends no requests. Create an ask or edit link.");
    if (p.directRequests && hasExpired(cur, now)) throw new Invalid("This link has expired. Create a new one.");

    const patch: { label?: string; expiresAt?: Date | null; directRequests?: boolean } = {};
    if (p.label !== undefined && p.label !== cur.label) patch.label = p.label;
    if (expiry !== undefined && (expiry?.getTime() ?? null) !== (cur.expiresAt?.getTime() ?? null)) patch.expiresAt = expiry;
    if (p.directRequests !== undefined && p.directRequests !== cur.directRequests) patch.directRequests = p.directRequests;
    const fields = Object.keys(patch).map((k) =>
      k === "expiresAt"
        ? `expiry: ${expiryText(patch.expiresAt ?? null, now)}`
        : k === "directRequests"
          ? patch.directRequests
            ? "requests go straight to the chat"
            : "requests wait for approval"
          : k,
    );
    if (!fields.length) return toShare(cur, now);

    const [row] = await tx.update(canvasShares).set(patch).where(eq(canvasShares.id, cur.id)).returning();
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Changed the ${linkName(row)} of ${canvas.ref} (${fields.join(", ")})`,
    });
    heldSeqs.delete(row.id);
    return toShare(row, now);
  });
}

/** Every asset id that a live element or a named version of the Space names. */
async function keptAssetIds(tx: Tx, spaceId: string): Promise<Set<number>> {
  const elements = sql`canvas_elements e join canvases c on c.id = e.canvas_id where c.space_id = ${spaceId} and e.deleted_at is null`;
  const versions = sql`canvas_versions v join canvases c on c.id = v.canvas_id where c.space_id = ${spaceId} and v.label is not null`;
  const rows = rowsOf<{ id: string | null }>(
    await tx.execute(sql`
      select e.props->>'asset' as id from ${elements}
      union select e.props->'before'->>'asset' from ${elements}
      union select e.props->'after'->>'asset' from ${elements}
      union select jsonb_path_query(v.data, '$.elements[*].asset') #>> '{}' from ${versions}
      union select jsonb_path_query(v.data, '$.elements[*].before.asset') #>> '{}' from ${versions}
      union select jsonb_path_query(v.data, '$.elements[*].after.asset') #>> '{}' from ${versions}
      union select r.snapshot_asset_id::text from canvas_requests r where r.space_id = ${spaceId} and r.snapshot_asset_id is not null`),
  );
  return new Set(rows.map((r) => Number(r.id)).filter((n) => Number.isInteger(n)));
}

const namesAsset = (props: AnyPgColumn, ids: string[]): SQL | undefined =>
  or(inArray(sql`${props}->>'asset'`, ids), inArray(sql`${props}->'before'->>'asset'`, ids), inArray(sql`${props}->'after'->>'asset'`, ids));

/**
 * Removes the live elements of the canvas that show an image which arrived through the link, then
 * deletes those images unless another live element or a named version of the Space still names one.
 */
async function removeLinkImages(
  tx: Tx,
  canvas: CanvasRow,
  access: Access,
  shareId: string,
  now: Date,
  freed: () => void,
): Promise<{ removedElements: number; removedAssets: number }> {
  const assets = await tx
    .select({ id: canvasAssets.id })
    .from(canvasAssets)
    .where(and(eq(canvasAssets.shareId, shareId), eq(canvasAssets.spaceId, canvas.spaceId)));
  if (!assets.length) return { removedElements: 0, removedAssets: 0 };
  const ids = assets.map((a) => a.id);
  const holders = await tx
    .select({ id: canvasElements.id })
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvas.id), isNull(canvasElements.deletedAt), namesAsset(canvasElements.props, ids.map(String))));
  let removedElements = 0;
  if (holders.length) {
    const res = await applyOpsTx(tx, canvas, writerOf(access), { ops: [{ op: "remove", ids: holders.map((h) => h.id) }] }, { now, outline: false, onAssetsFreed: freed });
    removedElements = res.removed.length;
  }
  // The orphan cleanup takes the same lock, and a write that is about to name an asset takes one that conflicts with it (5.13).
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, canvas.spaceId)).for("no key update");
  const kept = await keptAssetIds(tx, canvas.spaceId);
  const doomed = ids.filter((id) => !kept.has(id));
  for (let i = 0; i < doomed.length; i += 1000) await tx.delete(canvasAssets).where(inArray(canvasAssets.id, doomed.slice(i, i + 1000)));
  return { removedElements, removedAssets: doomed.length };
}

/**
 * Takes away what a link's guests asked and no chat has taken (15.4): a request that waits for
 * approval is deleted, because nobody but the owner ever saw it, and one that waits for a chat is
 * cancelled. A request a chat holds, and any that is finished, stays. Returns how many it touched.
 */
export async function purgeLinkRequestsTx(
  tx: Tx,
  canvasId: number,
  shareId: string,
  now: Date,
  freed: () => void = () => {},
  /** What the guest reads on a request that was cancelled here. */
  reason = "The link was revoked.",
): Promise<number> {
  const ofLink = and(eq(canvasRequests.canvasId, canvasId), eq(canvasRequests.shareId, shareId));
  const deleted = await tx
    .delete(canvasRequests)
    .where(and(ofLink, eq(canvasRequests.status, "pending_approval")))
    .returning({ snapshot: canvasRequests.snapshotAssetId });
  if (deleted.some((d) => d.snapshot !== null)) freed();
  const cancelled = await tx
    .update(canvasRequests)
    .set({ status: "cancelled", resolution: reason, closedAt: now, closedBy: "owner", updatedAt: now, claimedBy: null, claimedAt: null, leaseExpiresAt: null })
    .where(and(ofLink, freeAt(now)))
    .returning({ id: canvasRequests.id });
  if (deleted.length || cancelled.length) noteRequestChange();
  return deleted.length + cancelled.length;
}

/**
 * Owner only. The same for a link that stays, or one that is already revoked: `DELETE
 * /canvases/{ref}/shares/{id}/requests`.
 */
export async function purgeShareRequests(access: Access, ref: string, id: string, now: Date = new Date()): Promise<{ id: string; purgedRequests: number }> {
  return withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    requireOwnerAccess(access);
    const cur = await lockShare(tx, canvas, id);
    // The link may still be on: its guest must not read that it was turned off.
    const purgedRequests = await purgeLinkRequestsTx(tx, canvas.id, cur.id, now, freed, cur.revokedAt ? undefined : "The owner removed the waiting requests of this link.");
    if (purgedRequests)
      await logActivity(tx, access, {
        spaceId: canvas.spaceId,
        entityType: "canvas",
        entityRef: canvas.ref,
        action: "updated",
        summary: `Removed ${purgedRequests} waiting request${purgedRequests === 1 ? "" : "s"} sent through the ${linkName(cur)} of ${canvas.ref}`,
      });
    return { id: cur.id, purgedRequests };
  });
}

/**
 * Owner only. Cannot be undone. Works on an archived canvas, where `removeImages` is refused because
 * it changes elements.
 */
export async function revokeShare(
  access: Access,
  ref: string,
  id: string,
  input: { removeImages?: boolean; purgeRequests?: boolean } = {},
  now: Date = new Date(),
): Promise<RevokeResult> {
  const p = parseCanvas(revokeShareInput, input ?? {});
  const result = await withCanvasWrite(access, ref, now, async (tx, canvas, freed) => {
    requireOwnerAccess(access);
    if (p.removeImages) assertNotArchived(canvas, canvas.ref);
    const cur = await lockShare(tx, canvas, id);
    const removed =
      p.removeImages && cur.mode === "edit" ? await removeLinkImages(tx, canvas, access, cur.id, now, freed) : { removedElements: 0, removedAssets: 0 };
    const cleared = removed.removedElements > 0 || removed.removedAssets > 0;
    if (!cur.revokedAt) await tx.update(canvasShares).set({ revokedAt: now }).where(eq(canvasShares.id, cur.id));
    const purgedRequests = p.purgeRequests ? await purgeLinkRequestsTx(tx, canvas.id, cur.id, now, freed) : 0;
    if (!cur.revokedAt || cleared || purgedRequests > 0)
      await logActivity(tx, access, {
        spaceId: canvas.spaceId,
        entityType: "canvas",
        entityRef: canvas.ref,
        action: "updated",
        summary: `Revoked the ${linkName(cur)} of ${canvas.ref}${cleared ? " and removed the images added through it" : ""}${
          purgedRequests ? ` and removed ${purgedRequests} waiting request${purgedRequests === 1 ? "" : "s"} sent through it` : ""
        }`,
      });
    return { id: cur.id, revoked: true as const, ...removed, purgedRequests };
  });
  rememberDead(result.id, now);
  return result;
}

// ── What a link can read ─────────────────────────────────────────────────────

/** `owner`, `chat` or the full `guest:<name>`: a share response never holds the name of a chat. */
const publicActor = (actor: string) => (actor === "owner" || actor.startsWith("guest:") ? actor : "chat");
const publicElement = (e: CanvasElement): CanvasElement => ({ ...e, createdBy: publicActor(e.createdBy), updatedBy: publicActor(e.updatedBy) });

const secondsLeft = (expiresAt: Date | null, now: Date) => (expiresAt ? Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / SECOND)) : null);

/** The pinned version of a frozen link. A frozen link without one never falls back to the live canvas. */
function pinned(resolved: ResolvedShare): { id: number; seq: number } {
  if (!resolved.version) throw unavailable();
  return resolved.version;
}

/** A frozen link reads from its pinned version, through `upgradeElement`. */
export async function shareSnapshot(resolved: ResolvedShare, now: Date = new Date()): Promise<ShareSnapshot> {
  const { share, canvas } = resolved;
  // Computed from the server's own `now`: the page never compares `expiresAt` with the visitor's clock.
  const expiry = { expiresAt: share.expiresAt, expiresInSeconds: secondsLeft(share.expiresAt, now) };
  return guarded(canvas.ref, async () => {
    const q = await getDb();
    if (!share.frozen) {
      // `seq` was read with the canvas row, before the elements (5.10).
      const elements = await liveElements(q, canvas.id);
      return {
        title: canvas.title,
        description: canvas.description,
        mode: share.mode,
        frozen: false,
        frozenAt: null,
        ...expiry,
        seq: canvas.seq,
        elements: elements.map(publicElement),
      };
    }
    const version = pinned(resolved);
    const [row] = await q
      .select({ seq: canvasVersions.seq, data: canvasVersions.data, createdAt: canvasVersions.createdAt })
      .from(canvasVersions)
      .where(and(eq(canvasVersions.id, version.id), eq(canvasVersions.canvasId, canvas.id)));
    if (!row) throw unavailable();
    const { data } = row;
    return {
      title: data.title,
      description: data.description,
      mode: share.mode,
      frozen: true,
      frozenAt: row.createdAt,
      ...expiry,
      seq: row.seq,
      elements: data.elements.map((e) => publicElement(upgradeElement(data.format, e))),
    };
  });
}

/** True for a link that may send requests: `ask` or `edit`, and not frozen. */
export const canAsk = (share: { mode: string; frozen: boolean }) => share.mode !== "view" && !share.frozen;

/**
 * Costs no query on a view link: the `seq` came with `resolveShare`. A frozen link always answers its
 * version's `seq`. The answer is held for 2 seconds, see `heldShareSeq`.
 */
export async function shareSeq(resolved: ResolvedShare, now: Date = new Date()): Promise<ShareSeq> {
  const { share } = resolved;
  const value: ShareSeq = {
    seq: share.frozen ? pinned(resolved).seq : resolved.canvas.seq,
    mode: share.mode,
    expiresAt: share.expiresAt,
    expiresInSeconds: secondsLeft(share.expiresAt, now),
  };
  // A link that can ask also learns that one of its requests changed (15.6): one more small query, held like the rest.
  if (canAsk(share)) value.requests = { version: await guarded(resolved.canvas.ref, async () => shareRequestsVersion(await getDb(), share.id, now)) };
  heldSeqs.set(share.id, { at: now.getTime(), value });
  return value;
}

/**
 * The `shareSeq` answer this instance gave for the token in the last 2 seconds, or null. A route that
 * asks here before `resolveShare` spends one query per link every 2 seconds, however fast it is polled.
 */
export function heldShareSeq(token: string, now: Date = new Date()): ShareSeq | null {
  const id = parseShareToken(token);
  const held = id ? heldSeqs.get(id) : undefined;
  if (!id || !held) return null;
  if (!within(held.at, now, SEQ_HOLD_MS) || knownDead(id, now) || hasExpired(held.value, now)) {
    heldSeqs.delete(id);
    return null;
  }
  return { ...held.value, expiresInSeconds: secondsLeft(held.value.expiresAt, now) };
}

/** 403 `This link cannot do that` on a frozen link. Actors are reduced to `owner`, `chat` or `guest:<name>`. */
export async function shareChanges(resolved: ResolvedShare, since: number): Promise<ShareChanges> {
  const { share, canvas } = resolved;
  if (share.frozen) throw new Forbidden("This link cannot do that", { rule: "not_allowed" satisfies ErrorRule });
  const from = parseCanvas(seqNumber, since, "since");
  const feed = await guarded(canvas.ref, async () => changesSince(await getDb(), canvas, from));
  return {
    ...feed,
    canvas: { title: canvas.title, description: canvas.description },
    elements: feed.elements.map(publicElement),
    removed: feed.removed.map((r) => ({ ...r, by: publicActor(r.by) })),
    // A link that can ask learns here, too, that one of its requests changed (15.6).
    ...(canAsk(share) ? { requests: { version: await guarded(canvas.ref, async () => shareRequestsVersion(await getDb(), share.id)) } } : {}),
  };
}

/** Adds one served image to the link's one-hour window. The row is written at most once every 10 seconds. */
export async function countRead(share: CanvasShareRow, size: number, now: Date, name: string): Promise<void> {
  const windowOpen = !!share.readWindowStart && within(share.readWindowStart.getTime(), now, READ_WINDOW_MS);
  const counter = readCounters.get(share.id) ?? { pending: 0, flushedAt: null };
  readCounters.set(share.id, counter);
  if ((windowOpen ? share.readBytes : 0) + counter.pending + size > SHARE_ASSET_BYTES_PER_HOUR) {
    const left = (windowOpen ? share.readWindowStart!.getTime() + READ_WINDOW_MS - now.getTime() : READ_WINDOW_MS) / SECOND;
    throw new RateLimited(`Too many images loaded through this link. Try again in ${span(left, Math.ceil)}.`, left);
  }
  counter.pending += size;
  if (counter.flushedAt !== null && within(counter.flushedAt, now, READ_FLUSH_MS)) return;
  const bytes = counter.pending;
  counter.pending = 0;
  counter.flushedAt = now.getTime();
  const over = windowOver(canvasShares.readWindowStart, now, READ_WINDOW_MS);
  await guarded(name, async () =>
    (await getDb())
      .update(canvasShares)
      .set({
        readBytes: sql`case when ${over} then ${bytes} else ${canvasShares.readBytes} + ${bytes} end`,
        readWindowStart: sql`case when ${over} then ${stamp(now)} else ${canvasShares.readWindowStart} end`,
      })
      .where(eq(canvasShares.id, share.id)),
  );
}

/**
 * Only an asset that a live element of the canvas names, or for a frozen link an element of its
 * pinned version. Any other id is the 404 of a dead link. A 200 counts against the read limit.
 */
export async function shareAssetFile(
  resolved: ResolvedShare,
  id: number,
  opts: { ifNoneMatch?: string | null } = {},
  now: Date = new Date(),
): Promise<AssetFileResult> {
  const { share, canvas } = resolved;
  if (!Number.isInteger(id) || id < 1 || id > INT4_MAX) throw unavailable();
  const text = String(id);
  const named = share.frozen
    ? sql`exists (select 1 from canvas_versions v where v.id = ${pinned(resolved).id} and v.canvas_id = ${canvas.id} and jsonb_path_exists(v.data, '$.elements[*] ? (@.asset == $a || @.before.asset == $a || @.after.asset == $a)', jsonb_build_object('a', ${id}::int)))`
    : sql`exists (select 1 from canvas_elements e where e.canvas_id = ${canvas.id} and e.deleted_at is null and (e.props->>'asset' = ${text} or e.props->'before'->>'asset' = ${text} or e.props->'after'->>'asset' = ${text}))`;
  return guarded(canvas.ref, async () => {
    const q = await getDb();
    const [meta] = await q
      .select({ contentType: canvasAssets.contentType, filename: canvasAssets.filename, size: canvasAssets.size, sha256: canvasAssets.sha256 })
      .from(canvasAssets)
      .where(and(eq(canvasAssets.id, id), eq(canvasAssets.spaceId, canvas.spaceId), named));
    if (!meta) throw unavailable();
    const file = { contentType: meta.contentType as AssetType, filename: meta.filename, size: meta.size, sha256: meta.sha256 };
    if (etagMatches(opts.ifNoneMatch, meta.sha256)) return { notModified: true as const, ...file };
    await countRead(share, meta.size, now, canvas.ref);
    const [row] = await q
      .select({ data: canvasAssets.data })
      .from(canvasAssets)
      .where(and(eq(canvasAssets.id, id), eq(canvasAssets.spaceId, canvas.spaceId)));
    if (!row) throw unavailable();
    return { notModified: false as const, ...file, data: row.data };
  });
}

// ── What an edit link can write ──────────────────────────────────────────────

/**
 * `guest:<name>` from the percent-encoded `X-Guest-Name` header. The name keeps letters, digits,
 * spaces and `. _ ' -`, on one line of at most 40 characters, so it cannot pose as another actor or
 * hide what it says. Combining marks stay, at most 3 on a letter: without them a name in Devanagari
 * or Thai loses its vowel signs. Falls back to `guest:guest`, and never to the link's label.
 */
export function guestActor(guestName: string | null | undefined): string {
  let name = "";
  try {
    name = decodeURIComponent(guestName ?? "");
  } catch {
    name = "";
  }
  name = name
    .normalize("NFC")
    .replace(/\s/gu, " ")
    .replace(/[^\p{L}\p{N}\p{M} ._'-]/gu, "")
    .replace(/(?<![\p{L}\p{N}\p{M}])\p{M}+/gu, "")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/ +/g, " ")
    .trim();
  name = [...name].slice(0, GUEST_NAME_MAX).join("").trim();
  return `guest:${name || "guest"}`;
}

function assertEditLink(share: { mode: string; frozen: boolean }): void {
  if (share.mode !== "edit" || share.frozen) throw viewOnly();
}

/** True when the window that began at `start` is over, or never began. */
export function windowOver(start: AnyPgColumn, now: Date, ms: number): SQL {
  return sql`(${start} is null or ${start} <= ${stamp(new Date(now.getTime() - ms))})`;
}

export const waitSeconds = (start: Date | null, ms: number, now: Date) => Math.max(1, ((start?.getTime() ?? now.getTime()) + ms - now.getTime()) / SECOND);

/**
 * Counts one write request against the link's minute and its day. One statement that commits by
 * itself before the write, so a request that later fails still counts.
 */
async function countWrite(resolved: ResolvedShare, now: Date): Promise<void> {
  const minuteOver = windowOver(canvasShares.writeWindowStart, now, WRITE_WINDOW_MS);
  const dayOver = windowOver(canvasShares.writeDayStart, now, DAY);
  const [row] = await guarded(resolved.canvas.ref, async () =>
    (await getDb())
      .update(canvasShares)
      .set({
        writeCount: sql`case when ${minuteOver} then 1 else ${canvasShares.writeCount} + 1 end`,
        writeWindowStart: sql`case when ${minuteOver} then ${stamp(now)} else ${canvasShares.writeWindowStart} end`,
        writeDayCount: sql`case when ${dayOver} then 1 else ${canvasShares.writeDayCount} + 1 end`,
        writeDayStart: sql`case when ${dayOver} then ${stamp(now)} else ${canvasShares.writeDayStart} end`,
      })
      .where(eq(canvasShares.id, resolved.share.id))
      .returning({
        minute: canvasShares.writeCount,
        minuteStart: canvasShares.writeWindowStart,
        day: canvasShares.writeDayCount,
        dayStart: canvasShares.writeDayStart,
      }),
  );
  if (!row) throw unavailable();
  if (row.day > GUEST_WRITES_PER_DAY) {
    const wait = waitSeconds(row.dayStart, DAY, now);
    throw new RateLimited(`Too many changes through this link today. Try again in ${span(wait, Math.ceil)}.`, wait);
  }
  if (row.minute > GUEST_WRITES_PER_MINUTE) {
    const wait = waitSeconds(row.minuteStart, WRITE_WINDOW_MS, now);
    throw new RateLimited(`Too many changes through this link. Try again in ${span(wait, Math.ceil)}.`, wait);
  }
}

/** Counts one upload request against the link's ten minutes, the same way. */
async function countUpload(resolved: ResolvedShare, now: Date): Promise<void> {
  const over = windowOver(canvasShares.uploadWindowStart, now, UPLOAD_WINDOW_MS);
  const [row] = await guarded(resolved.canvas.ref, async () =>
    (await getDb())
      .update(canvasShares)
      .set({
        uploadCount: sql`case when ${over} then 1 else ${canvasShares.uploadCount} + 1 end`,
        uploadWindowStart: sql`case when ${over} then ${stamp(now)} else ${canvasShares.uploadWindowStart} end`,
      })
      .where(eq(canvasShares.id, resolved.share.id))
      .returning({ count: canvasShares.uploadCount, start: canvasShares.uploadWindowStart }),
  );
  if (!row) throw unavailable();
  if (row.count > GUEST_UPLOADS_PER_10_MIN) {
    const wait = waitSeconds(row.start, UPLOAD_WINDOW_MS, now);
    throw new RateLimited(`Too many uploads through this link. Try again in ${span(wait, Math.ceil)}.`, wait);
  }
}

/** No version id, no outline and no chat's name leave through a link. */
function publicResponse(res: OpsResponse): OpsResponse {
  const { seq, created, updated, removed, frames, warnings, elements } = res;
  return { seq, created, updated, removed, frames, warnings, version: null, ...(elements ? { elements: elements.map(publicElement) } : {}) };
}

/**
 * One write through an edit link: the canvas row is locked, then the share row, and both are judged
 * again as read under those locks. `fn` gets the guest options of 5.1 for `applyOpsTx`.
 */
async function guestWrite(
  resolved: ResolvedShare,
  now: Date,
  fn: (tx: Tx, canvas: CanvasRow, share: CanvasShareRow, opts: ApplyOpsOptions) => Promise<OpsResponse>,
): Promise<OpsResponse> {
  let cleanup = false;
  let died = false;
  try {
    const res = await canvasTx(resolved.canvas.ref, async (tx) => {
      const [canvas] = await tx.select().from(canvases).where(eq(canvases.id, resolved.canvas.id)).for("update");
      if (!canvas || canvas.archivedAt) throw unavailable();
      const [share] = await tx.select().from(canvasShares).where(eq(canvasShares.id, resolved.share.id)).for("update");
      if (!share || !isActive(share, now)) {
        died = true;
        throw unavailable();
      }
      if (share.canvasId !== canvas.id) throw unavailable();
      assertEditLink(share);
      return fn(tx, canvas, share, {
        allowedOps: ["set", "remove", "layout"],
        maxOps: GUEST_MAX_OPS_PER_BATCH,
        maxLayoutOps: GUEST_MAX_LAYOUT_OPS_PER_BATCH,
        assetScope: "canvas",
        displayName: "this canvas",
        share: { id: share.id, label: share.label, createdAt: share.createdAt, lastWriteAt: share.lastWriteAt },
        now,
        outline: false,
        elements: true,
        onAssetsFreed: () => {
          cleanup = true;
        },
      });
    });
    if (cleanup) await cleanupAfterWrite(resolved.canvas.spaceId, now);
    return publicResponse(res);
  } catch (err) {
    if (died) rememberDead(resolved.share.id, now);
    throw err;
  }
}

/** `body` is the unparsed request body: a strict `{ops}`. 403 `This link is view only` unless the link is `edit`. */
export async function shareApplyOps(resolved: ResolvedShare, guestName: string | null, body: unknown, now: Date = new Date()): Promise<OpsResponse> {
  assertEditLink(resolved.share);
  await countWrite(resolved, now);
  const parsed = parseGuestOpsInput(body);
  const writer: Writer = { actor: guestActor(guestName), role: "guest" };
  return guestWrite(resolved, now, (tx, canvas, _share, opts) => applyOpsTx(tx, canvas, writer, parsed, opts));
}

/**
 * Stores the image and creates its `image` element in one transaction, so a guest never holds an
 * asset id that nothing on the canvas names. A repeat with the same `id` and the same image returns
 * the element that is there.
 */
export async function shareUploadImage(
  resolved: ResolvedShare,
  guestName: string | null,
  input: { data: Uint8Array } & GuestUploadInput,
  now: Date = new Date(),
): Promise<OpsResponse> {
  assertEditLink(resolved.share);
  await countUpload(resolved, now);
  const { data, ...fields } = input ?? {};
  const p = parseCanvas(guestUploadInput, fields);
  const image = prepareAsset(data, { filename: p.filename, guest: true });
  const writer: Writer = { actor: guestActor(guestName), role: "guest" };

  return guestWrite(resolved, now, async (tx, canvas, share, opts) => {
    if (p.id !== undefined) {
      const [there] = await tx
        .select()
        .from(canvasElements)
        .where(and(eq(canvasElements.canvasId, canvas.id), eq(canvasElements.id, p.id), isNull(canvasElements.deletedAt)));
      if (there) {
        const [same] = await tx
          .select({ id: canvasAssets.id })
          .from(canvasAssets)
          .where(and(eq(canvasAssets.spaceId, canvas.spaceId), eq(canvasAssets.sha256, image.sha256)));
        const el = toElement(there);
        // The first try landed and its response was lost.
        if (same && el.kind === "image" && el.asset === same.id)
          return { seq: canvas.seq, created: [], updated: [], removed: [], frames: el.frame === null ? [] : [el.frame], warnings: [], version: null, elements: [el] };
        throw new Conflict("An element with this id is already on this canvas. Send a new generated id.");
      }
    }
    if (share.uploadBytes + image.size > GUEST_UPLOAD_BYTES_PER_LINK)
      throw new Invalid(`This link has used its ${formatLimit(GUEST_UPLOAD_BYTES_PER_LINK)} of uploads.`);

    const stored = await storeAssetTx(tx, canvas.spaceId, image, { actor: writer.actor, now, shareId: share.id, guest: true });
    const op = {
      op: "set",
      kind: "image",
      asset: stored.id,
      alt: p.alt,
      ...(p.id === undefined ? {} : { id: p.id }),
      ...(p.frame === undefined ? {} : { frame: p.frame }),
      ...(p.x === undefined || p.y === undefined ? {} : { x: p.x, y: p.y }),
    };
    const res = await applyOpsTx(tx, canvas, writer, parseGuestOpsInput({ ops: [op] }), { ...opts, allowedAssets: [stored.id] });
    // A reused image counts too: the count is what the link put on the canvas.
    await tx
      .update(canvasShares)
      .set({ uploadBytes: sql`${canvasShares.uploadBytes} + ${image.size}` })
      .where(eq(canvasShares.id, share.id));
    return res;
  });
}
