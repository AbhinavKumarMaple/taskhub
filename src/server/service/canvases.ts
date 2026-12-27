/**
 * Canvas lifecycle (docs/canvas/SPEC.md 5.1 and 5.2).
 */
import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db";
import { canvasElements, canvases, spaces, type CanvasRow } from "../db/schema";
import { Forbidden, Invalid, isAppError, NotFound } from "../errors";
import {
  assertStorable,
  canvasRef,
  createCanvasInput,
  getCanvasInput,
  listCanvasesInput,
  listFoldersInput,
  parse,
  renameFolderInput,
  updateCanvasInput,
  type ListCanvasesInput,
} from "../validation";
import { folderKey, NO_FOLDER, normalizeFolder } from "@/lib/canvas/folders";
import { MAX_CANVASES_PER_SPACE } from "@/lib/canvas/limits";
import type { ErrorRule } from "@/lib/canvas/types";
import { fieldList } from "@/lib/field-labels";
import type { Access, CanvasElement, CanvasFolder, CanvasFull, CanvasSeq, CanvasSummary, FolderRename, FrameIndexEntry } from "@/lib/types";
import { cleanupOrphanAssets } from "./canvas-assets";
import { canvasRead, canvasTx, pgCode } from "./canvas-db";
import { canvasImageUsage, NO_IMAGES, type CanvasImageUsage } from "./canvas-storage";
import { toElement } from "./canvas-elements";
import { requestPulse } from "./request-pulse";
import {
  allWordsMatch,
  archivedFilter,
  assertSpace,
  diff,
  isOwner,
  loadSpace,
  logActivity,
  nextCounter,
  resolveCreateSpace,
  spaceRefCols,
  spaceScope,
  toSpaceRef,
} from "./context";

// ── Transactions and errors (5.1, 5.9) ───────────────────────────────────────

export { canvasDbError, canvasRead, canvasTx } from "./canvas-db";

/** Runs the orphan asset cleanup after a write committed. An error is logged and never fails that write. */
export async function cleanupAfterWrite(spaceId: string, now: Date): Promise<void> {
  try {
    await cleanupOrphanAssets(spaceId, now);
  } catch (err) {
    console.error(`canvas asset cleanup failed: ${pgCode(err) ?? (isAppError(err) ? err.code : "error")}`);
  }
}

/**
 * The canvas row, or 404 `Canvas CV-3 not found` when it is missing or outside the caller's Spaces.
 * With `forUpdate` it locks the row, and the Space check runs on the row read under that lock.
 */
export async function loadCanvas(q: DbOrTx, access: Access, ref: string, opts: { forUpdate?: boolean } = {}): Promise<CanvasRow> {
  const r = parse(canvasRef, ref);
  const query = q.select().from(canvases).where(eq(canvases.ref, r));
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  if (!row) throw new NotFound(`Canvas ${r} not found`);
  assertSpace(access, row.spaceId, `Canvas ${r} not found`);
  return row;
}

/** 400 when the canvas is archived: every write but the few of 5.1 stops here. `name` is the ref, or `this canvas`. */
export function assertNotArchived(canvas: { archivedAt: Date | null }, name: string): void {
  if (canvas.archivedAt) throw new Invalid(`${capitalise(name)} is archived. Restore it to edit.`, { rule: "archived" satisfies ErrorRule });
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ── Reading ──────────────────────────────────────────────────────────────────

const stamp = (d: Date) => sql`${d.toISOString()}::timestamptz`;

// Correlated on the outer row by name: inside a single-table select Drizzle prints a column without its table.
const summaryCols = (now: Date) => ({
  c: canvases,
  sp: spaceRefCols,
  frameCount: sql<number>`(select count(*)::int from canvas_elements e where e.canvas_id = "canvases"."id" and e.deleted_at is null and e.kind = 'frame')`,
  elementCount: sql<number>`(select count(*)::int from canvas_elements e where e.canvas_id = "canvases"."id" and e.deleted_at is null)`,
  elementSeq: sql<number>`(select coalesce(max(e.seq), 0)::int from canvas_elements e where e.canvas_id = "canvases"."id" and e.deleted_at is null)`,
  activeLinks: sql<number>`(select count(*)::int from canvas_shares s where s.canvas_id = "canvases"."id" and s.revoked_at is null and (s.expires_at is null or s.expires_at > ${stamp(now)}))`,
  pendingRequests: sql<number>`(select count(*)::int from canvas_requests r where r.canvas_id = "canvases"."id" and r.status = 'pending_approval')`,
});

type SummaryRow = {
  c: CanvasRow;
  sp: { id: string; name: string; color: string };
  frameCount: number;
  elementCount: number;
  elementSeq: number;
  activeLinks: number;
  pendingRequests: number;
};

/** `owner` is whether the reader is the owner: a chat never learns that a guest's request waits for approval (15.4). */
function toSummary(r: SummaryRow, owner: boolean, images: CanvasImageUsage = NO_IMAGES): CanvasSummary {
  return {
    id: r.c.id,
    ref: r.c.ref,
    space: toSpaceRef(r.sp),
    title: r.c.title,
    description: r.c.description,
    folder: r.c.folder,
    seq: r.c.seq,
    elementSeq: Number(r.elementSeq),
    frameCount: Number(r.frameCount),
    elementCount: Number(r.elementCount),
    activeLinks: Number(r.activeLinks),
    imageBytes: images.imageBytes,
    imageCount: images.imageCount,
    pendingRequests: owner ? Number(r.pendingRequests) : 0,
    createdBy: r.c.createdBy,
    updatedBy: r.c.updatedBy,
    createdAt: r.c.createdAt,
    updatedAt: r.c.updatedAt,
    archivedAt: r.c.archivedAt,
  };
}

function frameEntry(frame: Extract<CanvasElement, { kind: "frame" }>, stats: { elements: number; seq: number } | undefined): FrameIndexEntry {
  return {
    id: frame.id,
    title: frame.title,
    layout: frame.layout ?? "column",
    task: frame.task ?? null,
    x: frame.x,
    y: frame.y,
    w: frame.w,
    h: frame.h,
    elementCount: stats?.elements ?? 0,
    createdBy: frame.createdBy,
    createdAt: frame.createdAt,
    seq: Math.max(frame.seq, stats?.seq ?? 0),
  };
}

const byPlace = (a: FrameIndexEntry, b: FrameIndexEntry) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The canvas with its frames index. The canvas row is read first and the element rows second (5.10). */
async function full(q: DbOrTx, access: Access, id: number, opts: { include?: "elements"; now?: Date } = {}): Promise<CanvasFull> {
  const [r] = await q
    .select(summaryCols(opts.now ?? new Date()))
    .from(canvases)
    .innerJoin(spaces, eq(spaces.id, canvases.spaceId))
    .where(eq(canvases.id, id));
  if (!r) throw new NotFound("Canvas not found");
  const images = (await canvasImageUsage(q, [id])).get(id);
  const live = and(eq(canvasElements.canvasId, id), isNull(canvasElements.deletedAt));
  const stats = new Map<string | null, { elements: number; seq: number }>();
  let frames: Extract<CanvasElement, { kind: "frame" }>[];
  let elements: CanvasElement[] | undefined;
  if (opts.include === "elements") {
    elements = (await q.select().from(canvasElements).where(live)).map(toElement);
    frames = [];
    for (const e of elements) {
      if (e.kind === "frame") frames.push(e);
      else {
        const s = stats.get(e.frame) ?? { elements: 0, seq: 0 };
        stats.set(e.frame, { elements: s.elements + 1, seq: Math.max(s.seq, e.seq) });
      }
    }
  } else {
    const rows = await q.select().from(canvasElements).where(and(live, eq(canvasElements.kind, "frame")));
    frames = rows.map(toElement).filter((e) => e.kind === "frame");
    const grouped = await q
      .select({ frame: canvasElements.frame, elements: sql<number>`count(*)::int`, seq: sql<number>`max(${canvasElements.seq})::float8` })
      .from(canvasElements)
      .where(and(live, sql`${canvasElements.kind} <> 'frame'`))
      .groupBy(canvasElements.frame);
    for (const g of grouped) stats.set(g.frame, { elements: Number(g.elements), seq: Number(g.seq) });
  }
  return {
    ...toSummary(r, isOwner(access), images),
    frames: frames.map((f) => frameEntry(f, stats.get(f.id))).sort(byPlace),
    looseCount: stats.get(null)?.elements ?? 0,
    ...(elements ? { elements } : {}),
  };
}

// ── Folders (5.17) ───────────────────────────────────────────────────────────

/**
 * Canvases filed under this folder, case ignored. "" matches the canvases in no folder. Both sides
 * are lowercased by Postgres: JavaScript and Postgres do not agree on every letter (a final sigma,
 * the dotted capital I), and a name lowercased by one would then never match the other.
 */
const inFolder = (name: string) => sql`lower(${canvases.folder}) = lower(${normalizeFolder(name)}::text)`;

/**
 * The spelling a folder name takes in a Space: the one its other canvases already use (archived ones
 * included), else the name as given. `except` leaves one canvas out, so a canvas can respell a
 * folder only it is in.
 */
async function folderSpelling(tx: DbOrTx, spaceId: string, name: string, except?: number): Promise<string> {
  if (!name) return "";
  const [same] = await tx
    .select({ folder: canvases.folder })
    .from(canvases)
    .where(and(eq(canvases.spaceId, spaceId), inFolder(name), except === undefined ? undefined : ne(canvases.id, except)))
    .orderBy(canvases.id)
    .limit(1);
  return same?.folder ?? name;
}

/** The folders of the caller's Spaces that hold a canvas that is not archived, by Space name, then by folder name. */
export async function listCanvasFolders(access: Access, input: { spaces?: string | string[] } = {}): Promise<CanvasFolder[]> {
  const p = parse(listFoldersInput, input);
  return canvasRead("folders", async () => {
    const q = await getDb();
    const rows = await q
      .select({ sp: spaceRefCols, key: sql<string>`lower(${canvases.folder})`, name: sql<string>`min(${canvases.folder})`, n: sql<number>`count(*)::int` })
      .from(canvases)
      .innerJoin(spaces, eq(spaces.id, canvases.spaceId))
      .where(and(spaceScope(access, canvases.spaceId, p.spaces), isNull(canvases.archivedAt), ne(canvases.folder, "")))
      .groupBy(spaces.id, spaces.name, spaces.color, sql`lower(${canvases.folder})`);
    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
    return rows
      .map((r) => ({ space: toSpaceRef(r.sp), name: r.name, canvases: Number(r.n) }))
      .sort((a, b) => byName(a.space.name, b.space.name) || byName(a.space.id, b.space.id) || byName(a.name, b.name));
  });
}

/**
 * Renames a folder of one Space on every canvas in it, archived ones included. A `to` that names
 * another folder of the Space merges the two, and `to: ""` takes the canvases out of the folder.
 * No canvas's `seq` or change time moves: nothing on a canvas changed.
 */
export async function renameCanvasFolder(access: Access, input: { from: string; to: string | null; spaceId?: string }): Promise<FolderRename> {
  assertStorable(input);
  const p = parse(renameFolderInput, input);
  const spaceId = resolveCreateSpace(access, p.spaceId);
  return canvasTx("folders", async (tx) => {
    await lockSpace(tx, spaceId);
    const space = await loadSpace(tx, access, spaceId);
    const from = await folderSpelling(tx, spaceId, p.from);
    const filed = await tx.select({ id: canvases.id }).from(canvases).where(and(eq(canvases.spaceId, spaceId), inFolder(p.from)));
    if (!filed.length) throw new NotFound(`Folder "${p.from}" not found`);
    // Same folder: a new spelling for all of it. Another folder of the Space: its spelling, and the two merge.
    const [same] = p.to
      ? await tx.select({ id: canvases.id }).from(canvases).where(and(eq(canvases.spaceId, spaceId), inFolder(p.from), inFolder(p.to))).limit(1)
      : [];
    const to = same ? p.to : await folderSpelling(tx, spaceId, p.to);
    const done = { space: toSpaceRef(space), from, to, canvases: filed.length };
    const [differs] = await tx
      .select({ id: canvases.id })
      .from(canvases)
      .where(and(eq(canvases.spaceId, spaceId), inFolder(p.from), ne(canvases.folder, to)))
      .limit(1);
    if (!differs) return done;
    await tx.update(canvases).set({ folder: to }).where(and(eq(canvases.spaceId, spaceId), inFolder(p.from)));
    await logActivity(tx, access, {
      spaceId,
      entityType: "space",
      entityRef: spaceId,
      action: "updated",
      summary: to ? `Renamed canvas folder "${from}" to "${to}" (${filed.length} ${filed.length === 1 ? "canvas" : "canvases"})` : `Removed canvas folder "${from}" (${filed.length} ${filed.length === 1 ? "canvas" : "canvases"} kept)`,
      changes: { folder: { from, to: to || null } },
    });
    return done;
  });
}

/**
 * Newest change first. With `task`, only canvases that hold a live frame or compare with that task.
 * `images: false` leaves the image figures at 0 and skips their aggregate query, for a caller that
 * shows no sizes: the switcher of an open canvas, the sidebar's marks, the Archive page.
 */
export async function listCanvases(access: Access, input: ListCanvasesInput = {}, opts: { images?: boolean } = {}): Promise<CanvasSummary[]> {
  assertStorable(input);
  const p = parse(listCanvasesInput, input);
  return canvasRead("list", async () => {
    const q = await getDb();
    const holdsTask = p.task
      ? sql`exists (select 1 from canvas_elements e where e.canvas_id = "canvases"."id" and e.deleted_at is null and e.props->>'task' = ${p.task} and e.kind in ('frame', 'compare'))`
      : undefined;
    const rows = await q
      .select(summaryCols(new Date()))
      .from(canvases)
      .innerJoin(spaces, eq(spaces.id, canvases.spaceId))
      .where(
        and(
          spaceScope(access, canvases.spaceId, p.spaces),
          archivedFilter(canvases.archivedAt, p),
          allWordsMatch(p.q, [canvases.ref, canvases.title, canvases.description]),
          p.folder === undefined ? undefined : inFolder(folderKey(p.folder) === NO_FOLDER ? "" : p.folder),
          holdsTask,
        ),
      )
      .orderBy(desc(canvases.updatedAt), desc(canvases.id));
    // One aggregate query for the image figures of the whole list.
    const images = opts.images === false ? new Map<number, never>() : await canvasImageUsage(q, rows.map((r) => r.c.id));
    const out = rows.map((r) => toSummary(r, isOwner(access), images.get(r.c.id)));
    if (!p.task || !out.length) return out;

    const holders = await q
      .select({ canvasId: canvasElements.canvasId, id: canvasElements.id, kind: canvasElements.kind, frame: canvasElements.frame })
      .from(canvasElements)
      .where(
        and(
          inArray(canvasElements.canvasId, out.map((c) => c.id)),
          isNull(canvasElements.deletedAt),
          sql`${canvasElements.props}->>'task' = ${p.task}`,
          inArray(canvasElements.kind, ["frame", "compare"]),
        ),
      )
      .orderBy(canvasElements.createdAt, canvasElements.id);
    const keys = new Map<number, Set<string>>();
    for (const h of holders) {
      const key = h.kind === "frame" ? h.id : h.frame;
      if (key === null) continue;
      keys.set(h.canvasId, (keys.get(h.canvasId) ?? new Set()).add(key));
    }
    return out.map((c) => ({ ...c, frames: [...(keys.get(c.id) ?? [])] }));
  });
}

/** The canvas with its frames index. `include: "elements"` adds every live element, read after the canvas row. */
export async function getCanvas(access: Access, ref: string, opts: { include?: "elements" } = {}): Promise<CanvasFull> {
  const p = parse(getCanvasInput, opts);
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    return full(q, access, canvas.id, { include: p.include });
  });
}

/**
 * One single-row select, which the static view polls. For the owner a second small query adds
 * `requests`: the marker that moves when a request of the canvas changes, the counts and whether a
 * chat is connected (15.6). A chat gets `seq` and `archivedAt` alone.
 */
export async function getCanvasSeq(access: Access, ref: string, now: Date = new Date()): Promise<CanvasSeq> {
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    const out: CanvasSeq = { seq: canvas.seq, archivedAt: canvas.archivedAt };
    if (isOwner(access)) out.requests = await requestPulse(q, canvas, now);
    return out;
  });
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** Locks the Space row, so creates, restores and the asset cleanup of one Space run one after the other. */
async function lockSpace(tx: Tx, spaceId: string): Promise<void> {
  const [sp] = await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("no key update");
  if (!sp) throw new NotFound("Space not found");
}

async function assertRoom(tx: Tx, spaceId: string): Promise<void> {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(canvases)
    .where(and(eq(canvases.spaceId, spaceId), isNull(canvases.archivedAt)));
  if (Number(n) >= MAX_CANVASES_PER_SPACE)
    throw new Invalid(`This Space already has ${MAX_CANVASES_PER_SPACE} canvases. Archive one first.`);
}

/** A chat that names the title of a canvas the Space already has gets that canvas, with `existing: true`. */
export async function createCanvas(
  access: Access,
  input: { title: string; description?: string; folder?: string | null; spaceId?: string },
): Promise<CanvasFull> {
  assertStorable(input);
  const p = parse(createCanvasInput, input);
  const spaceId = resolveCreateSpace(access, p.spaceId);
  const made = await canvasTx("(new)", async (tx) => {
    await lockSpace(tx, spaceId);
    if (!isOwner(access)) {
      const [same] = await tx
        .select({ id: canvases.id })
        .from(canvases)
        .where(and(eq(canvases.spaceId, spaceId), isNull(canvases.archivedAt), sql`lower(${canvases.title}) = ${p.title.toLowerCase()}`))
        .orderBy(canvases.id)
        .limit(1);
      if (same) return { id: same.id, existing: true };
    }
    await assertRoom(tx, spaceId);
    const ref = `CV-${await nextCounter(tx, "canvas")}`;
    const [row] = await tx
      .insert(canvases)
      .values({
        ref,
        spaceId,
        title: p.title,
        description: p.description ?? "",
        folder: await folderSpelling(tx, spaceId, p.folder ?? ""),
        createdBy: access.actor,
        updatedBy: access.actor,
      })
      .returning();
    await logActivity(tx, access, {
      spaceId,
      entityType: "canvas",
      entityRef: ref,
      action: "created",
      summary: `Created canvas ${ref} "${row.title}"`,
      changes: { title: { from: null, to: row.title }, ...(row.folder ? { folder: { from: null, to: row.folder } } : {}) },
    });
    return { id: row.id, existing: false };
  });
  const canvas = await canvasRead("(new)", async () => full(await getDb(), access, made.id));
  return made.existing ? { ...canvas, existing: true } : canvas;
}

/**
 * Renames, and files the canvas under a folder. A change of folder alone is not a change to the
 * canvas: `seq`, the change time and "changed by" stay, so moving canvases about does not reorder the list.
 */
export async function updateCanvas(
  access: Access,
  ref: string,
  input: { title?: string; description?: string; folder?: string | null },
): Promise<CanvasFull> {
  assertStorable(input);
  const p = parse(updateCanvasInput, input);
  const id = await canvasTx(ref, async (tx) => {
    const cur = await loadCanvas(tx, access, ref, { forUpdate: true });
    assertNotArchived(cur, cur.ref);
    if (p.folder !== undefined) p.folder = await folderSpelling(tx, cur.spaceId, p.folder, cur.id);
    const changes = diff(cur, p);
    if (!Object.keys(changes).length) return cur.id;
    const content = Object.keys(changes).some((k) => k !== "folder");
    await tx
      .update(canvases)
      .set(content ? { ...p, seq: cur.seq + 1, updatedBy: access.actor, updatedAt: new Date() } : { folder: p.folder })
      .where(eq(canvases.id, cur.id));
    // keep a long description out of the diff
    if (changes.description) changes.description = { from: `${cur.description.length} chars`, to: `${(p.description ?? "").length} chars` };
    await logActivity(tx, access, {
      spaceId: cur.spaceId,
      entityType: "canvas",
      entityRef: cur.ref,
      action: "updated",
      summary: `Updated canvas ${cur.ref} (${fieldList(Object.keys(changes))})`,
      changes,
    });
    return cur.id;
  });
  return canvasRead(ref, async () => full(await getDb(), access, id));
}

async function setArchived(access: Access, ref: string, archived: boolean): Promise<CanvasFull> {
  const id = await canvasTx(ref, async (tx) => {
    const cur = await loadCanvas(tx, access, ref, { forUpdate: true });
    if (!!cur.archivedAt === archived) return cur.id;
    if (!archived) {
      await lockSpace(tx, cur.spaceId);
      await assertRoom(tx, cur.spaceId);
    }
    const now = new Date();
    await tx
      .update(canvases)
      .set({ archivedAt: archived ? now : null, seq: cur.seq + 1, updatedBy: access.actor, updatedAt: now })
      .where(eq(canvases.id, cur.id));
    await logActivity(tx, access, {
      spaceId: cur.spaceId,
      entityType: "canvas",
      entityRef: cur.ref,
      action: archived ? "archived" : "restored",
      summary: `${archived ? "Archived" : "Restored"} canvas ${cur.ref} "${cur.title}"`,
      changes: { archived: { from: !archived, to: archived } },
    });
    return cur.id;
  });
  return canvasRead(ref, async () => full(await getDb(), access, id));
}

export const archiveCanvas = (access: Access, ref: string) => setArchived(access, ref, true);
export const restoreCanvas = (access: Access, ref: string) => setArchived(access, ref, false);

/** Owner only, and only when archived. */
export async function deleteCanvas(access: Access, ref: string): Promise<{ ref: string; deleted: true }> {
  const now = new Date();
  const gone = await canvasTx(ref, async (tx) => {
    const cur = await loadCanvas(tx, access, ref, { forUpdate: true });
    if (!isOwner(access)) throw new Forbidden("Only the owner can delete a canvas for good. Archive it instead.");
    if (!cur.archivedAt) throw new Invalid(`Archive ${cur.ref} before deleting it`);
    await tx.delete(canvases).where(eq(canvases.id, cur.id));
    await logActivity(tx, access, {
      spaceId: cur.spaceId,
      entityType: "canvas",
      entityRef: cur.ref,
      action: "deleted",
      summary: `Deleted canvas ${cur.ref} "${cur.title}"`,
    });
    return { ref: cur.ref, spaceId: cur.spaceId };
  });
  await cleanupAfterWrite(gone.spaceId, now);
  return { ref: gone.ref, deleted: true };
}
