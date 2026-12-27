/**
 * Canvas requests (docs/canvas/SPEC.md section 15): what the owner or a guest asks the chat from a
 * canvas, with the elements they selected. A request belongs to one canvas, the original. A share
 * link never talks to a chat: a guest's request is stored on the canvas and travels from there.
 *
 * Three readers, three sets of functions:
 * - the owner (an `Access` with owner rights): create, approve, edit, decline, cancel, reply, list;
 * - a chat (an `Access` from Space keys): list, read, claim, reply, set status. A chat never sees a
 *   row whose `sent_at` is null, which is how a guest's unapproved text stays away from it;
 * - a guest (the result of `resolveShare`, never an `Access`): create, and read, edit and cancel the
 *   requests their own browser sent through that link.
 */
import { createHash } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db";
import {
  canvasAssets,
  canvasElements,
  canvases,
  canvasRequestReplies,
  canvasRequests,
  canvasShares,
  spaces,
  type CanvasRequestReplyRow,
  type CanvasRequestRow,
  type CanvasRow,
  type CanvasShareRow,
} from "../db/schema";
import { Conflict, Forbidden, Invalid, NotFound, RateLimited } from "../errors";
import { approvedNotice, directNotice, handlingText, hookReason } from "../request-text";
import { shareToken } from "../share-token";
import {
  agentStatusInput,
  approveRequestInput,
  closeRequestInput,
  createRequestInput,
  editRequestInput,
  listRequestsInput,
  parse,
  parseCanvas,
  replyRequestInput,
  requestRef,
  type AgentStatusInput,
  type CreateRequestInput,
  type ListRequestsInput,
  type ReplyRequestInput,
} from "../validation";
import { formatLimit, GUEST_UPLOAD_BYTES_PER_LINK } from "@/lib/canvas/limits";
import {
  effectiveStatus,
  GUEST_KEY_PATTERN,
  GUEST_REQUESTS_PER_DAY,
  HOOK_OFFER_MINUTES,
  isFinalRequest,
  isHeldRequest,
  MAX_OPEN_REQUESTS_PER_CANVAS,
  MAX_PENDING_REQUESTS_PER_CANVAS,
  MAX_PENDING_REQUESTS_PER_LINK,
  MAX_REPLIES_PER_REQUEST,
  REQUEST_CLAIM_LEASE_SECONDS,
  REQUEST_EXCERPT_MAX,
  REQUEST_ID_PATTERN,
  REQUEST_KEEP_DAYS,
  REQUEST_WORKING_LEASE_SECONDS,
} from "@/lib/canvas/requests";
import type { ErrorRule } from "@/lib/canvas/types";
import type {
  Access,
  AssetFileResult,
  AssetType,
  CanvasElement,
  CanvasRequest,
  GuestRequestList,
  OwnerRequestList,
  RequestForAgent,
  RequestItem,
  RequestListItem,
  RequestReply,
  RequestSnapshot,
  RequestStatus,
  SpaceRef,
} from "@/lib/types";
import { etagMatches, prepareAsset, storeAssetTx, type PreparedAsset } from "./canvas-assets";
import { toElement } from "./canvas-elements";
import { readOutline } from "./canvas-outline";
import {
  canAsk,
  countRead,
  guestActor,
  isActiveShare,
  linkUnavailable,
  rememberDead,
  span,
  waitSeconds,
  windowOver,
  type ResolvedShare,
} from "./canvas-shares";
import { assertNotArchived, canvasRead, canvasTx, cleanupAfterWrite, loadCanvas } from "./canvases";
import { assertSpace, isOwner, logActivity, nextCounter, randomBase32, requireOwnerAccess, rowsOf, spaceRefCols, spaceScope, toSpaceRef } from "./context";
import { agentVisible, freeAt, noteRequestChange, requestPulse, shareRequestsVersion, stamp, touchPresenceQuietly, waitingAt, waitingCount } from "./request-pulse";

const SECOND = 1000;
const DAY = 24 * 60 * 60 * SECOND;
const LIST_LIMIT = 50;
const OWNER_LIST_LIMIT = 300;
const GUEST_LIST_LIMIT = 100;
/** The frames whose outline a chat gets with one request. */
const OUTLINE_FRAMES_MAX = 8;
const OUTLINE_MAX_LINES = 150;

/** An image sent with a request: what the selection looked like. */
export type RequestSnapshotInput = { data: Uint8Array; filename?: string };

// ── Small parts ──────────────────────────────────────────────────────────────

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const notFound = (name: string) => new NotFound(`Request ${name} not found`);
const cannot = (message: string) => new Conflict(message, { rule: "not_allowed" satisfies ErrorRule });

const leaseFor = (status: RequestStatus, now: Date) =>
  new Date(now.getTime() + (status === "working" ? REQUEST_WORKING_LEASE_SECONDS : REQUEST_CLAIM_LEASE_SECONDS) * SECOND);

const statusOf = (row: Pick<CanvasRequestRow, "status" | "leaseExpiresAt">, now: Date) => effectiveStatus(row.status, row.leaseExpiresAt, now);

/** The text an element shows, on one line, cut to `REQUEST_EXCERPT_MAX` characters. */
function titleOf(el: CanvasElement): string {
  const raw =
    el.kind === "frame"
      ? el.title
      : el.kind === "note"
        ? el.text
        : el.kind === "shape"
          ? el.label
          : el.kind === "connector"
            ? el.label || `${el.from} to ${el.to}`
            : el.kind === "image"
              ? el.caption || el.alt
              : el.kind === "compare"
                ? el.title || el.note
                : el.title;
  const text = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > REQUEST_EXCERPT_MAX ? `${chars.slice(0, REQUEST_EXCERPT_MAX - 1).join("")}…` : text;
}

const taskOf = (el: CanvasElement | undefined): string | null => {
  const task = (el as { task?: unknown } | undefined)?.task;
  return typeof task === "string" && task ? task : null;
};

/**
 * The frozen summary of a selection. Every id must be a live element of the canvas: an id that is
 * not is a 400 that names it. `name` is the ref, or `this canvas` for a guest.
 */
async function selectionOf(q: DbOrTx, canvasId: number, ids: readonly string[], name: string): Promise<RequestItem[]> {
  if (!ids.length) return [];
  const live = and(eq(canvasElements.canvasId, canvasId), isNull(canvasElements.deletedAt));
  const rows = await q
    .select()
    .from(canvasElements)
    .where(and(live, inArray(canvasElements.id, [...ids])));
  const byId = new Map(rows.map((r) => [r.id, toElement(r)]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length)
    throw new Invalid(`${missing.slice(0, 5).join(", ")} ${missing.length === 1 ? "is" : "are"} not on ${name}. Select again and send.`, {
      rule: "element_missing" satisfies ErrorRule,
      id: missing[0],
    });
  const frameIds = [...new Set(rows.map((r) => r.frame).filter((f): f is string => f !== null && !byId.has(f)))];
  const frameRows = frameIds.length
    ? await q
        .select()
        .from(canvasElements)
        .where(and(live, inArray(canvasElements.id, frameIds)))
    : [];
  const frames = new Map<string, CanvasElement>([...byId, ...frameRows.map((r) => [r.id, toElement(r)] as const)]);
  return ids.map((id) => {
    const el = byId.get(id)!;
    const frame = el.frame === null ? undefined : frames.get(el.frame);
    const frameTitle = frame?.kind === "frame" ? titleOf(frame) : null;
    return {
      id,
      kind: el.kind,
      title: titleOf(el),
      frame: el.frame,
      frameTitle,
      tasks: [...new Set([taskOf(el), taskOf(frame)].filter((t): t is string => t !== null))],
      box: { x: el.x + (frame?.x ?? 0), y: el.y + (frame?.y ?? 0), w: el.w, h: el.h },
    };
  });
}

// ── Reading rows ─────────────────────────────────────────────────────────────

const requestCols = {
  r: canvasRequests,
  canvasRef: canvases.ref,
  canvasTitle: canvases.title,
  snapshot: { contentType: canvasAssets.contentType, size: canvasAssets.size, width: canvasAssets.width, height: canvasAssets.height },
};
type Loaded = {
  r: CanvasRequestRow;
  canvasRef: string;
  canvasTitle: string;
  snapshot: { contentType: string; size: number; width: number | null; height: number | null } | null;
};

function selectRequests(q: DbOrTx, where: SQL | undefined) {
  return q
    .select(requestCols)
    .from(canvasRequests)
    .innerJoin(canvases, eq(canvases.id, canvasRequests.canvasId))
    .leftJoin(canvasAssets, eq(canvasAssets.id, canvasRequests.snapshotAssetId))
    .where(where);
}

async function repliesOf(q: DbOrTx, requestIds: readonly number[]): Promise<Map<number, CanvasRequestReplyRow[]>> {
  const out = new Map<number, CanvasRequestReplyRow[]>();
  if (!requestIds.length) return out;
  const rows = await q
    .select()
    .from(canvasRequestReplies)
    .where(inArray(canvasRequestReplies.requestId, [...requestIds]))
    .orderBy(asc(canvasRequestReplies.id));
  for (const row of rows) out.set(row.requestId, [...(out.get(row.requestId) ?? []), row]);
  return out;
}

/** Who reads, and what that reader may learn. */
type View =
  | { reader: "owner"; now: Date; links: ReadonlyMap<string, CanvasShareRow> }
  | { reader: "chat"; now: Date }
  /** `token` builds the snapshot URL, and `shownTasks` are the task refs the canvas already shows. */
  | { reader: "guest"; now: Date; token: string; shownTasks: ReadonlySet<string> };

const guestLabel = (actor: string | null): string | null => (actor === null ? null : actor === "owner" || actor === "guest" ? actor : "chat");

function toReply(row: CanvasRequestReplyRow, view: View): RequestReply {
  const guest = view.reader === "guest";
  return {
    id: row.id,
    kind: row.authorKind,
    author: guest && row.authorKind === "chat" ? "chat" : row.author,
    body: row.body,
    tasks: guest ? row.tasks.filter((t) => view.shownTasks.has(t)) : row.tasks,
    elements: row.elements,
    createdAt: row.createdAt,
  };
}

function snapshotOf(l: Loaded, view: View): RequestSnapshot | null {
  if (l.r.snapshotAssetId === null || !l.snapshot) return null;
  const url =
    view.reader === "guest" ? `/api/share/${view.token}/requests/${l.r.publicId}/snapshot` : `/api/v1/requests/${l.r.ref}/snapshot`;
  return { url, ...l.snapshot };
}

function toRequest(l: Loaded, replies: readonly CanvasRequestReplyRow[], view: View): CanvasRequest {
  const { r } = l;
  const guest = view.reader === "guest";
  const status = statusOf(r, view.now);
  const held = isHeldRequest(status) && r.claimedBy !== null && r.claimedAt !== null && r.leaseExpiresAt !== null;
  const link = view.reader === "owner" && r.shareId !== null ? view.links.get(r.shareId) : undefined;
  // A request that went to the chat without the owner's review: what the chat wrote on it stays
  // with the owner. Otherwise a guest who talked the chat into quoting a file would read it here.
  const withheld = guest && r.direct;
  const byChat = r.closedBy !== null && r.closedBy !== "owner" && r.closedBy !== "guest";
  return {
    id: r.publicId,
    ref: guest ? null : r.ref,
    canvas: guest ? null : l.canvasRef,
    status,
    author: { kind: r.authorKind, name: r.authorKind === "owner" ? "owner" : r.guestName },
    link: link
      ? {
          id: link.id,
          label: link.label,
          status: link.revokedAt ? "revoked" : link.expiresAt && link.expiresAt.getTime() <= view.now.getTime() ? "expired" : "active",
        }
      : null,
    direct: r.direct,
    body: r.body,
    edited: r.edited,
    scope: r.selection.length ? "elements" : "canvas",
    selection: guest ? r.selection.map((i) => ({ ...i, tasks: i.tasks.filter((t) => view.shownTasks.has(t)) })) : r.selection,
    snapshot: snapshotOf(l, view),
    claim: held ? { by: guest ? "chat" : r.claimedBy!, at: r.claimedAt!, leaseExpiresAt: r.leaseExpiresAt! } : null,
    resolution: withheld && byChat ? "" : r.resolution,
    changed: { elements: r.changedElements, tasks: guest ? r.changedTasks.filter((t) => view.shownTasks.has(t)) : r.changedTasks },
    replies: replies.filter((p) => !(withheld && p.authorKind === "chat")).map((p) => toReply(p, view)),
    attention: !guest && held && r.attention,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    sentAt: r.sentAt,
    closedAt: r.closedAt,
    closedBy: guest ? guestLabel(r.closedBy) : r.closedBy,
  };
}

/** The server's line about who sent a request. Null for the owner's own. */
function noticeOf(r: CanvasRequestRow): string | null {
  if (r.authorKind !== "guest") return null;
  return r.direct ? directNotice(r.guestName) : approvedNotice(r.guestName, r.edited);
}

function toListItem(l: Loaded, replyCount: number, now: Date): RequestListItem {
  const { replies: _replies, ...rest } = toRequest(l, [], { reader: "chat", now });
  void _replies;
  return { ...rest, ref: l.r.ref, canvas: l.canvasRef, canvasTitle: l.canvasTitle, notice: noticeOf(l.r), replyCount };
}

/**
 * One request by ref, with its canvas. 404 when it is missing, outside the caller's Spaces, or, for
 * a chat, not sent to chats: the three cases read the same. `forUpdate` locks the request row.
 */
async function loadRequest(q: DbOrTx, access: Access, ref: string, opts: { forUpdate?: boolean } = {}): Promise<{ row: CanvasRequestRow; canvas: CanvasRow }> {
  const r = parse(requestRef, ref);
  const query = q.select().from(canvasRequests).where(eq(canvasRequests.ref, r));
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  if (!row) throw notFound(r);
  assertSpace(access, row.spaceId, `Request ${r} not found`);
  if (!isOwner(access) && row.sentAt === null) throw notFound(r);
  const [canvas] = await q.select().from(canvases).where(eq(canvases.id, row.canvasId));
  if (!canvas) throw notFound(r);
  return { row, canvas };
}

async function loadedOf(q: DbOrTx, id: number): Promise<Loaded> {
  const [l] = await selectRequests(q, eq(canvasRequests.id, id));
  if (!l) throw new NotFound("Request not found");
  return l;
}

async function linksOf(q: DbOrTx, rows: readonly CanvasRequestRow[]): Promise<Map<string, CanvasShareRow>> {
  const ids = [...new Set(rows.map((r) => r.shareId).filter((id): id is string => id !== null))];
  if (!ids.length) return new Map();
  const found = await q.select().from(canvasShares).where(inArray(canvasShares.id, ids));
  return new Map(found.map((s) => [s.id, s]));
}

/** A request as the owner reads it, read again after a write. */
async function ownerView(q: DbOrTx, id: number, now: Date): Promise<CanvasRequest> {
  const l = await loadedOf(q, id);
  return toRequest(l, (await repliesOf(q, [id])).get(id) ?? [], { reader: "owner", now, links: await linksOf(q, [l.r]) });
}

// ── Creating ─────────────────────────────────────────────────────────────────

/** The checks on a snapshot that need no database. SVG is refused: a snapshot is a picture of the canvas. */
function prepareSnapshot(snapshot: RequestSnapshotInput | undefined, guest: boolean): PreparedAsset | null {
  if (!snapshot?.data?.length) return null;
  const image = prepareAsset(snapshot.data, { filename: snapshot.filename ?? "request-snapshot.png", guest });
  if (image.contentType === "image/svg+xml" || image.contentType === "image/gif") throw new Invalid("The snapshot must be a PNG, JPEG or WebP image.");
  return image;
}

type NewRequest = {
  canvas: CanvasRow;
  name: string;
  body: string;
  elements: string[];
  idempotencyKey: string;
  image: PreparedAsset | null;
  author: { kind: "owner" } | { kind: "guest"; name: string; share: CanvasShareRow; keyHash: string };
  now: Date;
};

/**
 * Stores one request inside the caller's transaction. A row with the same idempotency key on the
 * canvas is returned as it is, and nothing is stored a second time. Returns the row id, whether it
 * was already there, and whether final requests that held a snapshot were pruned.
 */
async function insertRequestTx(tx: Tx, n: NewRequest): Promise<{ id: number; existing: boolean; pruned: boolean; stored: number }> {
  const { canvas, now } = n;
  const same = and(eq(canvasRequests.canvasId, canvas.id), eq(canvasRequests.idempotencyKey, n.idempotencyKey));
  const [there] = await tx.select({ id: canvasRequests.id }).from(canvasRequests).where(same);
  if (there) return { id: there.id, existing: true, pruned: false, stored: 0 };

  // Final requests are kept for 90 days. The oldest go when a new one arrives.
  const old = await tx
    .delete(canvasRequests)
    .where(
      and(
        eq(canvasRequests.canvasId, canvas.id),
        inArray(canvasRequests.status, ["done", "declined", "cancelled"]),
        lt(canvasRequests.closedAt, new Date(now.getTime() - REQUEST_KEEP_DAYS * DAY)),
      ),
    )
    .returning({ snapshot: canvasRequests.snapshotAssetId });
  const guest = n.author.kind === "guest" ? n.author : null;
  const direct = !!guest && guest.share.directRequests;
  const sent = !guest || direct;
  // Two separate counts, so that guests whose requests wait for approval cannot use up the room
  // the owner's own requests need.
  const [count] = await tx
    .select({
      open: sql<number>`(count(*) filter (where ${canvasRequests.status} in ('sent', 'claimed', 'working')))::int`,
      pending: sql<number>`(count(*) filter (where ${canvasRequests.status} = 'pending_approval'))::int`,
      pendingOfLink: sql<number>`(count(*) filter (where ${canvasRequests.status} = 'pending_approval' and ${canvasRequests.shareId} = ${guest?.share.id ?? ""}))::int`,
    })
    .from(canvasRequests)
    .where(and(eq(canvasRequests.canvasId, canvas.id), inArray(canvasRequests.status, ["pending_approval", "sent", "claimed", "working"])));
  if (sent) {
    if (Number(count.open) >= MAX_OPEN_REQUESTS_PER_CANVAS)
      throw new Invalid(`${capital(n.name)} already has ${MAX_OPEN_REQUESTS_PER_CANVAS} open requests. Close some first.`);
  } else if (Number(count.pendingOfLink) >= MAX_PENDING_REQUESTS_PER_LINK || Number(count.pending) >= MAX_PENDING_REQUESTS_PER_CANVAS) {
    throw new RateLimited("Too many requests are waiting for the owner's approval. Try again once the owner has answered some.", 60 * 60);
  }

  const selection = await selectionOf(tx, canvas.id, n.elements, n.name);
  let snapshotAssetId: number | null = null;
  let stored = 0;
  if (n.image) {
    const asset = await storeAssetTx(tx, canvas.spaceId, n.image, {
      actor: guest ? `guest:${guest.name}` : "owner",
      now,
      shareId: guest?.share.id,
      guest: !!guest,
    });
    snapshotAssetId = asset.id;
    stored = n.image.size;
  }
  const number = await nextCounter(tx, "request");
  const [row] = await tx
    .insert(canvasRequests)
    .values({
      ref: `RQ-${number}`,
      publicId: randomBase32(20),
      canvasId: canvas.id,
      spaceId: canvas.spaceId,
      authorKind: n.author.kind,
      guestName: guest?.name ?? "",
      shareId: guest?.share.id ?? null,
      guestKeyHash: guest?.keyHash ?? null,
      direct,
      body: n.body,
      selection,
      snapshotAssetId,
      status: sent ? "sent" : "pending_approval",
      idempotencyKey: n.idempotencyKey,
      createdAt: now,
      updatedAt: now,
      sentAt: sent ? now : null,
    })
    .onConflictDoNothing({ target: [canvasRequests.canvasId, canvasRequests.idempotencyKey] })
    .returning({ id: canvasRequests.id, ref: canvasRequests.ref });
  if (!row) {
    // Another submit of the same form won the insert.
    const [winner] = await tx.select({ id: canvasRequests.id }).from(canvasRequests).where(same);
    if (!winner) throw new Error("canvas request: the insert met a conflict and the row is not there");
    return { id: winner.id, existing: true, pruned: false, stored: 0 };
  }
  // A request that waits for approval leaves no line a chat could read (15.4).
  if (sent)
    await logActivity(
      tx,
      { actor: guest ? `guest:${guest.name}` : "owner" },
      {
        spaceId: canvas.spaceId,
        entityType: "canvas",
        entityRef: canvas.ref,
        action: "updated",
        summary: guest
          ? `guest:${guest.name} sent request ${row.ref} on ${canvas.ref} through the link${guest.share.label ? ` "${guest.share.label}"` : ""}`
          : `Sent request ${row.ref} on ${canvas.ref}`,
      },
    );
  return { id: row.id, existing: false, pruned: old.some((o) => o.snapshot !== null), stored };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Owner only. The request is `sent` at once: chats of the canvas's Space see it on their next call.
 * A second call with the same `idempotencyKey` returns the first request, with `existing: true`.
 */
export async function createRequest(
  access: Access,
  canvasRef: string,
  input: CreateRequestInput,
  snapshot?: RequestSnapshotInput,
  now: Date = new Date(),
): Promise<CanvasRequest> {
  const canvas = await canvasRead(canvasRef, async () => loadCanvas(await getDb(), access, canvasRef));
  if (!isOwner(access)) throw new Forbidden("Only the owner and guests of a share link send requests. A chat answers them.");
  const p = parseCanvas(createRequestInput, input ?? {});
  const image = prepareSnapshot(snapshot, false);
  const made = await canvasTx(canvas.ref, async (tx) => {
    const cur = await loadCanvas(tx, access, canvas.ref);
    assertNotArchived(cur, cur.ref);
    return insertRequestTx(tx, { canvas: cur, name: cur.ref, body: p.body, elements: p.elements, idempotencyKey: p.idempotencyKey, image, author: { kind: "owner" }, now });
  });
  noteRequestChange();
  if (made.pruned) await cleanupAfterWrite(canvas.spaceId, now);
  const view = await canvasRead(canvas.ref, async () => ownerView(await getDb(), made.id, now));
  return made.existing ? { ...view, existing: true } : view;
}

// ── The owner's side ─────────────────────────────────────────────────────────

/**
 * Owner only. Every open request of the canvas and the ones that closed in the last 90 days, newest
 * first, with their threads, plus the marker, the counts and whether a chat is connected.
 */
export async function listCanvasRequests(access: Access, canvasRef: string, now: Date = new Date()): Promise<OwnerRequestList> {
  return canvasRead(canvasRef, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, canvasRef);
    requireOwnerAccess(access);
    const loaded = await selectRequests(q, eq(canvasRequests.canvasId, canvas.id)).orderBy(desc(canvasRequests.id)).limit(OWNER_LIST_LIMIT);
    const replies = await repliesOf(q, loaded.map((l) => l.r.id));
    const links = await linksOf(q, loaded.map((l) => l.r));
    const pulse = await requestPulse(q, canvas, now);
    return { ...pulse, requests: loaded.map((l) => toRequest(l, replies.get(l.r.id) ?? [], { reader: "owner", now, links })) };
  });
}

/** What the owner's page polls between lists: one query. */
export async function getRequestPulse(access: Access, canvasRef: string, now: Date = new Date()) {
  return canvasRead(canvasRef, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, canvasRef);
    requireOwnerAccess(access);
    return requestPulse(q, canvas, now);
  });
}

/** One owner write to one request: the transaction, the row lock, the owner check, then the view. */
async function ownerWrite(
  access: Access,
  ref: string,
  now: Date,
  fn: (tx: Tx, row: CanvasRequestRow, canvas: CanvasRow) => Promise<{ freed?: boolean } | void>,
): Promise<CanvasRequest> {
  let cleanup: string | null = null;
  const id = await canvasTx(ref, async (tx) => {
    const { row, canvas } = await loadRequest(tx, access, ref, { forUpdate: true });
    requireOwnerAccess(access);
    const out = await fn(tx, row, canvas);
    if (out?.freed) cleanup = canvas.spaceId;
    return row.id;
  });
  noteRequestChange();
  if (cleanup !== null) await cleanupAfterWrite(cleanup, now);
  return canvasRead(ref, async () => ownerView(await getDb(), id, now));
}

/**
 * Owner only. Changes the text of a request that no chat has read: one that waits for approval, or
 * the owner's own while it waits for a chat. Editing a guest's text marks the request `edited`.
 */
export async function editRequest(access: Access, ref: string, input: { body: string }, now: Date = new Date()): Promise<CanvasRequest> {
  const p = parseCanvas(editRequestInput, input ?? {});
  return ownerWrite(access, ref, now, async (tx, row) => {
    const status = statusOf(row, now);
    const editable = status === "pending_approval" || (status === "sent" && row.authorKind === "owner" && row.status === "sent");
    if (!editable) throw cannot(`${row.ref} can no longer be edited: it is ${status === "sent" ? "with the chat" : status.replace("_", " ")}.`);
    if (p.body === row.body) return;
    await tx
      .update(canvasRequests)
      .set({ body: p.body, edited: row.edited || row.authorKind === "guest", updatedAt: now })
      .where(eq(canvasRequests.id, row.id));
  });
}

/**
 * Owner only. Sends a guest's waiting request to the chat, with the text changed first when `body`
 * is given. From here a chat can read it.
 */
export async function approveRequest(access: Access, ref: string, input: { body?: string; seen: Date | string }, now: Date = new Date()): Promise<CanvasRequest> {
  return ownerWrite(access, ref, now, async (tx, row, canvas) => {
    const p = parseCanvas(approveRequestInput, input ?? {});
    if (row.status !== "pending_approval") throw cannot(`${row.ref} is not waiting for approval.`);
    assertNotArchived(canvas, canvas.ref);
    // Read under the row lock: a guest's edit that landed after the owner's page loaded the text
    // stops the approval, so a text the owner never read is never sent.
    if (row.updatedAt.getTime() !== p.seen.getTime())
      throw new Conflict(`${row.ref} changed after you opened it. Read it again, then approve it.`, { rule: "stale" satisfies ErrorRule });
    const edited = p.body !== undefined && p.body !== row.body;
    await tx
      .update(canvasRequests)
      .set({ status: "sent", sentAt: now, updatedAt: now, ...(edited ? { body: p.body, edited: true } : {}) })
      .where(eq(canvasRequests.id, row.id));
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `Approved request ${row.ref} from a guest on ${canvas.ref}${edited ? " after editing it" : ""}`,
    });
  });
}

async function closeTx(tx: Tx, row: CanvasRequestRow, to: "declined" | "cancelled", by: string, reason: string, now: Date): Promise<void> {
  await tx
    .update(canvasRequests)
    .set({ status: to, resolution: reason, closedAt: now, closedBy: by, updatedAt: now, leaseExpiresAt: null, attention: false })
    .where(eq(canvasRequests.id, row.id));
}

/** Owner only. Turns down a guest's request that waits for approval. No chat ever reads it. */
export async function declineRequest(access: Access, ref: string, input: { reason?: string } = {}, now: Date = new Date()): Promise<CanvasRequest> {
  const p = parseCanvas(closeRequestInput, input ?? {});
  return ownerWrite(access, ref, now, async (tx, row) => {
    if (row.status !== "pending_approval") throw cannot(`${row.ref} is not waiting for approval. Cancel it instead.`);
    await closeTx(tx, row, "declined", "owner", p.reason ?? "", now);
  });
}

/** Owner only. Stops any request that is not final. A chat that holds it gets a 409 on its next update. */
export async function cancelRequest(access: Access, ref: string, input: { reason?: string } = {}, now: Date = new Date()): Promise<CanvasRequest> {
  const p = parseCanvas(closeRequestInput, input ?? {});
  return ownerWrite(access, ref, now, async (tx, row, canvas) => {
    if (isFinalRequest(row.status)) throw cannot(`${row.ref} is already ${row.status}.`);
    await closeTx(tx, row, "cancelled", "owner", p.reason ?? "", now);
    if (row.sentAt !== null)
      await logActivity(tx, access, {
        spaceId: canvas.spaceId,
        entityType: "canvas",
        entityRef: canvas.ref,
        action: "updated",
        summary: `Cancelled request ${row.ref} on ${canvas.ref}`,
      });
  });
}

// ── The thread ───────────────────────────────────────────────────────────────

async function addReplyTx(tx: Tx, row: CanvasRequestRow, kind: "owner" | "chat", author: string, p: { body: string; tasks?: string[]; elements?: string[] }, now: Date) {
  const [{ n }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(canvasRequestReplies)
    .where(eq(canvasRequestReplies.requestId, row.id));
  if (Number(n) >= MAX_REPLIES_PER_REQUEST) throw new Invalid(`${row.ref} already has ${MAX_REPLIES_PER_REQUEST} replies. Send a new request.`);
  await tx.insert(canvasRequestReplies).values({ requestId: row.id, authorKind: kind, author, body: p.body, tasks: p.tasks ?? [], elements: p.elements ?? [], createdAt: now });
}

/**
 * A reply in the thread of a request. The owner may reply while the request is open; on a request a
 * chat holds, that makes it count as waiting again until the chat reads it. A chat replies on a
 * request it holds, or takes a free one by replying. A guest never writes here.
 */
export async function replyToRequest(access: Access, ref: string, input: ReplyRequestInput, now: Date = new Date()): Promise<CanvasRequest | RequestForAgent> {
  const p = parseCanvas(replyRequestInput, input ?? {});
  if (isOwner(access))
    return ownerWrite(access, ref, now, async (tx, row) => {
      if (isFinalRequest(row.status)) throw cannot(`${row.ref} is ${row.status}. Send a new request.`);
      await addReplyTx(tx, row, "owner", "owner", p, now);
      await tx
        .update(canvasRequests)
        .set({ updatedAt: now, attention: isHeldRequest(statusOf(row, now)) })
        .where(eq(canvasRequests.id, row.id));
    });
  return agentWrite(access, ref, now, async (tx, row) => {
    await holdTx(tx, row, access.actor, now);
    await addReplyTx(tx, row, "chat", access.actor, p, now);
  });
}

// ── A chat's side ────────────────────────────────────────────────────────────

const isChat = (access: Access) => !isOwner(access);

function statusFilter(statuses: readonly string[] | undefined, now: Date, holder: string | null): SQL | undefined {
  const wanted = statuses?.length ? statuses : ["waiting"];
  if (wanted.includes("all")) return undefined;
  const held = (s: string) => sql`(${canvasRequests.status} = ${s} and ${canvasRequests.leaseExpiresAt} > ${stamp(now)})`;
  const parts = wanted.map((s) =>
    s === "waiting"
      ? waitingAt(now, holder)
      : s === "open"
        ? sql`${canvasRequests.status} in ('sent', 'claimed', 'working')`
        : s === "sent"
          ? freeAt(now)
          : s === "claimed" || s === "working"
            ? held(s)
            : sql`${canvasRequests.status} = ${s}`,
  );
  return or(...parts);
}

/**
 * Requests of the caller's Spaces, oldest first so the one that waited longest comes first. `status`
 * defaults to `waiting`. A chat never gets a request that was not sent to chats, whatever it asks for.
 */
export async function listRequests(access: Access, input: ListRequestsInput = {}, now: Date = new Date()): Promise<RequestListItem[]> {
  const p = parse(listRequestsInput, input ?? {});
  return canvasRead("requests", async () => {
    const q = await getDb();
    const where = and(
      spaceScope(access, canvasRequests.spaceId, p.spaces),
      isChat(access) ? agentVisible() : undefined,
      // For a chat, a held request with an unread reply waits only for the chat that holds it.
      statusFilter(p.status, now, isChat(access) ? access.actor : null),
      p.canvas ? eq(canvases.ref, p.canvas) : undefined,
      p.since ? gt(canvasRequests.updatedAt, p.since) : undefined,
      isNull(canvases.archivedAt),
    );
    const loaded = await selectRequests(q, where)
      .orderBy(asc(canvasRequests.id))
      .limit(p.limit ?? LIST_LIMIT);
    const ids = loaded.map((l) => l.r.id);
    const counts = ids.length
      ? await q
          .select({ id: canvasRequestReplies.requestId, n: sql<number>`count(*)::int` })
          .from(canvasRequestReplies)
          .where(inArray(canvasRequestReplies.requestId, ids))
          .groupBy(canvasRequestReplies.requestId)
      : [];
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]));
    return loaded.map((l) => toListItem(l, byId.get(l.r.id) ?? 0, now));
  });
}

/** The frames a selection sits in, for the outline a chat gets: a frame's own id, or the frame of an element. `none` stands for loose elements. */
function framesOf(selection: readonly RequestItem[]): string[] | undefined {
  if (!selection.length) return undefined;
  const keys = new Set<string>();
  for (const item of selection) keys.add(item.kind === "frame" ? item.id : (item.frame ?? "none"));
  return [...keys].slice(0, OUTLINE_FRAMES_MAX);
}

async function agentView(q: DbOrTx, id: number, now: Date): Promise<RequestForAgent> {
  const l = await loadedOf(q, id);
  const { r } = l;
  const [found] = await q
    .select({ canvas: canvases, space: spaceRefCols })
    .from(canvases)
    .innerJoin(spaces, eq(spaces.id, canvases.spaceId))
    .where(eq(canvases.id, r.canvasId));
  if (!found) throw new NotFound("Request not found");
  const ids = r.selection.map((i) => i.id);
  const rows = ids.length
    ? await q
        .select()
        .from(canvasElements)
        .where(and(eq(canvasElements.canvasId, r.canvasId), isNull(canvasElements.deletedAt), inArray(canvasElements.id, ids)))
    : [];
  const live = new Map(rows.map((row) => [row.id, toElement(row)]));
  const outline = await readOutline(q, found.canvas, found.canvas.ref, { frames: framesOf(r.selection), maxLines: OUTLINE_MAX_LINES });
  const base = toRequest(l, (await repliesOf(q, [id])).get(id) ?? [], { reader: "chat", now });
  return {
    ...base,
    ref: r.ref,
    canvas: l.canvasRef,
    canvasTitle: l.canvasTitle,
    space: toSpaceRef(found.space) as SpaceRef,
    notice: noticeOf(r),
    handling: handlingText(r.ref),
    elements: ids.map((i) => live.get(i)).filter((e): e is CanvasElement => e !== undefined),
    missing: ids.filter((i) => !live.has(i)),
    outline,
  };
}

/**
 * One request with the canvas as it is now: the selected elements, the ones that are gone, and the
 * outline of the frames they sit in. Reading does not claim it and does not renew a claim. When the
 * chat that holds it reads it, the owner's reply on it counts as read.
 */
export async function getRequest(access: Access, ref: string, now: Date = new Date()): Promise<RequestForAgent> {
  return canvasRead(ref, async () => {
    const q = await getDb();
    const { row } = await loadRequest(q, access, ref);
    // The chat that holds it has now read the owner's reply: the request stops counting as waiting.
    if (isChat(access) && row.attention && row.claimedBy === access.actor && isHeldRequest(statusOf(row, now))) {
      await q
        .update(canvasRequests)
        .set({ attention: false, updatedAt: now })
        .where(and(eq(canvasRequests.id, row.id), eq(canvasRequests.attention, true), eq(canvasRequests.claimedBy, access.actor)));
      noteRequestChange();
    }
    return agentView(q, row.id, now);
  });
}

/**
 * Makes `actor` the holder of the request, inside a transaction that holds the row lock. A free
 * request (sent, or held by a chat whose lease passed) is taken. One the actor already holds has its
 * lease renewed and its unread mark cleared, unless `fresh` asks for a first claim, which is then a
 * 409. One another chat holds is a 409 that names the holder.
 */
async function holdTx(tx: Tx, row: CanvasRequestRow, actor: string, now: Date, to?: "claimed" | "working", opts: { fresh?: boolean } = {}): Promise<void> {
  if (isFinalRequest(row.status)) throw cannot(`${row.ref} is ${row.status}. Nothing more can be done on it.`);
  if (row.status === "pending_approval") throw notFound(row.ref);
  const status = statusOf(row, now);
  const mine = isHeldRequest(status) && row.claimedBy === actor;
  // Two chats in one repo carry the same name, so a claim never counts as "mine": the first one wins.
  if (mine && opts.fresh)
    throw new Conflict(
      `${row.ref} was already claimed under the name ${row.claimedBy} at ${row.claimedAt?.toISOString()}. If that was this chat, carry on: th request ${row.ref} prints it. If not, another chat with the same name has it: take another request.`,
      { rule: "locked" satisfies ErrorRule },
    );
  if (isHeldRequest(status) && !mine)
    throw new Conflict(`${row.ref} is held by ${row.claimedBy} until ${row.leaseExpiresAt?.toISOString()}. Take another request.`, {
      rule: "locked" satisfies ErrorRule,
    });
  const next = to ?? (mine && row.status === "working" ? "working" : "claimed");
  await tx
    .update(canvasRequests)
    .set({
      status: next,
      claimedBy: actor,
      claimedAt: mine ? row.claimedAt : now,
      leaseExpiresAt: leaseFor(next, now),
      attention: false,
      updatedAt: now,
    })
    .where(eq(canvasRequests.id, row.id));
}

/** One write by a chat to one request: the transaction, the row lock, then the request as a chat reads it. */
async function agentWrite(access: Access, ref: string, now: Date, fn: (tx: Tx, row: CanvasRequestRow, canvas: CanvasRow) => Promise<void>): Promise<RequestForAgent> {
  if (!isChat(access)) throw new Forbidden("Only a chat can take a request. Reply, approve or cancel it instead.");
  const id = await canvasTx(ref, async (tx) => {
    const { row, canvas } = await loadRequest(tx, access, ref, { forUpdate: true });
    await fn(tx, row, canvas);
    return row.id;
  });
  noteRequestChange();
  return canvasRead(ref, async () => agentView(await getDb(), id, now));
}

/**
 * Takes a request for the calling chat, for 15 minutes. Two chats that claim at once: one wins, and
 * the other gets a 409 that names the winner, also when both carry the same name, which two chats in
 * one repo do. A held request is renewed by `working`, a reply or `done`, never by a second claim.
 * The answer is the whole request, so one call takes it and reads it.
 */
export async function claimRequest(access: Access, ref: string, now: Date = new Date()): Promise<RequestForAgent> {
  return agentWrite(access, ref, now, (tx, row) => holdTx(tx, row, access.actor, now, undefined, { fresh: true }));
}

/**
 * `working`: the chat started, and its lease becomes an hour. `done` with a `summary`, and the
 * elements and tasks it changed. `declined` with a `reason`. `released`: back to `sent` for another
 * chat. The first three take a free request for the caller first.
 */
export async function setRequestStatus(access: Access, ref: string, input: AgentStatusInput, now: Date = new Date()): Promise<RequestForAgent> {
  const p = parseCanvas(agentStatusInput, input ?? {});
  return agentWrite(access, ref, now, async (tx, row, canvas) => {
    if (p.status === "released") {
      if (isFinalRequest(row.status)) throw cannot(`${row.ref} is ${row.status}.`);
      if (row.status === "pending_approval") throw notFound(row.ref);
      if (!isHeldRequest(statusOf(row, now))) return;
      if (row.claimedBy !== access.actor) throw new Conflict(`${row.ref} is held by ${row.claimedBy}, not by you.`, { rule: "locked" satisfies ErrorRule });
      await tx
        .update(canvasRequests)
        // `claimed_at` stays: it marks that a chat took the request once, which ends a guest's right to edit it.
        .set({ status: "sent", claimedBy: null, leaseExpiresAt: null, attention: false, updatedAt: now })
        .where(eq(canvasRequests.id, row.id));
      return;
    }
    await holdTx(tx, row, access.actor, now, p.status === "working" ? "working" : undefined);
    if (p.status === "working") return;
    const done = p.status === "done";
    await tx
      .update(canvasRequests)
      .set({
        status: p.status,
        resolution: (done ? p.summary : p.reason) ?? "",
        changedElements: done ? (p.elements ?? []) : [],
        changedTasks: done ? (p.tasks ?? []) : [],
        closedAt: now,
        closedBy: access.actor,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(canvasRequests.id, row.id));
    await logActivity(tx, access, {
      spaceId: canvas.spaceId,
      entityType: "canvas",
      entityRef: canvas.ref,
      action: "updated",
      summary: `${done ? "Finished" : "Declined"} request ${row.ref} on ${canvas.ref}`,
    });
  });
}

/**
 * The snapshot of a request, for the owner or a chat of its Space. 404 when the request has none.
 * `notModified` when `ifNoneMatch` holds its ETag.
 */
export async function getRequestSnapshot(access: Access, ref: string, opts: { ifNoneMatch?: string | null } = {}): Promise<AssetFileResult> {
  return canvasRead(ref, async () => {
    const q = await getDb();
    const { row } = await loadRequest(q, access, ref);
    return snapshotFile(q, row, opts);
  });
}

async function snapshotFile(q: DbOrTx, row: CanvasRequestRow, opts: { ifNoneMatch?: string | null }, onServe?: (size: number) => Promise<void>): Promise<AssetFileResult> {
  const missing = new NotFound("This request has no snapshot");
  if (row.snapshotAssetId === null) throw missing;
  const inSpace = and(eq(canvasAssets.id, row.snapshotAssetId), eq(canvasAssets.spaceId, row.spaceId));
  const [meta] = await q
    .select({ contentType: canvasAssets.contentType, filename: canvasAssets.filename, size: canvasAssets.size, sha256: canvasAssets.sha256 })
    .from(canvasAssets)
    .where(inSpace);
  if (!meta) throw missing;
  const file = { contentType: meta.contentType as AssetType, filename: meta.filename, size: meta.size, sha256: meta.sha256 };
  if (etagMatches(opts.ifNoneMatch, meta.sha256)) return { notModified: true, ...file };
  await onServe?.(meta.size);
  const [data] = await q.select({ data: canvasAssets.data }).from(canvasAssets).where(inSpace);
  if (!data) throw missing;
  return { notModified: false, ...file, data: data.data };
}

/**
 * What `th listen` asks about every 30 seconds: it marks the chat as listening in its Spaces, then
 * returns the requests that wait. When nothing waits, which is nearly every ask, that is one
 * `select exists` and no list. The owner gets the list and marks nothing.
 */
export async function listenForRequests(access: Access, now: Date = new Date()): Promise<RequestListItem[]> {
  await touchPresenceQuietly(access, now, { listening: true });
  if (isChat(access)) {
    if (access.spaces === "all" || !access.spaces.length) return [];
    const spaceIds = access.spaces;
    const any = await canvasRead("requests", async () => {
      const [row] = rowsOf<{ any: boolean }>(
        await (await getDb()).execute(sql`
          select exists (
            select 1 from canvas_requests r join canvases c on c.id = r.canvas_id
            where ${inArray(sql`r.space_id`, spaceIds)} and ${agentVisible(sql`r`)} and ${waitingAt(now, access.actor, sql`r`)} and c.archived_at is null
          ) as any`),
      );
      return row?.any === true;
    });
    if (!any) return [];
  }
  return listRequests(access, { status: "waiting" }, now);
}

/** The requests the stop hook may offer a chat: they wait for it, and no hook was handed them in the last 10 minutes. */
const offerable = (access: Access, now: Date): SQL =>
  and(
    spaceScope(access, canvasRequests.spaceId),
    agentVisible(),
    waitingAt(now, access.actor),
    or(isNull(canvasRequests.hookOfferedAt), lt(canvasRequests.hookOfferedAt, new Date(now.getTime() - HOOK_OFFER_MINUTES * 60 * SECOND))),
    isNull(canvases.archivedAt),
  )!;

export type HookOffer = { ref: string; decision: "block"; reason: string };

/**
 * What the stop hook asks when a chat is about to stop: the oldest request that waits and that the
 * hook has not handed to a chat in the last 10 minutes, as the decision Claude Code's Stop hook
 * reads. Null when there is none. This only reads: the request counts as offered once the hook says
 * it printed the decision (`ackHookOffer`), so an answer that came too late for the hook's 2 second
 * limit hides nothing. It records no presence either: the chat that asks is stopping.
 */
export async function offerRequestToHook(access: Access, now: Date = new Date()): Promise<HookOffer | null> {
  if (!isChat(access) || access.spaces === "all" || !access.spaces.length) return null;
  const spaceIds = access.spaces;
  return canvasRead("request hook", async () => {
    const [l] = await selectRequests(await getDb(), offerable(access, now)).orderBy(asc(canvasRequests.id)).limit(1);
    if (!l) return null;
    const waiting = Math.max(1, await waitingCount(spaceIds, access.actor, now));
    return { ref: l.r.ref, decision: "block" as const, reason: hookReason(toListItem(l, 0, now), waiting) };
  });
}

/**
 * The stop hook printed its decision for this request: it is not offered again for 10 minutes, so a
 * chat that passes on it is not asked again at the end of its next turn. True when a request was marked.
 */
export async function ackHookOffer(access: Access, ref: string, now: Date = new Date()): Promise<boolean> {
  if (!isChat(access) || access.spaces === "all" || !access.spaces.length) return false;
  const r = parse(requestRef, ref);
  return canvasRead("request hook", async () => {
    // `updated_at` stays: an offer is not a change a page needs to hear about.
    const rows = await (await getDb())
      .update(canvasRequests)
      .set({ hookOfferedAt: now })
      .where(and(eq(canvasRequests.ref, r), spaceScope(access, canvasRequests.spaceId), agentVisible()))
      .returning({ id: canvasRequests.id });
    return rows.length > 0;
  });
}

// ── A guest's side (a share link with `ask` or `edit`) ───────────────────────

const cannotAsk = () => new Forbidden("This link cannot send requests", { rule: "not_allowed" satisfies ErrorRule });

function assertAskLink(share: { mode: string; frozen: boolean }): void {
  if (!canAsk(share)) throw cannotAsk();
}

/** The hash of the secret the guest's browser sent, or null when it sent none that fits. */
function guestKeyHash(key: string | null | undefined): string | null {
  return typeof key === "string" && GUEST_KEY_PATTERN.test(key) ? sha256(`guest-key:${key}`) : null;
}

function requireGuestKey(key: string | null | undefined): string {
  const hash = guestKeyHash(key);
  if (!hash) throw new Invalid("Send the X-Guest-Key header: 22 to 64 letters, digits, dashes or underscores that this browser keeps.", { rule: "bad_value" satisfies ErrorRule });
  return hash;
}

/** Counts one request against the link's day. Its own statement that commits before the write, so a failed request counts too. */
async function countRequest(resolved: ResolvedShare, now: Date): Promise<void> {
  const over = windowOver(canvasShares.requestDayStart, now, DAY);
  const [row] = await canvasRead(resolved.canvas.ref, async () =>
    (await getDb())
      .update(canvasShares)
      .set({
        requestDayCount: sql`case when ${over} then 1 else ${canvasShares.requestDayCount} + 1 end`,
        requestDayStart: sql`case when ${over} then ${stamp(now)} else ${canvasShares.requestDayStart} end`,
      })
      .where(eq(canvasShares.id, resolved.share.id))
      .returning({ count: canvasShares.requestDayCount, start: canvasShares.requestDayStart }),
  );
  if (!row) throw linkUnavailable();
  if (row.count > GUEST_REQUESTS_PER_DAY) {
    const wait = waitSeconds(row.start, DAY, now);
    throw new RateLimited(`Too many requests through this link today. Try again in ${span(wait, Math.ceil)}.`, wait);
  }
}

/** The task refs the live elements of the canvas carry: all a guest may be told about tasks. */
async function shownTasks(q: DbOrTx, canvasId: number): Promise<Set<string>> {
  const rows = await q
    .selectDistinct({ task: sql<string | null>`${canvasElements.props}->>'task'` })
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvasId), isNull(canvasElements.deletedAt), sql`(${canvasElements.props}->>'task') is not null`));
  return new Set(rows.map((r) => r.task).filter((t): t is string => typeof t === "string"));
}

async function guestViewOf(q: DbOrTx, resolved: ResolvedShare, id: number, now: Date): Promise<CanvasRequest> {
  const l = await loadedOf(q, id);
  return toRequest(l, (await repliesOf(q, [id])).get(id) ?? [], {
    reader: "guest",
    now,
    token: shareToken(resolved.share.id),
    shownTasks: await shownTasks(q, resolved.canvas.id),
  });
}

/** The guest's own request on this link, by its opaque id. Any other id is a 404 that tells nothing. */
async function loadGuestRequest(q: DbOrTx, resolved: ResolvedShare, id: string, guestKey: string | null | undefined, opts: { forUpdate?: boolean } = {}): Promise<CanvasRequestRow> {
  const missing = new NotFound("Request not found");
  const hash = guestKeyHash(guestKey);
  if (!hash || typeof id !== "string" || !REQUEST_ID_PATTERN.test(id)) throw missing;
  const query = q
    .select()
    .from(canvasRequests)
    .where(
      and(
        eq(canvasRequests.publicId, id),
        eq(canvasRequests.canvasId, resolved.canvas.id),
        eq(canvasRequests.shareId, resolved.share.id),
        eq(canvasRequests.guestKeyHash, hash),
      ),
    );
  const [row] = opts.forUpdate ? await query.for("update") : await query;
  if (!row) throw missing;
  return row;
}

/**
 * A guest's request through a link with `ask` or `edit`. It is stored on the link's canvas. With the
 * link's direct delivery off, which is the default, it waits for the owner and no chat can read it.
 * With it on, it is `sent` at once and carries the fixed notice of 15.4.
 */
export async function shareCreateRequest(
  resolved: ResolvedShare,
  guestName: string | null,
  guestKey: string | null,
  input: CreateRequestInput,
  snapshot?: RequestSnapshotInput,
  now: Date = new Date(),
): Promise<CanvasRequest> {
  assertAskLink(resolved.share);
  const keyHash = requireGuestKey(guestKey);
  await countRequest(resolved, now);
  const p = parseCanvas(createRequestInput, input ?? {});
  const image = prepareSnapshot(snapshot, true);
  const name = guestActor(guestName).slice("guest:".length);
  let died = false;
  try {
    const made = await canvasTx(resolved.canvas.ref, async (tx) => {
      // The share row is judged again as read under its lock: a revoke may have come in between.
      const [share] = await tx.select().from(canvasShares).where(eq(canvasShares.id, resolved.share.id)).for("update");
      if (!share || !isActiveShare(share, now)) {
        died = true;
        throw linkUnavailable();
      }
      assertAskLink(share);
      const [canvas] = await tx.select().from(canvases).where(eq(canvases.id, resolved.canvas.id));
      if (!canvas || canvas.archivedAt || share.canvasId !== canvas.id) throw linkUnavailable();
      if (image && share.uploadBytes + image.size > GUEST_UPLOAD_BYTES_PER_LINK)
        throw new Invalid(`This link has used its ${formatLimit(GUEST_UPLOAD_BYTES_PER_LINK)} of uploads. Send the request without the picture.`);
      const out = await insertRequestTx(tx, {
        canvas,
        name: "this canvas",
        body: p.body,
        elements: p.elements,
        // Hashed with the guest's key, so one guest cannot find or block another guest's key.
        idempotencyKey: `g:${sha256(`${keyHash}:${p.idempotencyKey}`)}`,
        image,
        author: { kind: "guest", name, share, keyHash },
        now,
      });
      if (out.stored)
        await tx
          .update(canvasShares)
          .set({ uploadBytes: sql`${canvasShares.uploadBytes} + ${out.stored}` })
          .where(eq(canvasShares.id, share.id));
      return out;
    });
    noteRequestChange();
    if (made.pruned) await cleanupAfterWrite(resolved.canvas.spaceId, now);
    const view = await canvasRead(resolved.canvas.ref, async () => guestViewOf(await getDb(), resolved, made.id, now));
    return made.existing ? { ...view, existing: true } : view;
  } catch (err) {
    if (died) rememberDead(resolved.share.id, now);
    throw err;
  }
}

/**
 * The requests this browser sent through this link, newest first, with the chat's replies. Without a
 * guest key the list is empty. Nothing here names another guest's request, the Space, a ref or a chat.
 */
export async function shareListRequests(resolved: ResolvedShare, guestKey: string | null, now: Date = new Date()): Promise<GuestRequestList> {
  assertAskLink(resolved.share);
  const hash = guestKeyHash(guestKey);
  return canvasRead(resolved.canvas.ref, async () => {
    const q = await getDb();
    const version = await shareRequestsVersion(q, resolved.share.id, now);
    const approval = !resolved.share.directRequests;
    if (!hash) return { version, approval, requests: [] };
    const loaded = await selectRequests(
      q,
      and(eq(canvasRequests.canvasId, resolved.canvas.id), eq(canvasRequests.shareId, resolved.share.id), eq(canvasRequests.guestKeyHash, hash)),
    )
      .orderBy(desc(canvasRequests.id))
      .limit(GUEST_LIST_LIMIT);
    const replies = await repliesOf(q, loaded.map((l) => l.r.id));
    const view: View = { reader: "guest", now, token: shareToken(resolved.share.id), shownTasks: await shownTasks(q, resolved.canvas.id) };
    return { version, approval, requests: loaded.map((l) => toRequest(l, replies.get(l.r.id) ?? [], view)) };
  });
}

async function guestWrite(resolved: ResolvedShare, id: string, guestKey: string | null, now: Date, fn: (tx: Tx, row: CanvasRequestRow) => Promise<void>): Promise<CanvasRequest> {
  assertAskLink(resolved.share);
  const rowId = await canvasTx(resolved.canvas.ref, async (tx) => {
    const row = await loadGuestRequest(tx, resolved, id, guestKey, { forUpdate: true });
    await fn(tx, row);
    return row.id;
  });
  noteRequestChange();
  return canvasRead(resolved.canvas.ref, async () => guestViewOf(await getDb(), resolved, rowId, now));
}

/**
 * The author changes the text of their own request: while it waits for approval, or, when it went
 * straight to the chat, while no chat has taken it. Once the owner approved a text it cannot change,
 * because the change would reach the chat unread.
 */
export async function shareEditRequest(resolved: ResolvedShare, id: string, guestKey: string | null, input: { body: string }, now: Date = new Date()): Promise<CanvasRequest> {
  const p = parseCanvas(editRequestInput, input ?? {});
  return guestWrite(resolved, id, guestKey, now, async (tx, row) => {
    const gone = cannot("This request can no longer be edited.");
    // Once the owner changed the text it is the owner's: a guest's edit would put other words under it.
    if (row.edited) throw gone;
    if (row.status === "sent") {
      // Straight to the chat: only while the link still delivers that way, and only before any chat took it.
      const [share] = await tx.select().from(canvasShares).where(eq(canvasShares.id, resolved.share.id)).for("update");
      if (!row.direct || row.claimedAt !== null || !share || !isActiveShare(share, now) || !share.directRequests || !canAsk(share)) throw gone;
    } else if (row.status !== "pending_approval") throw gone;
    if (p.body === row.body) return;
    await tx.update(canvasRequests).set({ body: p.body, updatedAt: now }).where(eq(canvasRequests.id, row.id));
  });
}

/** The author takes their own request back, while it is not final. */
export async function shareCancelRequest(resolved: ResolvedShare, id: string, guestKey: string | null, now: Date = new Date()): Promise<CanvasRequest> {
  return guestWrite(resolved, id, guestKey, now, async (tx, row) => {
    if (isFinalRequest(row.status)) throw cannot(`This request is already ${row.status}.`);
    await closeTx(tx, row, "cancelled", "guest", "", now);
  });
}

/** The snapshot of the guest's own request. It counts against the link's hourly image allowance. */
export async function shareRequestSnapshot(
  resolved: ResolvedShare,
  id: string,
  guestKey: string | null,
  opts: { ifNoneMatch?: string | null } = {},
  now: Date = new Date(),
): Promise<AssetFileResult> {
  assertAskLink(resolved.share);
  return canvasRead(resolved.canvas.ref, async () => {
    const q = await getDb();
    const row = await loadGuestRequest(q, resolved, id, guestKey);
    return snapshotFile(q, row, opts, (size) => countRead(resolved.share, size, now, resolved.canvas.ref));
  });
}
