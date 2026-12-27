/**
 * The cheap reads around canvas requests (docs/canvas/SPEC.md 15.5 and 15.6): how many wait for a
 * chat, whether a chat is connected to a Space, and the marker an open page polls. Its own file, with
 * no import from the canvas services, so `canvases.ts`, the API wrapper and the MCP tools can use it.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { getDb, type DbOrTx } from "../db";
import { agentPresence, canvases, canvasRequests } from "../db/schema";
import { PRESENCE_LISTEN_SECONDS, PRESENCE_LISTEN_WRITE_SECONDS, PRESENCE_RECENT_SECONDS, WAITING_COUNT_HOLD_MS } from "@/lib/canvas/requests";
import type { Access, AgentPresence, RequestPulse } from "@/lib/types";
import { isOwner, rowsOf } from "./context";

const SECOND = 1000;
/** A chat's calls write its presence at most this often per Space on one server instance. */
const PRESENCE_WRITE_MS = 30 * SECOND;
const MEMORY_MAX = 2000;

export const stamp = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/**
 * True for a request a chat can take now: `sent`, or held by a chat whose lease has passed. `r` is
 * the name `canvas_requests` goes by in the query.
 */
export const freeAt = (now: Date, r: SQL = sql`${canvasRequests}`): SQL =>
  sql`(${r}.status = 'sent' or (${r}.status in ('claimed', 'working') and ${r}.lease_expires_at <= ${stamp(now)}))`;

/**
 * True for a request that waits for the chat named `holder`: one it can take, or one it holds that
 * has a reply from the owner it has not read. This is what the count, `th listen` and the stop hook
 * see. A reply on a request another chat holds waits for that chat alone, so it never wakes this one.
 * `holder` null is the owner's view: every held request with an unread reply.
 */
export const waitingAt = (now: Date, holder: string | null, r: SQL = sql`${canvasRequests}`): SQL =>
  sql`(${freeAt(now, r)} or (${r}.status in ('claimed', 'working') and ${r}.attention${holder === null ? sql`` : sql` and ${r}.claimed_by = ${holder}`}))`;

/** True for a request a chat may read at all: one that was sent to chats at some point. */
export const agentVisible = (r: SQL = sql`${canvasRequests}`): SQL => sql`${r}.sent_at is not null`;

// ── What one server instance remembers ───────────────────────────────────────

type Held = { at: number; n: number };
type Written = { at: number; actor: string; listening: boolean };
const g = globalThis as unknown as { __taskhubWaiting?: Map<string, Held>; __taskhubPresence?: Map<string, Written> };
const waitingHeld = (g.__taskhubWaiting ??= new Map<string, Held>());
const presenceWritten = (g.__taskhubPresence ??= new Map<string, Written>());

/** Drops the held counts, after a write on this instance changed what waits. */
export function noteRequestChange(): void {
  waitingHeld.clear();
}

/** Drops everything this instance remembers about requests and presence. For tests. */
export function forgetRequestMemory(): void {
  waitingHeld.clear();
  presenceWritten.clear();
}

const isAgent = (access: Access): access is Access & { spaces: string[] } => !isOwner(access) && access.spaces !== "all" && access.spaces.length > 0;

// ── Waiting count (the `X-Taskhub-Requests` header) ──────────────────────────

/**
 * How many requests wait for a chat in these Spaces: one count over the index on (space_id, status),
 * joined to the canvas by its key to leave archived canvases out.
 * The answer is held for 5 seconds per server instance, so a chat that makes many calls costs one
 * query in that time. A request that waits for the owner's approval is never counted.
 */
export async function waitingCount(spaceIds: readonly string[], actor: string, now: Date = new Date()): Promise<number> {
  if (!spaceIds.length) return 0;
  // The actor is part of the key: a reply on a held request waits for its holder only.
  const key = `${[...spaceIds].sort().join(",")}\n${actor}`;
  const held = waitingHeld.get(key);
  if (held && now.getTime() >= held.at && now.getTime() - held.at < WAITING_COUNT_HOLD_MS) return held.n;
  const [row] = await (await getDb())
    .select({ n: sql<number>`count(*)::int` })
    .from(canvasRequests)
    .innerJoin(canvases, eq(canvases.id, canvasRequests.canvasId))
    // An archived canvas takes no work, so its requests wait for nobody until it is restored.
    .where(and(inArray(canvasRequests.spaceId, [...spaceIds]), agentVisible(), waitingAt(now, actor), isNull(canvases.archivedAt)));
  const n = Number(row?.n ?? 0);
  if (waitingHeld.size >= MEMORY_MAX) waitingHeld.clear();
  waitingHeld.set(key, { at: now.getTime(), n });
  return n;
}

/** The count for a chat's Access. 0 for the owner, who is not a chat. */
export async function waitingFor(access: Access, now: Date = new Date()): Promise<number> {
  return isAgent(access) ? waitingCount(access.spaces, access.actor, now) : 0;
}

// ── Presence ─────────────────────────────────────────────────────────────────

/**
 * Records that a chat is connected to its Spaces: its name and the time. `listening` also says that
 * it is waiting for a request (`th listen`), which counts for 75 seconds after each ask. A plain call
 * writes at most once in 30 seconds per Space on one instance, and a listening one at most once in
 * 40 seconds, so an idle listener rewrites its row on every other ask. The owner's calls record nothing.
 */
export async function touchPresence(access: Access, now: Date = new Date(), opts: { listening?: boolean } = {}): Promise<void> {
  if (!isAgent(access)) return;
  const at = now.getTime();
  const listening = opts.listening === true;
  const hold = listening ? PRESENCE_LISTEN_WRITE_SECONDS * SECOND : PRESENCE_WRITE_MS;
  const due = access.spaces.filter((id) => {
    const last = presenceWritten.get(id);
    // The first listening ask after plain calls is written at once: it changes what the canvas says.
    return !last || last.actor !== access.actor || (listening && !last.listening) || at < last.at || at - last.at >= hold;
  });
  if (!due.length) return;
  const until = listening ? new Date(at + PRESENCE_LISTEN_SECONDS * SECOND) : null;
  await (await getDb())
    .insert(agentPresence)
    .values(due.map((spaceId) => ({ spaceId, actor: access.actor, seenAt: now, listeningUntil: until })))
    .onConflictDoUpdate({
      target: agentPresence.spaceId,
      set: {
        // While a chat listens, its name stays: a plain call by another chat does not replace the listener.
        actor: sql`case when ${agentPresence.listeningUntil} > ${stamp(now)} and excluded.listening_until is null then ${agentPresence.actor} else excluded.actor end`,
        seenAt: sql`excluded.seen_at`,
        // A plain call by another chat does not end a listener's wait.
        listeningUntil: sql`coalesce(excluded.listening_until, ${agentPresence.listeningUntil})`,
      },
    });
  if (presenceWritten.size >= MEMORY_MAX) presenceWritten.clear();
  for (const id of due) presenceWritten.set(id, { at, actor: access.actor, listening });
}

/** The same, never failing the call it rides on: presence is a hint. */
export async function touchPresenceQuietly(access: Access, now: Date = new Date(), opts: { listening?: boolean } = {}): Promise<void> {
  try {
    await touchPresence(access, now, opts);
  } catch {
    console.error("presence: could not be recorded");
  }
}

const NO_PRESENCE: AgentPresence = { state: "none", connected: false, actor: null, seenAt: null };

function presenceOf(row: { actor: string | null; seenMs: number | null; listeningMs: number | null } | undefined, now: Date): AgentPresence {
  if (!row || row.actor === null || row.seenMs === null) return NO_PRESENCE;
  const at = now.getTime();
  const state = row.listeningMs !== null && row.listeningMs > at ? "listening" : at - row.seenMs < PRESENCE_RECENT_SECONDS * SECOND ? "recent" : "none";
  return { state, connected: state !== "none", actor: row.actor, seenAt: new Date(row.seenMs) };
}

const ms = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** Whether a chat is connected to the Space. Owner pages only: a guest never reads this. */
export async function readPresence(q: DbOrTx, spaceId: string, now: Date = new Date()): Promise<AgentPresence> {
  const [row] = rowsOf<{ actor: string | null; seen_ms: unknown; listening_ms: unknown }>(
    await q.execute(sql`
      select p.actor, (extract(epoch from p.seen_at) * 1000)::float8 as seen_ms, (extract(epoch from p.listening_until) * 1000)::float8 as listening_ms
      from agent_presence p where p.space_id = ${spaceId}`),
  );
  return presenceOf(row && { actor: row.actor, seenMs: ms(row.seen_ms), listeningMs: ms(row.listening_ms) }, now);
}

// ── The marker an open page polls ────────────────────────────────────────────

type Tally = { n: unknown; latest: unknown; lapsed: unknown; pending: unknown; open: unknown };

const tally = (where: SQL, now: Date) => sql`
  select
    count(*)::int as n,
    coalesce(max(extract(epoch from r.updated_at) * 1000), 0)::float8 as latest,
    (count(*) filter (where r.status in ('claimed', 'working') and r.lease_expires_at <= ${stamp(now)}))::int as lapsed,
    (count(*) filter (where r.status = 'pending_approval'))::int as pending,
    (count(*) filter (where r.status in ('pending_approval', 'sent', 'claimed', 'working')))::int as open
  from canvas_requests r where ${where}`;

/** Moves when a request is added, removed or changed, and when a chat's lease on one runs out. */
const versionOf = (t: Tally | undefined) => `${Number(t?.n ?? 0)}.${Math.round(Number(t?.latest ?? 0))}.${Number(t?.lapsed ?? 0)}`;

/**
 * What the owner's page polls for one canvas, in one query: the version marker, how many requests
 * wait for approval, how many are open, and whether a chat is connected.
 */
export async function requestPulse(q: DbOrTx, canvas: { id: number; spaceId: string }, now: Date = new Date()): Promise<RequestPulse> {
  const [row] = rowsOf<Tally & { actor: string | null; seen_ms: unknown; listening_ms: unknown }>(
    await q.execute(sql`
      select t.*, p.actor, (extract(epoch from p.seen_at) * 1000)::float8 as seen_ms, (extract(epoch from p.listening_until) * 1000)::float8 as listening_ms
      from (${tally(sql`r.canvas_id = ${canvas.id}`, now)}) t
      left join agent_presence p on p.space_id = ${canvas.spaceId}`),
  );
  return {
    version: versionOf(row),
    pendingApproval: Number(row?.pending ?? 0),
    open: Number(row?.open ?? 0),
    presence: presenceOf(row && { actor: row.actor, seenMs: ms(row.seen_ms), listeningMs: ms(row.listening_ms) }, now),
  };
}

/** The marker for the requests sent through one share link. It names no request and holds no count. */
export async function shareRequestsVersion(q: DbOrTx, shareId: string, now: Date = new Date()): Promise<string> {
  const [row] = rowsOf<Tally>(await q.execute(tally(sql`r.share_id = ${shareId}`, now)));
  // Hashed, so the marker does not tell a guest how many requests others sent through the link.
  return createHash("sha256").update(`${shareId}:${versionOf(row)}`).digest("base64url").slice(0, 16);
}
