/**
 * The one write path for elements (docs/canvas/SPEC.md 5.1, 5.3 to 5.7 and 5.9 to 5.11), and reading them.
 *
 * A write is a `Batch`: a working copy of the rows the ops touch, read under the canvas lock. Ops change
 * the working copy in order, and `finish` stores the net difference. `applyOpsTx` runs the four public
 * ops on it. Frame replace, compare and restore drive the same batch through `runBatch`.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db";
import { canvasAssets, canvasElements, canvases, canvasShares, spaces, tasks, type CanvasElementRow, type CanvasRow } from "../db/schema";
import { AppError, Conflict, Forbidden, Invalid, isAppError, NotFound } from "../errors";
import {
  assertPropsBytes,
  listElementsInput,
  mergeProps,
  parseCanvas,
  parseOpsInput,
  parseProps,
  splitSetOp,
  withOp,
  type ListElementsInput,
} from "../validation";
import { compareDefaultSize, graphNodeSize, imageDefaultSize, textHeightOf, type PixelSize } from "@/lib/canvas/estimate";
import { readingOrder, rowOrder, type Box, type Point, type Size } from "@/lib/canvas/geometry";
import { findCaseClash, generateId, guestMayCreateId, idProblem, RESERVED_ID } from "@/lib/canvas/ids";
import {
  AUTO_VERSION_REMOVE_THRESHOLD,
  CHILD_GAP,
  COORD_MAX,
  COORD_MIN,
  DEFAULT_SHAPE_SIZE,
  DEFAULT_SIZE,
  FRAME_HEADER,
  FRAME_PADDING,
  formatBytes,
  GUEST_EDIT_VERSION_MINUTES,
  MAX_CANVAS_PROPS_BYTES,
  MAX_ELEMENT_SIDE,
  MAX_ELEMENTS_PER_CANVAS,
  MAX_FRAMES_PER_CANVAS,
  MAX_GRAPH_EDGES,
  MAX_GRAPH_NODES,
  MAX_ID_LENGTH,
  MAX_LAYOUT_OPS_PER_BATCH,
  MAX_OPS_PER_BATCH,
  MAX_SUMMARY,
  MAX_TITLE,
  MAX_TOMBSTONES_PER_CANVAS,
  MAX_WARNINGS,
  MIN_SIZE,
  OUTLINE_WRITE_MAX_LINES,
  TOMBSTONE_DAYS,
} from "@/lib/canvas/limits";
import { ELEMENT_KINDS, isPersonActor, KIND_FIELDS, OP_NAMES, type ErrorRule, type ShapeName, type TextSize } from "@/lib/canvas/types";
import type {
  Access,
  CanvasElement,
  CanvasOp,
  CanvasWarning,
  ElementKind,
  ElementProps,
  ElementsResult,
  FlowDirection,
  FrameLayout,
  GraphOp,
  LayoutOp,
  OpName,
  OpsInput,
  OpsResponse,
  RemoveOp,
  SetOp,
  VersionReason,
  Writer,
} from "@/lib/types";
import { CHILD_ORIGIN, layoutFlow, lineUpFrames, placeChild, placeFrame, placeLoose, restack, shiftNeighbours, stackColumn, type FrameBox } from "./canvas-layout";
import {
  altWarnings,
  clipWarning,
  duplicateConnectorWarning,
  frameOverlapWarning,
  nearLimitWarning,
  overlapWarning,
  readOutline,
  sliderWarning,
  type AssetInfo,
} from "./canvas-outline";
import { heldForApproval } from "./canvas-storage";
import { takeVersionTx } from "./canvas-versions";
import { assertNotArchived, canvasRead, canvasTx, cleanupAfterWrite, loadCanvas } from "./canvases";
import { isOwner, logActivity } from "./context";

/** What a caller wants back beside the lists of ids. */
export type OpsResponseOptions = {
  /** Default true. `false` leaves the outline of the addressed frames out. */
  outline?: boolean;
  /** Default false. `true` adds the current form of every created and updated element. */
  elements?: boolean;
};

export type ApplyOpsOptions = OpsResponseOptions & {
  /** The one time used for every stamp and comparison of the call. */
  now?: Date;
  /** How messages name the canvas: its ref, or `this canvas` for a share caller. */
  displayName?: string;
  /** Ops this caller may send. Default all four. */
  allowedOps?: readonly OpName[];
  maxOps?: number;
  maxLayoutOps?: number;
  /** `canvas`: an `asset` must be one this canvas already names (5.14). Default `space`. */
  assetScope?: "space" | "canvas";
  /** With `assetScope: "canvas"`: asset ids this very call stored, which no element names yet. */
  allowedAssets?: readonly number[];
  /**
   * The share a guest writes through. A write that stores something sets the link's `last_write_at`,
   * and takes the `guest_edit` version with its activity row when the link has not written for an hour.
   */
  share?: { id: string; label: string; createdAt: Date; lastWriteAt: Date | null };
  /** An automatic version to take first when the batch changes a row, and the caller's own trigger for it. */
  versionReason?: VersionReason;
  /** A version the pruning after that automatic version must leave alone. */
  versionKeep?: number;
  /** Gets the id of the version that holds the state before the change: the one just taken, or the newest one when it already had this `seq`. */
  onVersion?: (id: number) => void;
  /** Removes elements made by a person too (5.7). Never overrides a lock. */
  force?: boolean;
  /**
   * Called inside the transaction when the write pruned a version or purged a tombstone that named an
   * image. The caller then runs the orphan asset cleanup after its commit (5.13).
   */
  onAssetsFreed?: () => void;
};

export type BatchOptions = ApplyOpsOptions & { ifSeq?: number; summary?: string };

/** Role `owner` when `isOwner(access)`, otherwise `chat`. */
export function writerOf(access: Access): Writer {
  return { actor: access.actor, role: isOwner(access) ? "owner" : "chat" };
}

const iso = (d: Date) => d.toISOString();

/** A row in the wire format of 3.6: columns and `props` joined into one flat object. */
export function toElement(row: CanvasElementRow): CanvasElement {
  const out: Record<string, unknown> = {
    id: row.id,
    kind: row.kind,
    frame: row.frame,
    x: row.x,
    y: row.y,
    w: row.w,
    h: row.h,
    z: row.z,
    locked: row.locked,
  };
  const props = (row.props ?? {}) as Record<string, unknown>;
  for (const key of KIND_FIELDS[row.kind]) if (Object.hasOwn(props, key) && props[key] != null) out[key] = props[key];
  out.seq = row.seq;
  out.createdBy = row.createdBy;
  out.createdAt = iso(row.createdAt);
  out.updatedBy = row.updatedBy;
  out.updatedAt = iso(row.updatedAt);
  return out as CanvasElement;
}

// ── The working copy ─────────────────────────────────────────────────────────

/** One element in the working copy. `props` is null while only its column fields have been read. */
export type WorkRow = {
  id: string;
  kind: ElementKind;
  frame: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  locked: boolean;
  props: Record<string, unknown> | null;
  seq: number;
  createdBy: string;
  createdAt: Date;
  updatedBy: string;
  updatedAt: Date;
  deletedAt: Date | null;
};

type SetOptions = {
  /** A layout that runs later in the same op positions the element. */
  noPlace?: boolean;
  /** The size to use when the caller sent none: a graph node is sized from its label. */
  size?: Size;
  /** The title of a new frame that came without one and whose key is not a task. */
  defaultTitle?: string;
};

export const TASK_REF = /^T-\d+(\.\d+)*$/;

// Small kinds come with their `props`: a connector's ends, and the asset ids a tombstone keeps.
const lightProps = sql<ElementProps | null>`case when ${canvasElements.kind} in ('connector', 'image', 'compare') then ${canvasElements.props} else null end`;
const lightCols = {
  id: canvasElements.id,
  kind: canvasElements.kind,
  frame: canvasElements.frame,
  x: canvasElements.x,
  y: canvasElements.y,
  w: canvasElements.w,
  h: canvasElements.h,
  z: canvasElements.z,
  locked: canvasElements.locked,
  props: lightProps,
  seq: canvasElements.seq,
  createdBy: canvasElements.createdBy,
  createdAt: canvasElements.createdAt,
  updatedBy: canvasElements.updatedBy,
  updatedAt: canvasElements.updatedAt,
  deletedAt: canvasElements.deletedAt,
};

const asObject = (v: unknown): Record<string, unknown> | null =>
  v === null || v === undefined ? null : ((typeof v === "string" ? JSON.parse(v) : v) as Record<string, unknown>);

/** Deep equality of JSON values. Postgres returns `jsonb` keys in its own order, so the order is ignored. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((v, i) => sameValue(v, (b as unknown[])[i]));
  const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** What a tombstone keeps of its `props`: the asset references and the task link, and nothing else (5.10). */
function tombstoneProps(kind: ElementKind, props: Record<string, unknown> | null): Record<string, unknown> {
  if (!props) return {};
  if (kind === "image") return props.asset === undefined ? {} : { asset: props.asset };
  const task = typeof props.task === "string" ? { task: props.task } : {};
  if (kind === "frame") return task;
  if (kind !== "compare") return {};
  const side = (v: unknown) => ({ asset: (v as { asset?: unknown } | undefined)?.asset });
  return { before: side(props.before), after: side(props.after), ...task };
}

function assetIdsOf(kind: ElementKind, props: Record<string, unknown> | null): number[] {
  if (!props) return [];
  const ids = kind === "image" ? [props.asset] : kind === "compare" ? [(props.before as { asset?: unknown })?.asset, (props.after as { asset?: unknown })?.asset] : [];
  return ids.filter((v): v is number => typeof v === "number");
}

const count = (n: number) => n.toLocaleString("en-US");
const bad = (message: string, rule: ErrorRule = "bad_value") => new Invalid(message, { rule });
const notAllowed = () => new Forbidden("This link cannot do that", { rule: "not_allowed" satisfies ErrorRule });
const creation = (order: ReadonlyMap<string, number>) => (a: WorkRow, b: WorkRow) =>
  a.createdAt.getTime() - b.createdAt.getTime() || (order.get(a.id) ?? -1) - (order.get(b.id) ?? -1) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const boxOf = (r: WorkRow): Box & { id: string } => ({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h });
/** `rowOrder` wants the wire format's ISO time. */
const inReadingOrder = (rows: WorkRow[]): WorkRow[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rowOrder(rows.map((r) => ({ id: r.id, x: r.x, y: r.y, z: r.z, createdAt: iso(r.createdAt) }))).map((o) => byId.get(o.id)!);
};

export class Batch {
  readonly now: Date;
  /** The ref, or `this canvas` for a share caller. */
  readonly name: string;
  readonly warnings: CanvasWarning[] = [];

  private readonly rows = new Map<string, WorkRow>();
  /** Each row as it was read. Null: the canvas has no row with that id. */
  private readonly orig = new Map<string, WorkRow | null>();
  private readonly partial = new Set<string>();
  private readonly framesLoaded = new Set<string>();
  private readonly connectorsLoaded = new Set<string>();
  private topLoaded = false;
  private everything = false;
  /** The order in which this batch created its elements, which all share one `created_at`. */
  private readonly order = new Map<string, number>();

  private ctx: { position: number; op: unknown } | null = null;
  private readonly touched = new Map<string, { position: number; op: unknown }>();
  /** Rows an op named or moved: when they change, the writer becomes their `updated_by`. */
  private readonly direct = new Set<string>();
  /** Every id a `set` named, changed or not. */
  private readonly named = new Set<string>();
  private readonly stamps = new Set<string>();
  private readonly moved = new Set<string>();
  private readonly fitFrames = new Set<string>();
  private readonly resizedFrames = new Set<string>();
  private readonly sentH = new Set<string>();
  private readonly textTouched = new Set<string>();
  private readonly connectorsTouched = new Set<string>();
  /** Connectors whose `from` end moved to another frame: only their derived `frame` is worked out again. */
  private readonly connectorsMoved = new Set<string>();
  /** Rows whose `props` an op wrote, for the warnings about their content. */
  private readonly propsTouched = new Set<string>();
  private readonly unplaced = new Set<string>();
  private readonly addressed = new Set<string>();
  private addressedLoose = false;
  private addressedAll = false;
  private readonly ifSeqIds = new Set<string>();
  private readonly ifSeqFrames = new Set<string>();
  private ifSeqAllFrames = false;
  private readonly triggers = new Set<VersionReason>();
  private readonly assets = new Map<number, AssetInfo | null>();
  private readonly taskTitles = new Map<string, string | null>();
  private spaceLocked = false;
  /** Restore writes rows whole and skips placement, fit, limits and warnings. */
  private plain = false;

  constructor(
    readonly tx: Tx,
    readonly canvas: CanvasRow,
    readonly writer: Writer,
    readonly opts: BatchOptions = {},
  ) {
    this.now = opts.now ?? new Date();
    this.name = opts.displayName ?? canvas.ref;
    if (opts.versionReason) this.triggers.add(opts.versionReason);
  }

  private get owner() {
    return this.writer.role === "owner";
  }
  private get chat() {
    return this.writer.role === "chat";
  }
  private get guest() {
    return this.writer.role === "guest";
  }

  // ── Reading into the working copy ──────────────────────────────────────────

  private where(...more: (SQL | undefined)[]) {
    return and(eq(canvasElements.canvasId, this.canvas.id), ...more);
  }

  private absorb(found: (Omit<WorkRow, "props"> & { props: unknown })[], full: boolean): void {
    for (const f of found) {
      const props = asObject(f.props);
      const known = this.orig.get(f.id);
      if (known === undefined) {
        const row: WorkRow = { ...f, props };
        this.orig.set(f.id, { ...row, props: props && structuredClone(props) });
        this.rows.set(f.id, row);
        if (props === null && !full) this.partial.add(f.id);
      } else if (known && known.props === null && props !== null) {
        known.props = structuredClone(props);
        const cur = this.rows.get(f.id);
        if (cur && cur.props === null) cur.props = props;
        this.partial.delete(f.id);
      }
    }
  }

  /** The rows with these ids, with their `props`, whether live or tombstones. */
  async getMany(ids: readonly string[]): Promise<void> {
    const need = [...new Set(ids)].filter((id) => !this.orig.has(id) || this.partial.has(id));
    if (!need.length || this.everything) {
      for (const id of need) if (!this.orig.has(id)) this.orig.set(id, null);
      return;
    }
    const found = await this.tx.select().from(canvasElements).where(this.where(inArray(canvasElements.id, need)));
    this.absorb(found, true);
    for (const id of need) {
      this.partial.delete(id);
      if (!this.orig.has(id)) this.orig.set(id, null);
    }
  }

  /** The row with its `props`, live or a tombstone, or undefined when the canvas has none. */
  async get(id: string): Promise<WorkRow | undefined> {
    await this.getMany([id]);
    return this.rows.get(id);
  }

  async live(id: string): Promise<WorkRow | undefined> {
    const row = await this.get(id);
    return row && !row.deletedAt ? row : undefined;
  }

  private liveRows(): WorkRow[] {
    return [...this.rows.values()].filter((r) => !r.deletedAt);
  }

  /** The live elements whose `frame` is this key, connectors included. */
  async frameRows(key: string): Promise<WorkRow[]> {
    if (!this.framesLoaded.has(key) && !this.everything) {
      this.framesLoaded.add(key);
      const found = await this.tx
        .select(lightCols)
        .from(canvasElements)
        .where(this.where(eq(canvasElements.frame, key), isNull(canvasElements.deletedAt)));
      this.absorb(found, false);
    }
    return this.liveRows().filter((r) => r.frame === key);
  }

  /** Every live frame and loose element, without connectors. */
  async topLevel(): Promise<WorkRow[]> {
    if (!this.topLoaded && !this.everything) {
      this.topLoaded = true;
      const found = await this.tx
        .select(lightCols)
        .from(canvasElements)
        .where(this.where(isNull(canvasElements.frame), isNull(canvasElements.deletedAt), sql`${canvasElements.kind} <> 'connector'`));
      this.absorb(found, false);
    }
    return this.liveRows().filter((r) => r.frame === null && r.kind !== "connector");
  }

  async frames(): Promise<WorkRow[]> {
    return (await this.topLevel()).filter((r) => r.kind === "frame").sort(creation(this.order));
  }

  /** The live connectors that start or end on one of these ids. */
  async connectorsAt(ids: readonly string[]): Promise<WorkRow[]> {
    const need = ids.filter((id) => !this.connectorsLoaded.has(id));
    if (need.length && !this.everything) {
      for (const id of need) this.connectorsLoaded.add(id);
      const found = await this.tx
        .select()
        .from(canvasElements)
        .where(
          this.where(
            eq(canvasElements.kind, "connector"),
            isNull(canvasElements.deletedAt),
            or(inArray(sql`${canvasElements.props}->>'from'`, need), inArray(sql`${canvasElements.props}->>'to'`, need)),
          ),
        );
      this.absorb(found, true);
    }
    const set = new Set(ids);
    return this.liveRows().filter((r) => r.kind === "connector" && r.props && (set.has(r.props.from as string) || set.has(r.props.to as string)));
  }

  /** Every row of the canvas with its `props`. A restore compares all of them. */
  async loadEverything(): Promise<void> {
    if (this.everything) return;
    const found = await this.tx.select().from(canvasElements).where(this.where());
    this.absorb(found, true);
    this.partial.clear();
    this.everything = true;
  }

  /** A live id that equals `id` when case is ignored, or null. */
  private async caseClash(id: string): Promise<string | null> {
    const inMemory = findCaseClash(id, this.liveRows().map((r) => r.id));
    if (inMemory || this.everything) return inMemory;
    const found = await this.tx
      .select({ id: canvasElements.id })
      .from(canvasElements)
      .where(this.where(isNull(canvasElements.deletedAt), sql`lower(${canvasElements.id}) = ${id.toLowerCase()}`, sql`${canvasElements.id} <> ${id}`));
    for (const f of found) if (await this.live(f.id)) return f.id;
    return null;
  }

  async didYouMean(id: string): Promise<string> {
    const clash = await this.caseClash(id);
    return clash ? ` Did you mean "${clash}"?` : "";
  }

  /** The title of a task of the canvas's Space, or null. A direct query: the ops code has no `Access`. */
  async taskTitle(ref: string): Promise<string | null> {
    const known = this.taskTitles.get(ref);
    if (known !== undefined) return known;
    const [t] = await this.tx
      .select({ title: tasks.title })
      .from(tasks)
      .where(and(eq(tasks.ref, ref), eq(tasks.spaceId, this.canvas.spaceId)));
    this.taskTitles.set(ref, t?.title ?? null);
    return t?.title ?? null;
  }

  private async assetInfo(ids: readonly number[]): Promise<void> {
    const need = [...new Set(ids)].filter((id) => !this.assets.has(id));
    if (!need.length) return;
    const found = await this.tx
      .select({ id: canvasAssets.id, width: canvasAssets.width, height: canvasAssets.height, filename: canvasAssets.filename, contentType: canvasAssets.contentType })
      .from(canvasAssets)
      .where(and(eq(canvasAssets.spaceId, this.canvas.spaceId), inArray(canvasAssets.id, need)));
    for (const f of found) this.assets.set(f.id, f);
    for (const id of need) if (!this.assets.has(id)) this.assets.set(id, null);
  }

  private knownAssets(): Map<number, AssetInfo> {
    return new Map([...this.assets].filter((e): e is [number, AssetInfo] => e[1] !== null));
  }

  private pixels(id: unknown): PixelSize {
    const a = typeof id === "number" ? this.assets.get(id) : null;
    return a && a.width && a.height ? { width: a.width, height: a.height } : null;
  }

  // ── Bookkeeping ────────────────────────────────────────────────────────────

  warn(w: CanvasWarning | null): void {
    if (w) this.warnings.push(w);
  }

  trigger(reason: VersionReason): void {
    this.triggers.add(reason);
  }

  /** The frame the outline of the response covers. */
  address(key: string | null): void {
    if (key === null) this.addressedLoose = true;
    else this.addressed.add(key);
  }

  checkSeq(ids: readonly string[]): void {
    for (const id of ids) this.ifSeqIds.add(id);
  }

  /** `if_seq` then covers the frame and every element in it, tombstones included. */
  checkSeqFrame(key: string): void {
    this.ifSeqFrames.add(key);
  }

  private touch(id: string): void {
    if (this.ctx && !this.touched.has(id)) this.touched.set(id, this.ctx);
  }

  /** The error with the op that touched `id` in front, when one did. */
  private blame<E extends AppError>(err: E, id: string): E {
    const by = this.touched.get(id);
    return by && err.extra?.op === undefined ? withOp(err, by.position, by.op) : err;
  }

  /** Runs `fn` as op number `position`. An error it throws names the op, and so does a later error about a row it touched. */
  async at<T>(position: number, op: CanvasOp, fn: () => Promise<T>): Promise<T> {
    this.ctx = { position, op };
    try {
      return await fn();
    } catch (err) {
      if (isAppError(err) && err.extra?.op === undefined) throw withOp(err, position, op);
      throw err;
    } finally {
      this.ctx = null;
    }
  }

  /** Runs one public op. */
  op(position: number, op: CanvasOp): Promise<unknown> {
    return this.at<unknown>(position, op, () => (op.op === "set" ? this.set(op) : op.op === "remove" ? this.remove(op) : op.op === "graph" ? this.graph(op) : this.layout(op)));
  }

  // ── set ────────────────────────────────────────────────────────────────────

  /** A live frame, or 400. */
  async frame(key: string): Promise<WorkRow> {
    const f = await this.live(key);
    if (f?.kind === "frame") return f;
    throw bad(`frame "${key}" does not exist on ${this.name}. Create it first, in this batch or an earlier one.${f ? "" : await this.didYouMean(key)}`, "frame_missing");
  }

  private lockedFrame(key: string): Conflict {
    return new Conflict(`frame "${key}" is locked by the owner.`, { rule: "locked" satisfies ErrorRule });
  }

  /** A frame replace, a `graph` or a `layout` on a locked frame is refused for a chat or guest. `force` does not change it. */
  assertUnlocked(frame: WorkRow | undefined): void {
    if (frame?.locked && !this.owner) throw this.lockedFrame(frame.id);
  }

  /** A chat or guest cannot add to, change or move anything in a locked frame. */
  private async assertFrameOpen(key: string | null): Promise<void> {
    if (this.owner || key === null) return;
    const f = await this.live(key);
    if (f?.locked) throw this.lockedFrame(key);
  }

  async set(op: SetOp, o: SetOptions = {}): Promise<WorkRow> {
    // Before any lookup: a 400 for an unknown task would tell a guest which task refs exist (5.14).
    if (this.guest && Object.hasOwn(op, "task")) throw notAllowed();
    let id = op.id;
    if (id === undefined) {
      if (!op.kind) throw bad("send an id, or a kind to create a new element.", "id_required");
      if (this.chat)
        throw bad(`send an id for the new ${op.kind}, for example "${op.kind === "note" ? "t12-why" : `t12-${op.kind}`}". An id makes a retry safe.`, "id_required");
      do id = generateId(op.kind);
      while (await this.get(id));
    }
    const stored = await this.get(id);
    this.touch(id);
    this.named.add(id);
    if (stored && !stored.deletedAt) return this.patch(stored, op, o);
    if (!op.kind)
      throw new NotFound(`element not found on ${this.name}. To create it, send its kind.${await this.didYouMean(id)}`, {
        rule: "element_missing" satisfies ErrorRule,
      });
    return this.create(id, op.kind, op, stored, o);
  }

  private async create(id: string, kind: ElementKind, op: SetOp, tombstone: WorkRow | undefined, o: SetOptions): Promise<WorkRow> {
    const clash = await this.caseClash(id);
    if (clash) throw new Conflict(`the id differs only by case from "${clash}".`, { rule: "id_case" satisfies ErrorRule });
    if (this.guest && !guestMayCreateId(id, kind, !!tombstone))
      throw bad("This link can only create elements with generated ids.", "guest_id");

    const { columns, props: patch } = splitSetOp(kind, op);
    if (!this.owner) {
      if (columns.locked) throw this.lockChange();
      delete columns.locked;
    }
    const frameKey = kind === "connector" ? null : (columns.frame ?? null);
    const frameRow = frameKey === null ? null : await this.frame(frameKey);
    if (frameRow?.locked && !this.owner) throw this.lockedFrame(frameRow.id);

    if (kind === "frame") {
      // A frame keyed by a task of the Space is linked to it without being told (3.7).
      if (!this.guest && patch.task === undefined && TASK_REF.test(id)) {
        const title = await this.taskTitle(id);
        if (title !== null) {
          patch.task = id;
          if (patch.title == null) patch.title = `${id} ${title}`.slice(0, MAX_TITLE).trim();
        }
      }
      if (patch.title == null && o.defaultTitle !== undefined) patch.title = o.defaultTitle;
    }
    // A guest may not send `task` (5.14), so a guest's undo of a delete, or "Put back", takes the link from the tombstone.
    const keptTask = tombstone?.kind === kind ? tombstone.props?.task : undefined;
    if (this.guest && (kind === "frame" || kind === "compare") && typeof keptTask === "string" && (await this.taskTitle(keptTask)) !== null) patch.task = keptTask;
    const props = parseProps(kind, mergeProps(kind, null, patch)) as Record<string, unknown>;
    assertPropsBytes(props);
    await this.checkRefs(kind, props, null);
    if (this.guest && kind === "frame" && props.layout === "flow") throw notAllowed();

    const sameKind = tombstone?.kind === kind;
    const row: WorkRow = {
      id,
      kind,
      frame: frameKey,
      x: 0,
      y: 0,
      w: 0,
      h: 0,
      z: 0,
      locked: columns.locked ?? false,
      props,
      seq: 0,
      // Putting an element back does not turn a chat's element into a person's (5.10).
      createdBy: sameKind ? tombstone.createdBy : this.writer.actor,
      createdAt: sameKind ? tombstone.createdAt : this.now,
      updatedBy: this.writer.actor,
      updatedAt: this.now,
      deletedAt: null,
    };
    this.rows.set(id, row);
    this.order.set(id, this.order.size);
    this.direct.add(id);
    this.propsTouched.add(id);
    if (kind === "connector") {
      this.connectorsTouched.add(id);
      return row;
    }

    const size = o.size ?? (await this.defaultSize(kind, props, patch));
    row.w = columns.w ?? size.w;
    // A picture that came with a width only keeps its ratio.
    const scaled = (kind === "image" || kind === "compare") && columns.w !== undefined && size.w > 0;
    row.h = columns.h ?? (scaled ? Math.max(MIN_SIZE[kind].h, Math.round((size.h * row.w) / size.w)) : size.h);
    if (columns.h === undefined) row.h = Math.max(row.h, textHeightOf(kind, props, row.w) ?? 0);
    else this.sentH.add(id);
    this.textTouched.add(id);

    row.z = columns.z ?? (await this.topZ(row)) + 1;
    if (columns.x !== undefined && columns.y !== undefined) {
      row.x = columns.x;
      row.y = columns.y;
    } else if (o.noPlace) this.unplaced.add(id);
    else await this.place(row, frameRow);
    this.moved.add(id);
    if (frameKey !== null) this.fitFrames.add(frameKey);
    this.address(kind === "frame" ? id : frameKey);
    return row;
  }

  private lockChange(): Forbidden {
    return new Forbidden(`only the owner can lock or unlock. Leave "locked" out.`, { rule: "not_allowed" satisfies ErrorRule });
  }

  private async patch(row: WorkRow, op: SetOp, o: SetOptions): Promise<WorkRow> {
    if (op.kind && op.kind !== row.kind) throw bad(`cannot change kind from ${row.kind} to ${op.kind}`, "kind_change");
    const { columns, props: patch } = splitSetOp(row.kind, op);
    if (!this.owner && columns.locked !== undefined) {
      // The stored value is ignored, so reading an element and sending it back works (5.3).
      if (columns.locked !== row.locked) throw this.lockChange();
      delete columns.locked;
    }
    const wasFrame = row.frame;
    let changed = false;
    let geometry = false;
    let textChanged = false;

    if (Object.keys(patch).length) {
      const stored = row.props ?? {};
      const merged = parseProps(row.kind, mergeProps(row.kind, stored, patch)) as Record<string, unknown>;
      if (!sameValue(merged, stored)) {
        assertPropsBytes(merged);
        await this.checkRefs(row.kind, merged, stored);
        if (this.guest && row.kind === "frame" && merged.layout === "flow" && stored.layout !== "flow") throw notAllowed();
        textChanged = (row.kind === "note" && merged.text !== stored.text) || (row.kind === "shape" && merged.label !== stored.label);
        if (row.kind === "connector" && (merged.from !== stored.from || merged.to !== stored.to)) this.connectorsTouched.add(row.id);
        row.props = merged;
        this.propsTouched.add(row.id);
        changed = true;
      }
    }

    if (row.kind !== "connector" && columns.frame !== undefined && columns.frame !== row.frame) {
      const target = columns.frame === null ? null : await this.frame(columns.frame);
      // Both frame rows get the new seq, so an `if_seq` check on either sees that an element left or came.
      if (row.frame !== null && (await this.live(row.frame))) this.stamps.add(row.frame);
      if (target) this.stamps.add(target.id);
      row.frame = columns.frame;
      for (const c of await this.connectorsAt([row.id])) if (c.props?.from === row.id) this.connectorsMoved.add(c.id);
      if (columns.z === undefined) row.z = (await this.topZ(row)) + 1;
      if (columns.x === undefined) {
        if (o.noPlace) this.unplaced.add(row.id);
        else await this.place(row, target);
      }
      changed = geometry = true;
    }
    if (columns.x !== undefined && columns.y !== undefined && (columns.x !== row.x || columns.y !== row.y)) {
      row.x = columns.x;
      row.y = columns.y;
      changed = geometry = true;
    }
    const w = columns.w ?? (textChanged ? o.size?.w : undefined);
    const h = columns.h ?? (textChanged ? o.size?.h : undefined);
    if (w !== undefined && w !== row.w) {
      row.w = w;
      changed = geometry = true;
    }
    if (h !== undefined && h !== row.h) {
      row.h = h;
      changed = geometry = true;
    }
    if (columns.h !== undefined) this.sentH.add(row.id);
    if (columns.z !== undefined && columns.z !== row.z) {
      row.z = columns.z;
      changed = true;
    }
    if (columns.locked !== undefined && columns.locked !== row.locked) {
      row.locked = columns.locked;
      changed = true;
    }
    if (textChanged) {
      this.textTouched.add(row.id);
      // The server never lowers `h` and never changes `w`. A locked element keeps its size.
      const needed = textHeightOf(row.kind, row.props ?? {}, row.w) ?? 0;
      if (columns.h === undefined && !row.locked && needed > row.h) {
        row.h = needed;
        geometry = true;
      }
    }

    if (changed && !this.owner) {
      if (row.locked) throw new Conflict("this element is locked by the owner.", { rule: "locked" satisfies ErrorRule });
      await this.assertFrameOpen(wasFrame);
      await this.assertFrameOpen(row.frame);
    }
    if (changed) this.direct.add(row.id);
    if (geometry && row.kind !== "connector") {
      this.moved.add(row.id);
      if (row.frame !== null) this.fitFrames.add(row.frame);
      if (row.kind === "frame" && (columns.w !== undefined || columns.h !== undefined)) {
        this.fitFrames.add(row.id);
        this.resizedFrames.add(row.id);
      }
    }
    this.checkSeq([row.id]);
    if (row.kind !== "connector") this.address(row.kind === "frame" ? row.id : row.frame);
    return row;
  }

  /** Checks only what the write newly names: a task, an asset. A stored reference that went stale blocks nothing. */
  private async checkRefs(kind: ElementKind, next: Record<string, unknown>, prev: Record<string, unknown> | null): Promise<void> {
    if ((kind === "frame" || kind === "compare") && typeof next.task === "string" && next.task !== prev?.task) {
      if ((await this.taskTitle(next.task)) === null) throw bad(`Task ${next.task} not found in this Space`, "task_missing");
    }
    const before = new Set(assetIdsOf(kind, prev));
    const named = assetIdsOf(kind, next).filter((id) => !before.has(id));
    if (!named.length) return;
    // The asset cleanup takes a conflicting lock on this row, so it cannot delete an asset between this check and the commit (5.13).
    if (!this.spaceLocked) {
      this.spaceLocked = true;
      await this.tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, this.canvas.spaceId)).for("share");
    }
    await this.assetInfo(named);
    for (const id of named) {
      if (!this.assets.get(id) || !(await this.guestMayName(id))) throw bad(`asset ${id} not found`, "asset_missing");
      // A chat cannot put the picture of a guest's unapproved request on a canvas, where it could then read it.
      if (this.writer.role === "chat" && (await heldForApproval(this.tx, this.canvas.spaceId, id))) throw bad(`asset ${id} not found`, "asset_missing");
    }
  }

  /** Through a share link an asset must already be on this canvas, or on a tombstone a guest left since the link was made. */
  private async guestMayName(asset: number): Promise<boolean> {
    if (this.opts.assetScope !== "canvas" || this.opts.allowedAssets?.includes(asset)) return true;
    if (this.liveRows().some((r) => assetIdsOf(r.kind, r.props).includes(asset))) return true;
    const text = String(asset);
    const share = this.opts.share;
    const [found] = await this.tx
      .select({ id: canvasElements.id })
      .from(canvasElements)
      .where(
        this.where(
          sql`(${canvasElements.props}->>'asset' = ${text} or ${canvasElements.props}->'before'->>'asset' = ${text} or ${canvasElements.props}->'after'->>'asset' = ${text})`,
          share
            ? sql`(${canvasElements.deletedAt} is null or (${canvasElements.deletedAt} > ${iso(share.createdAt)}::timestamptz and ${canvasElements.updatedBy} like 'guest:%'))`
            : isNull(canvasElements.deletedAt),
        ),
      )
      .limit(1);
    return !!found;
  }

  private async defaultSize(kind: ElementKind, props: Record<string, unknown>, sent: Record<string, unknown>): Promise<Size> {
    switch (kind) {
      case "frame":
        return DEFAULT_SIZE.frame;
      case "note":
        return DEFAULT_SIZE.note;
      case "shape":
        return DEFAULT_SHAPE_SIZE[(props.shape as ShapeName | undefined) ?? "rect"];
      case "chart":
        return DEFAULT_SIZE.chart;
      case "image": {
        const size = imageDefaultSize(this.pixels(props.asset));
        // A picture too tall for its box is cropped from the top, unless the caller chose the fit.
        if (size.fit && sent.fit === undefined) props.fit = size.fit;
        return size;
      }
      case "compare": {
        const before = (props.before as { asset: number }).asset;
        const after = (props.after as { asset: number }).asset;
        await this.assetInfo([before, after]);
        return compareDefaultSize(this.pixels(before), this.pixels(after), typeof props.note === "string" ? props.note : undefined);
      }
      default:
        return { w: 0, h: 0 };
    }
  }

  private async siblings(row: WorkRow): Promise<WorkRow[]> {
    const all = row.frame === null || row.kind === "frame" ? await this.topLevel() : await this.frameRows(row.frame);
    return all.filter((r) => r.id !== row.id && r.kind !== "connector" && !this.unplaced.has(r.id));
  }

  private async topZ(row: WorkRow): Promise<number> {
    return Math.max(0, ...(await this.siblings(row)).map((r) => r.z));
  }

  /** Puts an element that came without coordinates where its container's layout says (5.5). */
  private async place(row: WorkRow, frame: WorkRow | null): Promise<void> {
    const others = await this.siblings(row);
    let at: Point;
    if (row.kind === "frame") at = placeFrame(others.filter((r) => r.kind === "frame").sort(creation(this.order)), row);
    else if (frame) {
      const layout = ((frame.props?.layout as FrameLayout | undefined) ?? "column") satisfies FrameLayout;
      at = placeChild(layout, frame, others, row);
      if (layout === "flow" && row.kind === "shape")
        this.warn({
          code: "not_in_layout",
          id: row.id,
          message: `${row.id} was placed below the flowchart. Send x and y, or {"op":"layout","frame":"${frame.id}"} to lay the whole flowchart out again (this moves boxes placed by hand).`,
        });
    } else at = placeLoose(others);
    row.x = at.x;
    row.y = at.y;
  }

  // ── remove ─────────────────────────────────────────────────────────────────

  async remove(op: RemoveOp): Promise<void> {
    const ids = [...new Set([...(op.id === undefined ? [] : [op.id]), ...(op.ids ?? [])])];
    await this.getMany(ids);
    for (const id of ids) {
      this.touch(id);
      this.checkSeq([id]);
      const row = await this.live(id);
      if (!row) this.warn({ code: "already_removed", id, message: `${id} is not on ${this.name}, so there was nothing to remove.` });
      else await this.removeRow(row, { force: op.force });
    }
  }

  /**
   * Tombstones an element with what goes with it: the children of a frame, and every connector that loses an end.
   * `unlistedIn` is the frame of a `graph` or a frame replace that drops the element because its list
   * leaves it out: a lock on it is then reported by its id, since no op named it.
   */
  async removeRow(row: WorkRow, o: { force?: boolean; unlistedIn?: string } = {}): Promise<void> {
    if (row.deletedAt) return;
    const doomed = new Map<string, string | null>([[row.id, null]]);
    if (row.kind === "frame") {
      const children = await this.frameRows(row.id);
      const person = children.filter((c) => isPersonActor(c.createdBy));
      if (this.chat && person.length && !(o.force ?? this.opts.force))
        throw new Conflict(
          `Frame "${row.id}" holds ${count(person.length)} element${person.length === 1 ? "" : "s"} added by a person (${listIds(person.map((p) => p.id))}). Pass force to remove them too, or remove your own elements by id.`,
          { rule: "person_elements" satisfies ErrorRule },
        );
      for (const c of children) doomed.set(c.id, null);
      this.checkSeqFrame(row.id);
    }
    const ends = [...doomed.keys()].filter((id) => this.rows.get(id)?.kind !== "connector");
    for (const c of await this.connectorsAt(ends)) {
      if (doomed.has(c.id)) continue;
      const end = ends.includes(c.props?.from as string) ? (c.props?.from as string) : (c.props?.to as string);
      doomed.set(c.id, end);
    }
    for (const [id, via] of doomed) {
      const d = this.rows.get(id);
      if (!d || d.deletedAt) continue;
      await this.tombstone(d, id === row.id ? (o.unlistedIn ?? null) : (via ?? row.id), via !== null);
    }
    this.address(row.kind === "frame" ? row.id : row.frame);
  }

  private async tombstone(row: WorkRow, cascadedFrom: string | null, lostAnEnd: boolean): Promise<void> {
    if (!this.owner) {
      const lockedFrame = row.frame !== null && row.kind !== "frame" && (await this.live(row.frame))?.locked ? row.frame : null;
      if (cascadedFrom !== null && (row.locked || lockedFrame !== null))
        throw new Conflict(`this would also remove "${row.id}", which is locked by the owner.`, { rule: "locked_cascade" satisfies ErrorRule });
      if (row.locked) throw new Conflict("this element is locked by the owner.", { rule: "locked" satisfies ErrorRule });
      if (lockedFrame !== null) throw this.lockedFrame(lockedFrame);
    }
    if (this.chat && lostAnEnd && isPersonActor(row.createdBy))
      this.warn({
        code: "person_connector_removed",
        id: row.id,
        message: `${row.id}, a connector made by ${row.createdBy}, was removed because "${cascadedFrom}" was removed.`,
      });
    row.props = tombstoneProps(row.kind, row.props);
    row.x = row.y = row.w = row.h = row.z = 0;
    row.locked = false;
    row.deletedAt = this.now;
    row.updatedBy = this.writer.actor;
    this.direct.add(row.id);
    this.moved.delete(row.id);
    this.unplaced.delete(row.id);
    this.connectorsTouched.delete(row.id);
  }

  // ── graph ──────────────────────────────────────────────────────────────────

  async graph(op: GraphOp): Promise<void> {
    const key = op.frame;
    const before = await this.live(key);
    if (before && before.kind !== "frame") throw new Conflict(`"${key}" is a ${before.kind}, not a frame. Choose another frame key.`, { rule: "id_other_frame" satisfies ErrorRule });
    this.assertUnlocked(before);
    const held = before ? (await this.frameRows(key)).length > 0 : false;

    const frameOp: SetOp = { op: "set", id: key, layout: "flow" };
    if (!before) frameOp.kind = "frame";
    if (op.title !== undefined) frameOp.title = op.title;
    if (op.direction !== undefined) frameOp.direction = op.direction;
    if (op.task !== undefined) frameOp.task = op.task;
    const frame = await this.set(frameOp, { defaultTitle: key });

    await this.getMany([...op.nodes.map((n) => n.id), ...op.edges.map((e) => `${e.from}-${e.to}`)]);
    let structure = !!op.relayout;
    const nodeIds = new Set(op.nodes.map((n) => n.id));
    for (const node of op.nodes) {
      const cur = await this.live(node.id);
      if (cur && (cur.kind !== "shape" || cur.frame !== key)) {
        const where = cur.frame === key ? `by a ${cur.kind} in this frame` : cur.kind === "frame" ? "by a frame" : cur.frame === null ? "outside every frame" : `in frame "${cur.frame}"`;
        throw new Conflict(`id "${node.id}" is already used ${where}. Choose another id.`, { rule: "id_other_frame" satisfies ErrorRule });
      }
      const so: SetOp = { op: "set", id: node.id, label: node.label };
      if (!cur) Object.assign(so, { kind: "shape", frame: key });
      if (node.shape !== undefined) so.shape = node.shape;
      if (node.color !== undefined) so.color = node.color;
      if (node.size !== undefined) so.size = node.size;
      const shape = node.shape ?? (cur?.props?.shape as ShapeName | undefined);
      const size = node.size ?? (cur?.props?.size as TextSize | undefined);
      // A node is sized from its label when it is new and again whenever the label changes.
      await this.set(so, { noPlace: true, size: graphNodeSize(node.label, { shape, size }) });
      if (!cur) structure = true;
    }

    const taken = new Set<string>();
    for (const edge of op.edges) {
      let id = "";
      let existing: WorkRow | undefined;
      for (let n = 1; ; n++) {
        let candidate = n === 1 ? `${edge.from}-${edge.to}` : `${edge.from}-${edge.to}-${n}`;
        if (candidate.length > MAX_ID_LENGTH) candidate = `e-${createHash("sha256").update(`${edge.from}\n${edge.to}\n${n}`).digest("hex").slice(0, 10)}`;
        if (taken.has(candidate)) continue;
        const cur = await this.live(candidate);
        const mine = cur?.kind === "connector" && cur.frame === key && cur.props?.from === edge.from && cur.props?.to === edge.to;
        if (cur ? !mine : nodeIds.has(candidate)) continue;
        id = candidate;
        existing = cur;
        break;
      }
      taken.add(id);
      const so: SetOp = { ...edge, op: "set", id };
      if (!existing) {
        so.kind = "connector";
        structure = true;
      }
      await this.set(so);
    }

    const unlisted = (await this.frameRows(key)).filter((r) => (r.kind === "shape" || r.kind === "connector") && !nodeIds.has(r.id) && !taken.has(r.id));
    const kept = this.chat ? unlisted.filter((r) => isPersonActor(r.createdBy)) : [];
    for (const r of unlisted) {
      if (kept.includes(r) || r.deletedAt) continue;
      await this.removeRow(r, { force: true, unlistedIn: key });
      structure = true;
    }
    this.warnKept(kept.filter((r) => !r.deletedAt).map((r) => r.id));

    if (structure) {
      const children = (await this.frameRows(key)).filter((r) => r.kind !== "connector");
      await this.flowLayout(frame, {
        nodes: op.nodes.map((n) => this.rows.get(n.id)!),
        edges: op.edges,
        stack: inReadingOrder(children.filter((r) => !nodeIds.has(r.id))),
      });
    }
    if (held) this.trigger("graph_replace");
    this.checkSeqFrame(key);
    this.address(key);
  }

  warnKept(ids: readonly string[]): void {
    if (ids.length)
      this.warn({ code: "kept_person_elements", message: `Kept ${count(ids.length)} element${ids.length === 1 ? "" : "s"} made by a person: ${listIds([...ids].sort())}.` });
  }

  private move(row: WorkRow, at: Point | undefined): boolean {
    this.unplaced.delete(row.id);
    if (!at || (row.x === at.x && row.y === at.y)) return false;
    row.x = at.x;
    row.y = at.y;
    this.moved.add(row.id);
    this.direct.add(row.id);
    this.touch(row.id);
    return true;
  }

  /** dagre over `nodes`, then `stack` in a column below the graph. Locked elements keep their place. Returns how many moved. */
  async flowLayout(frame: WorkRow, o: { nodes: WorkRow[]; edges: readonly { from: string; to: string }[]; stack: WorkRow[] }): Promise<number> {
    // dagre's cost grows faster than its input, and it runs inside the transaction that holds the canvas lock.
    if (o.nodes.length > MAX_GRAPH_NODES)
      throw bad(`frame "${frame.id}" has ${count(o.nodes.length)} shapes; layout handles at most ${MAX_GRAPH_NODES}.`, "layout_limit");
    if (o.edges.length > MAX_GRAPH_EDGES)
      throw bad(`frame "${frame.id}" has ${count(o.edges.length)} connectors; layout handles at most ${MAX_GRAPH_EDGES}.`, "layout_limit");
    const direction = ((frame.props?.direction as FlowDirection | undefined) ?? "LR") satisfies FlowDirection;
    const result = layoutFlow(o.nodes.map((n) => ({ id: n.id, w: n.w, h: n.h })), o.edges, direction);
    let moves = 0;
    for (const n of o.nodes) if (!n.locked && this.move(n, result.positions.get(n.id))) moves++;
    const bottom = Math.max(CHILD_ORIGIN.y, ...o.nodes.map((n) => n.y + n.h + CHILD_GAP));
    const fixed = [...o.nodes, ...o.stack.filter((s) => s.locked)].map(boxOf);
    const places = stackColumn(o.stack.filter((s) => !s.locked), o.nodes.length ? bottom : CHILD_ORIGIN.y, fixed);
    for (const s of o.stack) if (!s.locked && this.move(s, places.get(s.id))) moves++;
    this.fitFrames.add(frame.id);
    return moves;
  }

  // ── layout ─────────────────────────────────────────────────────────────────

  async layout(op: LayoutOp): Promise<void> {
    if (op.frame === undefined) {
      const frames = await this.frames();
      const places = lineUpFrames(frames.map((f) => ({ ...boxOf(f), locked: f.locked })));
      let moves = 0;
      for (const f of frames) if (this.move(f, places.get(f.id))) moves++;
      if (moves) this.trigger("layout");
      this.ifSeqAllFrames = true;
      this.addressedAll = true;
      return;
    }
    const frame = await this.frame(op.frame);
    this.assertUnlocked(frame);
    const layout = (frame.props?.layout as FrameLayout | undefined) ?? "column";
    if (layout === "free") throw bad(`frame "${frame.id}" has layout free, so there is nothing to lay out.`);
    const children = await this.frameRows(frame.id);
    const items = inReadingOrder(children.filter((r) => r.kind !== "connector"));
    let moves = 0;
    if (layout === "flow") {
      const shapes = items.filter((r) => r.kind === "shape");
      const ids = new Set(shapes.map((s) => s.id));
      const edges = children
        .filter((r) => r.kind === "connector" && ids.has(r.props?.from as string) && ids.has(r.props?.to as string))
        .map((r) => ({ from: r.props?.from as string, to: r.props?.to as string }));
      moves = await this.flowLayout(frame, { nodes: shapes, edges, stack: items.filter((r) => r.kind !== "shape") });
    } else {
      const places = restack(layout, frame, items.filter((r) => !r.locked), items.filter((r) => r.locked).map(boxOf));
      for (const r of items) if (!r.locked && this.move(r, places.get(r.id))) moves++;
      this.fitFrames.add(frame.id);
    }
    if (moves) this.trigger("layout");
    this.checkSeqFrame(frame.id);
    this.address(frame.id);
  }

  // ── restore (5.12) ─────────────────────────────────────────────────────────

  /**
   * Makes the canvas hold exactly these elements, each written whole. The rules for kind changes,
   * references, locks and a person's elements do not apply. Returns what was left out and why.
   */
  async restore(elements: readonly CanvasElement[]): Promise<{ id: string; reason: string }[]> {
    this.plain = true;
    await this.loadEverything();
    const skipped: { id: string; reason: string }[] = [];
    const keep = new Map<string, WorkRow>();
    for (const el of elements) {
      try {
        const problem = idProblem(el.id);
        if (problem) throw bad(problem);
        if (!ELEMENT_KINDS.includes(el.kind)) throw bad(`unknown kind ${JSON.stringify(el.kind)}`);
        const { columns, props } = splitSetOp(el.kind, { ...el, op: "set" });
        const checked = parseProps(el.kind, mergeProps(el.kind, null, props)) as Record<string, unknown>;
        const at = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v) : this.now);
        const connector = el.kind === "connector";
        keep.set(el.id, {
          id: el.id,
          kind: el.kind,
          frame: el.kind === "frame" ? null : (el.frame ?? null),
          x: connector ? 0 : (columns.x ?? 0),
          y: connector ? 0 : (columns.y ?? 0),
          w: connector ? 0 : (columns.w ?? 0),
          h: connector ? 0 : (columns.h ?? 0),
          z: connector ? 0 : (columns.z ?? 0),
          locked: columns.locked ?? false,
          props: checked,
          seq: 0,
          createdBy: typeof el.createdBy === "string" && el.createdBy ? el.createdBy : this.writer.actor,
          createdAt: at(el.createdAt),
          updatedBy: typeof el.updatedBy === "string" && el.updatedBy ? el.updatedBy : this.writer.actor,
          updatedAt: this.now,
          deletedAt: null,
        });
      } catch (err) {
        if (!isAppError(err)) throw err;
        skipped.push({ id: String((el as { id?: unknown }).id), reason: err.message });
      }
    }
    // An element whose frame or whose end was left out cannot stand either.
    for (let again = true; again; ) {
      again = false;
      for (const [id, row] of keep) {
        const frame = row.frame === null ? undefined : keep.get(row.frame);
        const ends = row.kind === "connector" ? [keep.get(row.props?.from as string), keep.get(row.props?.to as string)] : [];
        const reason =
          row.frame !== null && frame?.kind !== "frame"
            ? `its frame "${row.frame}" is not in the version`
            : ends.some((e) => !e || e.kind === "connector")
              ? "one of its ends is not in the version"
              : null;
        if (reason === null) continue;
        keep.delete(id);
        skipped.push({ id, reason });
        again = true;
      }
    }
    const left = new Set(skipped.map((s) => s.id));
    for (const row of this.liveRows()) {
      if (keep.has(row.id) || left.has(row.id)) continue;
      row.props = tombstoneProps(row.kind, row.props);
      row.x = row.y = row.w = row.h = row.z = 0;
      row.locked = false;
      row.deletedAt = this.now;
      row.updatedBy = this.writer.actor;
    }
    for (const [id, row] of keep) {
      const cur = this.rows.get(id);
      // A row that already equals the version keeps its seq, and with it its last editor. A row the restore
      // changes is the restorer's change: that is who the feed names to the other open tabs.
      if (cur && !cur.deletedAt && !differs(cur, row)) continue;
      this.rows.set(id, { ...row, updatedBy: this.writer.actor });
    }
    return skipped;
  }

  // ── finish ─────────────────────────────────────────────────────────────────

  private async checkConnectors(): Promise<void> {
    for (const id of this.connectorsMoved) {
      const c = this.rows.get(id);
      const from = c && !c.deletedAt && !this.connectorsTouched.has(id) ? await this.live(c.props?.from as string) : undefined;
      if (c && from) c.frame = from.kind === "frame" ? from.id : from.frame;
    }
    for (const id of this.connectorsTouched) {
      const c = this.rows.get(id);
      if (!c || c.deletedAt || !c.props) continue;
      const from = c.props.from as string;
      const to = c.props.to as string;
      const ends: WorkRow[] = [];
      for (const [which, end] of [["from", from], ["to", to]] as const) {
        const e = await this.live(end);
        if (!e) throw this.blame(bad(`"${which}" names "${end}", which does not exist on ${this.name}.${await this.didYouMean(end)}`, "connector_end"), id);
        if (e.kind === "connector") throw this.blame(bad(`"${which}" names "${end}", which is a connector. A connector joins two elements.`, "connector_end"), id);
        ends.push(e);
      }
      // Derived, so that removing a frame never takes a connector whose ends live elsewhere (5.6).
      const frame = ends[0].kind === "frame" ? ends[0].id : ends[0].frame;
      // A new connector, and one whose `from` end was pointed at another frame, is added to that frame (5.11).
      const was = this.orig.get(id);
      const comesIn = !was || !!was.deletedAt || was.frame !== frame;
      if (comesIn && !this.owner && frame !== null && (await this.live(frame))?.locked) throw this.blame(this.lockedFrame(frame), id);
      c.frame = frame;
      this.address(frame);
      // Of two twins made in one batch, the later id is the one reported.
      const twin = (await this.connectorsAt([from, to]))
        .filter((o) => o.id !== id && o.props?.from === from && o.props?.to === to && !(this.connectorsTouched.has(o.id) && o.id > id))
        .sort((a, b) => (a.id < b.id ? -1 : 1))[0];
      if (twin) this.warn(duplicateConnectorWarning({ id, from, to }, twin.id));
    }
  }

  /** Frame fit (5.4): children come back inside, frames grow to hold them, and the neighbours of a grown frame shift. */
  private async fitAndShift(): Promise<void> {
    const grown: { frame: WorkRow; old: Box; dw: number; dh: number }[] = [];
    for (const key of this.fitFrames) {
      const frame = await this.live(key);
      if (frame?.kind !== "frame") continue;
      const children = (this.resizedFrames.has(key) ? await this.frameRows(key) : this.liveRows().filter((r) => r.frame === key)).filter((r) => r.kind !== "connector");
      let w = frame.w;
      let h = frame.h;
      for (const c of children) {
        if (this.moved.has(c.id) && (c.x < 0 || c.y < FRAME_HEADER)) {
          c.x = Math.max(0, c.x);
          c.y = Math.max(FRAME_HEADER, c.y);
          this.warn({ code: "clamped", id: c.id, message: `${c.id} was moved back inside frame "${key}", to ${c.x},${c.y}.` });
        }
        w = Math.max(w, c.x + c.w + FRAME_PADDING);
        h = Math.max(h, c.y + c.h + FRAME_PADDING);
      }
      for (const [side, word] of [[w, "wide"], [h, "tall"]] as const) {
        if (side > MAX_ELEMENT_SIDE)
          throw this.blame(
            bad(`frame "${key}" would be ${count(side)} px ${word}; the limit is ${count(MAX_ELEMENT_SIDE)}. Put this in a new frame.`, "frame_too_large"),
            children.find((c) => this.moved.has(c.id))?.id ?? key,
          );
      }
      if (w === frame.w && h === frame.h) continue;
      grown.push({ frame, old: boxOf(frame), dw: w - frame.w, dh: h - frame.h });
      frame.w = w;
      frame.h = h;
    }
    if (!grown.length) return;

    const frames = await this.frames();
    const boxes: FrameBox[] = frames.map((f) => ({ ...boxOf(f), locked: f.locked }));
    const shifted = new Set<string>();
    for (const g of grown) {
      if (g.dw > 0) for (const id of shiftNeighbours(boxes, g.frame.id, g.old, g.dw, "x")) shifted.add(id);
      if (g.dh > 0) for (const id of shiftNeighbours(boxes, g.frame.id, g.old, g.dh, "y")) shifted.add(id);
    }
    for (const b of boxes) {
      if (!shifted.has(b.id)) continue;
      if (b.x > COORD_MAX || b.y > COORD_MAX) throw bad(`frame "${b.id}" would be pushed past the edge of the canvas. Start a new canvas.`, "frame_too_large");
      const f = this.rows.get(b.id)!;
      f.x = b.x;
      f.y = b.y;
    }
    // A locked frame does not shift, so growth can end on top of it.
    const seen = new Set<string>();
    for (const id of [...grown.map((g) => g.frame.id), ...shifted]) {
      const f = this.rows.get(id)!;
      for (const l of frames) {
        if (!l.locked || l.id === id || seen.has(`${l.id}\n${id}`)) continue;
        const w = frameOverlapWarning(boxOf(f), boxOf(l));
        if (w) seen.add(`${id}\n${l.id}`);
        this.warn(w);
      }
    }
  }

  /** Server placement never stores a coordinate outside the canvas (5.5): what a caller sends is checked when it is parsed. */
  private checkPlaced(): void {
    for (const id of this.moved) {
      const r = this.rows.get(id);
      if (!r || r.deletedAt || r.kind === "connector") continue;
      if (r.x >= COORD_MIN && r.x <= COORD_MAX && r.y >= COORD_MIN && r.y <= COORD_MAX) continue;
      throw this.blame(
        bad(`there is no room to place "${r.id}": it would sit at ${r.x},${r.y}, past the edge of the canvas at ${COORD_MAX}. Send x and y, or start a new canvas.`),
        id,
      );
    }
  }

  private async contentWarnings(changed: ReadonlySet<string>): Promise<void> {
    const pictures = [...changed].map((id) => this.rows.get(id)!).filter((r) => (r.kind === "image" || r.kind === "compare") && this.propsTouched.has(r.id));
    if (pictures.length) {
      await this.assetInfo(pictures.flatMap((r) => assetIdsOf(r.kind, r.props)));
      const assets = this.knownAssets();
      for (const r of pictures) {
        if (r.kind === "compare") this.warn(sliderWarning(r, r.props ?? {}, assets));
        for (const w of altWarnings(r, r.props ?? {}, assets)) this.warn(w);
      }
    }
    // The editor shows the page itself, so only a chat is told about overlap and clipped text (5.3).
    if (!this.chat) return;
    for (const id of new Set([...this.sentH, ...this.textTouched])) {
      const r = this.rows.get(id);
      if (!r || r.deletedAt || !changed.has(id) || !(this.sentH.has(id) || r.locked)) continue;
      this.warn(clipWarning(r, r.props ?? {}));
    }
    // One warning per element, and of two elements this batch placed the later one is named.
    const waiting = new Set([...this.moved].filter((id) => changed.has(id)));
    for (const id of waiting) {
      waiting.delete(id);
      const r = this.rows.get(id);
      if (!r || r.deletedAt || r.kind === "connector") continue;
      for (const other of await this.siblings(r)) {
        const w = waiting.has(other.id) ? null : overlapWarning(boxOf(r), boxOf(other));
        if (!w) continue;
        this.warn(w);
        break;
      }
    }
  }

  private capWarnings(): CanvasWarning[] {
    if (this.warnings.length <= MAX_WARNINGS) return this.warnings;
    const rest = this.warnings.length - (MAX_WARNINGS - 1);
    const where = this.name === this.canvas.ref ? ` Read GET /canvases/${this.canvas.ref}/outline?frame=<key>.` : "";
    return [...this.warnings.slice(0, MAX_WARNINGS - 1), { code: "more", message: `${count(rest)} more warnings.${where}` }];
  }

  private async outline(seq: number, warnings: readonly CanvasWarning[]): Promise<string> {
    const frames = this.addressedAll ? undefined : [...this.addressed, ...(this.addressedLoose ? [RESERVED_ID] : [])];
    return readOutline(this.tx, { id: this.canvas.id, spaceId: this.canvas.spaceId, title: this.canvas.title, seq }, this.name, {
      frames,
      framesOnly: this.addressedAll,
      warnings,
      maxLines: OUTLINE_WRITE_MAX_LINES,
    });
  }

  private async assertFresh(): Promise<void> {
    const n = this.opts.ifSeq;
    if (n === undefined) return;
    if (n > this.canvas.seq) throw bad(`if_seq ${n} is higher than the seq of ${this.name}, which is ${this.canvas.seq}.`);
    if (n < this.canvas.purgedSeq)
      throw new Conflict(`${capital(this.name)} changed too much since seq ${n} to check. Read the outline and retry.`, {
        rule: "stale" satisfies ErrorRule,
        seq: this.canvas.seq,
      });

    const found = new Map<string, { seq: number; by: string }>();
    const see = (r: WorkRow | null | undefined) => {
      if (r && r.seq > n) found.set(r.id, { seq: r.seq, by: r.updatedBy });
    };
    for (const id of this.ifSeqIds) see(this.orig.get(id));
    if (this.ifSeqAllFrames) for (const o of this.orig.values()) if (o?.kind === "frame" && !o.deletedAt) see(o);
    if (this.ifSeqFrames.size) {
      for (const o of this.orig.values()) if (o && (this.ifSeqFrames.has(o.id) || (o.frame !== null && this.ifSeqFrames.has(o.frame)))) see(o);
      // Tombstones of those frames are not in the working copy.
      const gone = await this.tx
        .select({ id: canvasElements.id, seq: canvasElements.seq, by: canvasElements.updatedBy })
        .from(canvasElements)
        .where(this.where(inArray(canvasElements.frame, [...this.ifSeqFrames]), isNotNull(canvasElements.deletedAt), sql`${canvasElements.seq} > ${n}`))
        .limit(5);
      for (const g of gone) if (!found.has(g.id)) found.set(g.id, { seq: g.seq, by: g.by });
    }
    if (!found.size) return;
    const list = [...found].slice(0, 3).map(([id, f]) => `${id} (seq ${f.seq}, by ${f.by})`);
    const more = found.size > 3 ? ` and ${count(found.size - 3)} more` : "";
    throw new Conflict(`${capital(this.name)} changed since seq ${n}: ${list.join(", ")}${more}. Read the outline and retry.`, {
      rule: "stale" satisfies ErrorRule,
      seq: this.canvas.seq,
      outline: await this.outline(this.canvas.seq, []),
    });
  }

  private async totals(): Promise<{ live: number; frames: number; tombstones: number; oldest: Date | null }> {
    const [t] = await this.tx
      .select({
        live: sql<number>`(count(*) filter (where ${canvasElements.deletedAt} is null))::int`,
        frames: sql<number>`(count(*) filter (where ${canvasElements.deletedAt} is null and ${canvasElements.kind} = 'frame'))::int`,
        tombstones: sql<number>`(count(*) filter (where ${canvasElements.deletedAt} is not null))::int`,
        // Seconds, because a raw timestamp comes back as a Date from one driver and as text from the other.
        oldest: sql<number | string | null>`extract(epoch from min(${canvasElements.deletedAt}))::float8`,
      })
      .from(canvasElements)
      .where(this.where());
    return { live: Number(t.live), frames: Number(t.frames), tombstones: Number(t.tombstones), oldest: t.oldest === null ? null : new Date(Number(t.oldest) * 1000) };
  }

  private async write(rows: readonly WorkRow[], seq: number): Promise<void> {
    const fresh = rows.filter((r) => !this.orig.get(r.id));
    const stored = rows.filter((r) => this.orig.get(r.id));
    for (let i = 0; i < fresh.length; i += 500) {
      await this.tx.insert(canvasElements).values(
        fresh.slice(i, i + 500).map((r) => ({
          canvasId: this.canvas.id,
          id: r.id,
          kind: r.kind,
          frame: r.frame,
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
          z: r.z,
          locked: r.locked,
          props: r.props ?? {},
          seq,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
          updatedBy: r.updatedBy,
          updatedAt: this.now,
          deletedAt: r.deletedAt,
        })),
      );
    }
    // One statement for all changed rows. `props` stays as stored for a row whose `props` was never read.
    for (let i = 0; i < stored.length; i += 500) {
      const values = sql.join(
        stored.slice(i, i + 500).map(
          (r) =>
            sql`(${r.id}::text, ${r.kind}::text, ${r.frame}::text, ${r.x}::int, ${r.y}::int, ${r.w}::int, ${r.h}::int, ${r.z}::float8, ${r.locked}::boolean, ${
              r.props === null ? null : JSON.stringify(r.props)
            }::jsonb, ${r.createdBy}::text, ${iso(r.createdAt)}::timestamptz, ${r.updatedBy}::text, ${r.deletedAt ? iso(r.deletedAt) : null}::timestamptz)`,
        ),
        sql`, `,
      );
      await this.tx.execute(sql`
        update canvas_elements e set
          kind = v.kind, frame = v.frame, x = v.x, y = v.y, w = v.w, h = v.h, z = v.z, locked = v.locked,
          props = coalesce(v.props, e.props), seq = ${seq}, created_by = v.created_by, created_at = v.created_at,
          updated_by = v.updated_by, updated_at = ${iso(this.now)}::timestamptz, deleted_at = v.deleted_at
        from (values ${values}) as v(id, kind, frame, x, y, w, h, z, locked, props, created_by, created_at, updated_by, deleted_at)
        where e.canvas_id = ${this.canvas.id} and e.id = v.id`);
    }
  }

  /** Deletes tombstones older than 30 days, then the oldest by `seq` until 2,000 are left (5.10). */
  private async purge(tombstones: number, oldest: Date | null): Promise<void> {
    const cutoff = new Date(this.now.getTime() - TOMBSTONE_DAYS * 86_400_000);
    if (!(oldest && oldest < cutoff) && tombstones <= MAX_TOMBSTONES_PER_CANVAS) return;
    const gone = await this.tx
      .delete(canvasElements)
      .where(this.where(sql`${canvasElements.deletedAt} < ${iso(cutoff)}::timestamptz`))
      .returning({ seq: canvasElements.seq, kind: canvasElements.kind });
    const extra = tombstones - gone.length - MAX_TOMBSTONES_PER_CANVAS;
    if (extra > 0) {
      const lowest = await this.tx
        .select({ id: canvasElements.id })
        .from(canvasElements)
        .where(this.where(isNotNull(canvasElements.deletedAt)))
        .orderBy(canvasElements.seq, canvasElements.id)
        .limit(extra);
      gone.push(
        ...(await this.tx
          .delete(canvasElements)
          .where(this.where(isNotNull(canvasElements.deletedAt), inArray(canvasElements.id, lowest.map((l) => l.id))))
          .returning({ seq: canvasElements.seq, kind: canvasElements.kind })),
      );
    }
    if (!gone.length) return;
    const purgedSeq = Math.max(this.canvas.purgedSeq, ...gone.map((g) => g.seq));
    await this.tx.update(canvases).set({ purgedSeq }).where(eq(canvases.id, this.canvas.id));
    if (gone.some((g) => g.kind === "image" || g.kind === "compare")) this.opts.onAssetsFreed?.();
  }

  private activitySummary(created: number, updated: number, removed: number, frames: readonly string[]): string {
    if (this.opts.summary) return this.opts.summary.slice(0, MAX_SUMMARY);
    const parts = [created && `${count(created)} added`, updated && `${count(updated)} changed`, removed && `${count(removed)} removed`].filter(Boolean);
    const where = !frames.length ? "" : frames.length === 1 ? ` in frame ${frames[0]}` : ` in frames ${listIds(frames, 3)}`;
    return `${this.writer.actor} changed ${this.canvas.ref}: ${parts.join(", ")}${where}`;
  }

  /** Stores the net difference between the canvas before and after the batch, and builds the response. */
  async finish(): Promise<OpsResponse> {
    if (!this.plain) {
      await this.checkConnectors();
      await this.fitAndShift();
      this.checkPlaced();
    }

    const created: WorkRow[] = [];
    const updated: WorkRow[] = [];
    const removed: WorkRow[] = [];
    for (const [id, cur] of this.rows) {
      const before = this.orig.get(id);
      const wasLive = !!before && !before.deletedAt;
      if (cur.deletedAt) {
        if (wasLive) removed.push(cur);
      } else if (!wasLive) created.push(cur);
      else if (differs(before, cur) || this.stamps.has(id)) updated.push(cur);
    }
    const changed = new Set([...created, ...updated].map((r) => r.id));
    if (!this.plain) await this.contentWarnings(changed);

    const wantOutline = this.opts.outline !== false;
    const frameKeys = this.addressedAll ? (await this.frames()).map((f) => f.id) : [...this.addressed].filter((k) => !this.rows.get(k)?.deletedAt);
    if (!created.length && !updated.length && !removed.length) {
      // A retry after a lost response ends here: no version, no `if_seq` check, no activity row (5.3).
      const warnings = this.capWarnings();
      return {
        seq: this.canvas.seq,
        created: [],
        updated: [],
        removed: [],
        frames: frameKeys,
        warnings,
        version: null,
        ...(wantOutline ? { outline: await this.outline(this.canvas.seq, warnings) } : {}),
        ...(this.opts.elements ? { elements: await this.currentOf([]) } : {}),
      };
    }

    await this.assertFresh();
    const totals = await this.totals();
    const live = totals.live + created.length - removed.length;
    if (!this.plain) {
      const frameDelta = created.filter((r) => r.kind === "frame").length - removed.filter((r) => this.orig.get(r.id)?.kind === "frame").length;
      if (created.length > removed.length && live > MAX_ELEMENTS_PER_CANVAS)
        throw bad(`${capital(this.name)} would have ${count(live)} elements; the limit is ${count(MAX_ELEMENTS_PER_CANVAS)}. Remove some or start a new canvas.`, "element_limit");
      if (frameDelta > 0 && totals.frames + frameDelta > MAX_FRAMES_PER_CANVAS)
        throw bad(`${capital(this.name)} already has ${MAX_FRAMES_PER_CANVAS} frames (the limit).`, "frame_limit");
      this.warn(nearLimitWarning(live));
      if (this.chat) {
        const overwritten = updated.filter((r) => this.direct.has(r.id) && isPersonActor(this.orig.get(r.id)!.updatedBy) && differs(this.orig.get(r.id)!, r));
        if (overwritten.length)
          this.warn({ code: "overwrote_person_edit", message: `Changed ${count(overwritten.length)} element${overwritten.length === 1 ? "" : "s"} a person edited last: ${listIds(overwritten.map((r) => r.id))}.` });
      }
    }

    // One version at most, taken before the change. A guest only ever causes `guest_edit` (5.12).
    let version: OpsResponse["version"] = null;
    const share = this.opts.share;
    const guestEdit = this.guest && !!share && (!share.lastWriteAt || this.now.getTime() - share.lastWriteAt.getTime() > GUEST_EDIT_VERSION_MINUTES * 60_000);
    if (!this.guest && !this.plain && removed.length > AUTO_VERSION_REMOVE_THRESHOLD) this.trigger("bulk_remove");
    const reason = this.guest ? (guestEdit ? "guest_edit" : undefined) : VERSION_ORDER.find((r) => this.triggers.has(r));
    if (reason) {
      const taken = await takeVersionTx(this.tx, this.canvas, { reason, actor: this.writer.actor, now: this.now, keep: this.opts.versionKeep });
      if (taken.taken) version = { id: taken.id, reason };
      this.opts.onVersion?.(taken.id);
      if (taken.pruned) this.opts.onAssetsFreed?.();
    }

    const seq = this.canvas.seq + 1;
    await this.tx.update(canvases).set({ seq, updatedBy: this.writer.actor, updatedAt: this.now }).where(eq(canvases.id, this.canvas.id));
    for (const r of [...created, ...updated, ...removed]) {
      const before = this.orig.get(r.id);
      // Growth, shifts and stamps follow from someone else's change and leave the last editor as it was.
      if (!this.plain) r.updatedBy = this.direct.has(r.id) || !before ? this.writer.actor : before.updatedBy;
      r.seq = seq;
      r.updatedAt = this.now;
    }
    await this.write([...created, ...updated, ...removed], seq);

    if ([...created, ...updated].some((r) => r.props !== null)) {
      const [{ bytes }] = await this.tx
        .select({ bytes: sql<number>`coalesce(sum(octet_length(${canvasElements.props}::text)), 0)::float8` })
        .from(canvasElements)
        .where(this.where(isNull(canvasElements.deletedAt)));
      if (!this.plain && Number(bytes) > MAX_CANVAS_PROPS_BYTES)
        throw bad(`${capital(this.name)} holds too much text (${formatBytes(Number(bytes))}). Remove some notes or start a new canvas.`, "canvas_bytes_limit");
    }
    const revived = created.filter((r) => this.orig.get(r.id)).length;
    await this.purge(totals.tombstones + removed.length - revived, totals.oldest);

    if (share) await this.tx.update(canvasShares).set({ lastWriteAt: this.now }).where(eq(canvasShares.id, share.id));
    if (this.chat && !this.plain)
      await logActivity(this.tx, this.writer, {
        spaceId: this.canvas.spaceId,
        entityType: "canvas",
        entityRef: this.canvas.ref,
        action: "updated",
        summary: this.activitySummary(created.length, updated.length, removed.length, frameKeys),
      });
    if (guestEdit && share)
      await logActivity(this.tx, this.writer, {
        spaceId: this.canvas.spaceId,
        entityType: "canvas",
        entityRef: this.canvas.ref,
        action: "updated",
        summary: `${this.writer.actor} edited ${this.canvas.ref} through the link "${share.label}"`,
      });

    const warnings = this.capWarnings();
    const out: OpsResponse = {
      seq,
      created: created.map((r) => r.id),
      updated: updated.map((r) => r.id),
      removed: removed.map((r) => r.id),
      frames: frameKeys,
      warnings,
      version,
    };
    if (wantOutline) out.outline = await this.outline(seq, warnings);
    if (this.opts.elements) out.elements = await this.currentOf([...out.created, ...out.updated]);
    return out;
  }

  /**
   * The stored form of these elements, then of every live element a `set` of the batch named. The
   * named ones are there for a retry after a lost response: it changes nothing, and the caller still
   * learns what the canvas holds for the ids it wrote (5.3).
   */
  private async currentOf(changed: readonly string[]): Promise<CanvasElement[]> {
    const ids = [...new Set([...changed, ...this.named])];
    if (!ids.length) return [];
    const stored = await this.tx.select().from(canvasElements).where(this.where(isNull(canvasElements.deletedAt), inArray(canvasElements.id, ids)));
    const byId = new Map(stored.map((s) => [s.id, toElement(s)]));
    return ids.map((id) => byId.get(id)).filter((e): e is CanvasElement => !!e);
  }
}

/** When several triggers apply, the first in the table of 5.12 gives the reason. */
const VERSION_ORDER: readonly VersionReason[] = ["frame_replace", "graph_replace", "compare_replace", "layout", "bulk_remove", "restore"];

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function listIds(ids: readonly string[], max = 10): string {
  return ids.length <= max ? ids.join(", ") : `${ids.slice(0, max).join(", ")} and ${count(ids.length - max)} more`;
}

function differs(a: WorkRow, b: WorkRow): boolean {
  return (
    a.kind !== b.kind ||
    a.frame !== b.frame ||
    a.x !== b.x ||
    a.y !== b.y ||
    a.w !== b.w ||
    a.h !== b.h ||
    a.z !== b.z ||
    a.locked !== b.locked ||
    a.createdBy !== b.createdBy ||
    (a.props !== b.props && (a.props === null || b.props === null || !sameValue(a.props, b.props)))
  );
}

// ── Entry points ─────────────────────────────────────────────────────────────

/**
 * One batch on a canvas whose row the caller has locked: `plan` changes the working copy, and the
 * net difference is stored. Atomic: if anything throws, the caller's transaction rolls back.
 */
export async function runBatch(tx: Tx, canvas: CanvasRow, writer: Writer, opts: BatchOptions, plan: (batch: Batch) => Promise<void>): Promise<OpsResponse> {
  const batch = new Batch(tx, canvas, writer, opts);
  assertNotArchived(canvas, batch.name);
  await plan(batch);
  return batch.finish();
}

/**
 * Applies a parsed batch to a canvas whose row the caller has locked. Never sees an `Access`: every
 * rule reads `writer`. Atomic: if one op fails, nothing is written.
 */
export async function applyOpsTx(tx: Tx, canvas: CanvasRow, writer: Writer, input: OpsInput, opts: ApplyOpsOptions = {}): Promise<OpsResponse> {
  const maxOps = opts.maxOps ?? MAX_OPS_PER_BATCH;
  if (input.ops.length > maxOps) throw bad(`A batch can hold at most ${maxOps} ops; this one has ${count(input.ops.length)}.`);
  const allowed = opts.allowedOps ?? OP_NAMES;
  const maxLayout = opts.maxLayoutOps ?? MAX_LAYOUT_OPS_PER_BATCH;
  const laidOut = new Map<string, number>();
  let layoutOps = 0;
  input.ops.forEach((op, i) => {
    if (!allowed.includes(op.op)) throw withOp(notAllowed(), i + 1, op);
    if (op.op !== "graph" && op.op !== "layout") return;
    if (++layoutOps > maxLayout) throw bad(`A batch can hold at most ${maxLayout} graph and layout ops.`, "layout_limit");
    if (op.frame === undefined) return;
    const first = laidOut.get(op.frame);
    if (first !== undefined) throw withOp(bad(`frame "${op.frame}" is already laid out by op ${first}.`, "layout_limit"), i + 1, op);
    laidOut.set(op.frame, i + 1);
  });
  return runBatch(tx, canvas, writer, { ...opts, ifSeq: input.ifSeq, summary: input.summary }, async (batch) => {
    for (let i = 0; i < input.ops.length; i++) await batch.op(i + 1, input.ops[i]);
  });
}

/**
 * A write to one canvas for a caller with an `Access`: the transaction, the row lock, and after the
 * commit the orphan asset cleanup when `fn` asked for it through `freed`.
 */
export async function withCanvasWrite<T>(
  access: Access,
  ref: string,
  now: Date,
  fn: (tx: Tx, canvas: CanvasRow, freed: () => void) => Promise<T>,
): Promise<T> {
  let cleanup: string | null = null;
  const out = await canvasTx(ref, async (tx) => {
    const canvas = await loadCanvas(tx, access, ref, { forUpdate: true });
    return fn(tx, canvas, () => {
      cleanup = canvas.spaceId;
    });
  });
  if (cleanup !== null) await cleanupAfterWrite(cleanup, now);
  return out;
}

/** `withTx`, `loadCanvas` with the row lock, then `applyOpsTx`. `input` is the unparsed body `{ops, ifSeq?, summary?}`. */
export async function applyOps(access: Access, ref: string, input: unknown, opts: OpsResponseOptions & { now?: Date } = {}): Promise<OpsResponse> {
  const parsed = parseOpsInput(input);
  const now = opts.now ?? new Date();
  return withCanvasWrite(access, ref, now, (tx, canvas, freed) =>
    applyOpsTx(tx, canvas, writerOf(access), parsed, { outline: opts.outline, elements: opts.elements, now, onAssetsFreed: freed }),
  );
}

// ── Reading (6.2) ────────────────────────────────────────────────────────────

/** Every live element of a canvas whose row the caller has already read. */
export async function liveElements(q: DbOrTx, canvasId: number): Promise<CanvasElement[]> {
  const rows = await q
    .select()
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvasId), isNull(canvasElements.deletedAt)));
  return rows.map(toElement);
}

/** `{seq, elements}` with the canvas row read first. An asked frame or id that is not there is listed in `missing`. */
export async function getElements(access: Access, ref: string, input: ListElementsInput = {}): Promise<ElementsResult> {
  const p = parseCanvas(listElementsInput, input);
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    const keys = (p.frame ?? []).filter((k) => k !== RESERVED_ID);
    const loose = p.frame?.includes(RESERVED_ID) ? and(isNull(canvasElements.frame), sql`${canvasElements.kind} <> 'frame'`) : undefined;
    const inFrames = keys.length ? or(and(inArray(canvasElements.id, keys), eq(canvasElements.kind, "frame")), inArray(canvasElements.frame, keys)) : undefined;
    const rows = await q
      .select()
      .from(canvasElements)
      .where(
        and(
          eq(canvasElements.canvasId, canvas.id),
          isNull(canvasElements.deletedAt),
          p.frame?.length ? or(inFrames, loose) : undefined,
          p.ids?.length ? inArray(canvasElements.id, p.ids) : undefined,
          p.kind ? eq(canvasElements.kind, p.kind) : undefined,
        ),
      );
    const out: ElementsResult = { seq: canvas.seq, elements: readingOrder(rows.map(toElement)) };

    const asked = [...keys, ...(p.ids ?? [])];
    if (asked.length) {
      const found = await q
        .select({ id: canvasElements.id, kind: canvasElements.kind })
        .from(canvasElements)
        .where(and(eq(canvasElements.canvasId, canvas.id), isNull(canvasElements.deletedAt), inArray(canvasElements.id, asked)));
      const kinds = new Map(found.map((f) => [f.id, f.kind]));
      const missing = [...new Set([...keys.filter((k) => kinds.get(k) !== "frame"), ...(p.ids ?? []).filter((id) => !kinds.has(id))])];
      if (missing.length) out.missing = missing;
    }
    return out;
  });
}
