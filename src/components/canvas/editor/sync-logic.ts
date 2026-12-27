/**
 * The editor's sync rules (docs/canvas/SPEC.md section 9): what the tab keeps (`base`, `pending`,
 * `since`), how it queues and sends its own ops, how it merges what the server and other writers
 * report, and what it does when a save fails. Pure functions over plain data: every function takes a
 * `SyncState` and returns the next one with the effects the page has to show. Nothing here reads a
 * clock, the network or the DOM. The caller passes `now` and the answers.
 */
import { MAX_OPS_PER_BATCH } from "@/lib/canvas/limits";
import type { CanvasElement, CanvasOp, ElementKind, ErrorRule, OpsResponse, RemovedElement, SetOp } from "@/lib/canvas/types";
import { applyOps, cascadeOf, coalesceOps, opIds, recreateOps, removeIds, sameValue, trimStrings, type Elements } from "./local-ops";

// ── State ────────────────────────────────────────────────────────────────────

/** A committed text edit: which field, and what the server held when the edit began (see `beginText`). */
export type TextCommit = { id: string; field: string; began: string; seq: number };

/** One thing the person did: a drag, a text commit, a paste. Its ops are saved or dropped together. */
export type LocalAction = {
  /** Unique in this tab. The undo step of the action carries the same number. */
  id: number;
  ops: readonly CanvasOp[];
  /** Set for a text commit, so a refused save can offer the text and a replaced change can be named. */
  text?: TextCommit;
};

export type PendingOp = {
  op: CanvasOp;
  action: number;
  /** When the person did it, as an ISO time: the stamp of an element this op creates, until the server's own arrives. */
  at: string;
  text?: TextCommit;
  /** Someone else changed this text after the edit began. Reported when the op lands (edge case 228). */
  replaced?: { by: string; theirs: string };
  /** Set after a refusal without an op number: this action is sent in a request of its own (9.5). */
  alone?: boolean;
};

/** An element someone else removed while this tab had it selected, pending or in edit (9.4 step 3). */
export type RemovedNotice = {
  /** The removed element, or the frame when a frame went with its children. */
  id: string;
  by: string;
  seq: number;
  /** The last local copies: the element first, then a frame's children, then the connectors that went with them. */
  elements: readonly CanvasElement[];
  /** False when the tab had no stake in it: nothing is shown, and no "Put back" row is kept. */
  notify: boolean;
};

export type SyncState = {
  /** The name this tab's writes are stored under: `owner`, or `guest:<name>` once a write has told it. */
  actor: string;
  /** Every element as the server last reported it. */
  base: Elements;
  /** This tab's ops the server has not confirmed, oldest first. The first `flight` of them are in the running request. */
  pending: readonly PendingOp[];
  flight: number;
  /** The `seq` of the last change feed answer. Only a feed answer moves it. */
  since: number;
  /** Elements in a gesture, with the copy the screen keeps until the gesture ends. */
  held: ReadonlyMap<string, CanvasElement>;
  /** Removals this tab knows of that a late feed answer may not know yet, by id. */
  gone: ReadonlyMap<string, { seq: number; by: string }>;
  /** The `seq` of each write of this tab that the feed has not passed yet. */
  ownSeqs: ReadonlySet<number>;
  notices: readonly RemovedNotice[];
  link: "ok" | "signedOut" | "gone";
  online: boolean;
  /** Saves that failed in a row for a reason that may pass (network, 5xx). */
  failures: number;
  /** No save starts before this time. */
  retryAt: number;
  /** Refusals in a row since the last save that went through. */
  rounds: number;
  /** No poll starts before this time (a 429). */
  pollAfter: number;
  /** When something last changed here, by this tab or by someone else. */
  lastChange: number;
  /** Actions larger than one request, of which a part is stored and a part still waits. */
  partial: ReadonlySet<number>;
  canvas: { title: string; description: string };
};

export type LostText = { id: string; field: string; text: string };

export type SyncEffect =
  /** Someone else removed something. With `notice.notify`: a toast "<label> was removed by <by>" with "Put back". */
  | { type: "removed"; notice: RemovedNotice }
  /** Changes by others in one feed answer: mark them for 3 seconds and announce them once. */
  | { type: "arrived"; by: string; ids: string[]; removed: string[] }
  /**
   * The server refused these actions. Remove their undo steps and show the sentence for `rule`.
   * `partial` are those among them of which an earlier part is stored: their steps stay, so undo can take that part back.
   */
  | { type: "dropped"; actions: number[]; rule: ErrorRule | null; ids: string[]; partial: number[] }
  /** Typed text that will not be saved: show it in "Your text was not saved" with a Copy button. */
  | { type: "lostText"; texts: LostText[] }
  /** A text commit landed on a change by someone else: "Your edit replaced a change by <by>", with "Use theirs". */
  | { type: "replaced"; id: string; field: string; by: string; theirs: string }
  /** The canvas or the link is gone. `unsent` counts the ops that are lost with it. */
  | { type: "gone"; unsent: number }
  /** "Put back" found nothing it could bring back. */
  | { type: "cannotPutBack"; id: string };

export type Outcome = { state: SyncState; effects: SyncEffect[] };

/** What a failed request carries. A `TransportError` fits as it is. */
export type RequestFailure = { status: number; detail?: { rule?: ErrorRule; op?: number; id?: string; retryAfter?: number } };

/** What the feed answers. `TransportChanges` fits as it is. */
export type Feed = {
  seq: number;
  reset: boolean;
  canvas: { title: string; description: string; archived: boolean };
  elements: readonly CanvasElement[];
  removed: readonly RemovedElement[];
};

/** Seconds before the 1st, 2nd, ... retry of a save. The last value repeats. */
export const RETRY_SECONDS = [1, 2, 4, 8, 16, 30];
/** A refused batch is sent again without the refused action at most this often, then dropped whole. */
export const MAX_REFUSALS = 5;
const DEFAULT_RETRY_AFTER = 10;
const NO_ACTIONS: ReadonlySet<number> = new Set();

/** The first state, from the transport's `snapshot()` (9.2). */
export function startSync(snapshot: { seq: number; title?: string; description?: string; elements: readonly CanvasElement[] }, actor: string, now: number): SyncState {
  return {
    actor,
    base: new Map(snapshot.elements.map((e) => [e.id, e])),
    pending: [],
    flight: 0,
    since: snapshot.seq,
    held: new Map(),
    gone: new Map(),
    ownSeqs: new Set(),
    notices: [],
    link: "ok",
    online: true,
    failures: 0,
    retryAt: 0,
    rounds: 0,
    pollAfter: 0,
    lastChange: now,
    partial: NO_ACTIONS,
    canvas: { title: snapshot.title ?? "", description: snapshot.description ?? "" },
  };
}

/** The visitor of an edit link saved another name: later writes are stored, and recognised as this tab's, under it. */
export function setActor(state: SyncState, actor: string): SyncState {
  return state.actor === actor ? state : { ...state, actor };
}

// ── View ─────────────────────────────────────────────────────────────────────

const views = new WeakMap<SyncState, Elements>();

/**
 * What the person sees (9.2): `base` with `pending` applied, and a held element as it was when its
 * gesture began. The result is kept per state object, so asking twice costs nothing.
 */
export function viewOf(state: SyncState): Elements {
  const known = views.get(state);
  if (known) return known;
  let view: Elements = state.base;
  if (state.pending.length) view = applyOps(state.base, state.pending.map((p) => p.op), (i) => ({ actor: state.actor, at: state.pending[i].at }), { shift: true });
  if (state.held.size) {
    const out = new Map(view);
    for (const [id, copy] of state.held) if (out.has(id)) out.set(id, copy);
    view = out;
  }
  views.set(state, view);
  return view;
}

/**
 * Holds elements for a gesture (9.4 step 2): a drag, a resize or a text edit. Their new `base` is
 * still stored, and nothing on screen changes for them until `release`.
 */
export function hold(state: SyncState, ids: Iterable<string>): SyncState {
  const view = viewOf(state);
  const held = new Map(state.held);
  for (const id of ids) {
    const el = view.get(id);
    if (el && !held.has(id)) held.set(id, el);
  }
  return held.size === state.held.size ? state : { ...state, held };
}

/** Ends a gesture. Without ids, every hold ends. Call it before `enqueue` of the gesture's op. */
export function release(state: SyncState, ids?: Iterable<string>): SyncState {
  if (!state.held.size) return state;
  if (!ids) return { ...state, held: new Map() };
  const held = new Map(state.held);
  for (const id of ids) held.delete(id);
  return held.size === state.held.size ? state : { ...state, held };
}

/**
 * Call when a text edit begins, and pass the result with the commit's action. It records the text
 * the person started from and the `seq` the server's row had then, so the commit can tell whether
 * someone else changed that text meanwhile. The text is the one on screen: an edit of this tab that
 * is still on its way to the server is no one else's change.
 */
export function beginText(state: SyncState, id: string, field: string): TextCommit {
  const value = (viewOf(state).get(id) as Record<string, unknown> | undefined)?.[field];
  return { id, field, began: typeof value === "string" ? value : "", seq: state.base.get(id)?.seq ?? 0 };
}

// ── Local actions ────────────────────────────────────────────────────────────

const textOf = (p: PendingOp): LostText | null => {
  if (!p.text || p.op.op !== "set" || p.op.id !== p.text.id) return null;
  const value = p.op[p.text.field];
  return typeof value === "string" && value !== "" ? { id: p.text.id, field: p.text.field, text: value } : null;
};
const lostTexts = (ops: readonly PendingOp[]): LostText[] => ops.map(textOf).filter((t): t is LostText => t !== null);
const actionsOf = (ops: readonly PendingOp[]): number[] => [...new Set(ops.map((p) => p.action))];

/**
 * Adds an action's ops to `pending`, so they show at once (9.3). Ops that could do nothing are left
 * out: a patch or a removal of an element that is not there any more, which is what a gesture that
 * ends after a remote removal produces. Every `set` with `x` and `y` leaves with `frame` (9.3), and
 * every string is trimmed, as the server will store it.
 * `accepted` is false when nothing was queued: the caller then records no undo step.
 */
export function enqueue(state: SyncState, action: LocalAction, now: number): Outcome & { accepted: boolean } {
  const at = new Date(now).toISOString();
  const stamp = { actor: state.actor, at };
  let working = viewOf(release(state));
  const added: PendingOp[] = [];
  for (let op of action.ops) {
    if (op.op === "set") {
      if (typeof op.id !== "string") continue;
      const el = working.get(op.id);
      if (!el && op.kind === undefined) continue;
      const kind = el?.kind ?? op.kind;
      // The server trims every string, so pending holds what will be stored.
      op = trimStrings(op);
      if (typeof op.x === "number" && typeof op.y === "number" && !Object.hasOwn(op, "frame") && kind !== "connector")
        op = { ...op, frame: kind === "frame" ? null : (el?.frame ?? null) };
    } else if (op.op === "remove") {
      const ids = removeIds(op).filter((id) => working.has(id));
      if (!ids.length) continue;
      op = ids.length === 1 ? { op: "remove", id: ids[0] } : { op: "remove", ids };
    }
    const entry: PendingOp = { op, action: action.id, at };
    if (action.text && op.op === "set" && op.id === action.text.id && Object.hasOwn(op, action.text.field)) {
      entry.text = action.text;
      const theirs = replacedBy(state, action.text, op[action.text.field]);
      if (theirs) entry.replaced = theirs;
    }
    added.push(entry);
    working = applyOps(working, [op], stamp);
  }
  if (state.link === "gone") {
    const texts = lostTexts(added);
    return { state, effects: texts.length ? [{ type: "lostText", texts }] : [], accepted: false };
  }
  if (!added.length) return { state, effects: [], accepted: false };
  return { state: { ...state, pending: [...state.pending, ...added], lastChange: now }, effects: [], accepted: true };
}

/** The other writer's value, when the server's copy of a text changed after the edit began and it was not this tab that changed it. */
function replacedBy(state: SyncState, text: TextCommit, mine: unknown): { by: string; theirs: string } | undefined {
  const el = state.base.get(text.id) as (CanvasElement & Record<string, unknown>) | undefined;
  // Never by name: two visitors of one link who both skipped the name are both `guest:guest` (edge case 228).
  if (!el || el.seq <= text.seq || state.ownSeqs.has(el.seq)) return undefined;
  const theirs = typeof el[text.field] === "string" ? (el[text.field] as string) : "";
  return theirs !== text.began && theirs !== mine ? { by: el.updatedBy, theirs } : undefined;
}

/** The op that takes the other writer's text back: the "Use theirs" action. */
export function theirsOp(effect: { id: string; field: string; theirs: string }): SetOp {
  return { op: "set", id: effect.id, [effect.field]: effect.theirs };
}

// ── Sending ──────────────────────────────────────────────────────────────────

/**
 * Milliseconds until a save may start, 0 for at once, or null when there is nothing to send or
 * sending is blocked (a request is running, offline, signed out, gone).
 */
export function sendDelay(state: SyncState, now: number): number | null {
  if (!state.pending.length || state.flight > 0 || state.link !== "ok" || !state.online) return null;
  return Math.max(0, state.retryAt - now);
}

/**
 * The next request (9.3): every waiting op, whole actions only, up to `limit` ops, with neighbours
 * merged. Null when nothing may be sent now. One request runs at a time, and ops that arrive
 * meanwhile go out together in the next one.
 */
export function nextBatch(state: SyncState, now: number, limit = MAX_OPS_PER_BATCH): { state: SyncState; ops: CanvasOp[] } | null {
  if (sendDelay(state, now) !== 0) return null;
  const { pending } = state;
  const run = (from: number) => {
    let to = from + 1;
    while (to < pending.length && pending[to].action === pending[from].action) to++;
    return to;
  };
  let take = run(0);
  if (!pending[0].alone) {
    while (take < pending.length && !pending[take].alone && run(take) <= limit) take = run(take);
  }
  // One action larger than a request goes out in parts, in order.
  take = Math.min(take, limit);
  return { state: { ...state, flight: take }, ops: coalesceOps(pending.slice(0, take).map((p) => p.op)).ops };
}

/** A row from a feed or an ops answer replaces its `base` entry only when it is not older (9.4). */
function mergeRows(base: Map<string, CanvasElement>, gone: Map<string, { seq: number; by: string }>, rows: readonly CanvasElement[]): CanvasElement[] {
  const taken: CanvasElement[] = [];
  for (const el of rows) {
    const cur = base.get(el.id);
    const removal = gone.get(el.id);
    if ((removal && el.seq <= removal.seq) || (cur && el.seq <= cur.seq)) continue;
    base.set(el.id, el);
    gone.delete(el.id);
    taken.push(el);
  }
  return taken;
}

const withoutLiveNotices = (notices: readonly RemovedNotice[], base: Elements) => {
  const kept = notices.filter((n) => !base.has(n.id));
  return kept.length === notices.length ? notices : kept;
};

/**
 * Lays an ops answer over `base`: its elements by the `seq` rule, its removals, and the `seq` as one
 * of this tab's own. `sent` are the ops the answer is for. They matter after a lost answer (9.5): the
 * retry changes nothing, so the server lists no change, only the current rows of the ids the ops
 * named. Those rows are then this tab's write all the same, and an element the ops removed that the
 * answer does not hold is gone.
 */
function merged(state: SyncState, response: OpsResponse, sent: readonly PendingOp[] = []): Pick<SyncState, "base" | "gone" | "ownSeqs" | "notices"> {
  const base = new Map(state.base);
  const gone = new Map(state.gone);
  const rows = response.elements ?? [];
  mergeRows(base, gone, rows);
  for (const id of response.removed) {
    const cur = base.get(id);
    if (cur && response.seq > cur.seq) base.delete(id);
    if (!cur || response.seq > cur.seq) gone.set(id, { seq: response.seq, by: state.actor });
  }
  // A retry that changed nothing answers with the canvas's current seq, which may be someone else's write.
  const wrote = response.created.length + response.updated.length + response.removed.length > 0;
  const ownSeqs = new Set(state.ownSeqs);
  if (wrote) ownSeqs.add(response.seq);

  const named = new Set(sent.flatMap((p) => (p.op.op === "set" ? opIds(p.op) : [])));
  for (const el of rows) if (named.has(el.id) && el.updatedBy === state.actor && el.seq > state.since) ownSeqs.add(el.seq);
  const answered = new Set([...response.removed, ...rows.map((e) => e.id)]);
  for (const p of sent) {
    if (p.op.op !== "remove") continue;
    for (const id of removeIds(p.op)) {
      const cur = base.get(id);
      if (answered.has(id) || !cur || cur.seq > response.seq) continue;
      for (const lost of cascadeOf(base, [id])) if (base.get(lost)!.seq <= response.seq) base.delete(lost);
      gone.set(id, { seq: response.seq, by: state.actor });
    }
  }
  return { base, gone, ownSeqs: ownSeqs.size === state.ownSeqs.size ? state.ownSeqs : ownSeqs, notices: withoutLiveNotices(state.notices, base) };
}

/**
 * Takes in an ops answer that did not come from the queue: the answer of an upload on an edit link,
 * which creates its image element on the server. `pending` and the running request are left alone.
 */
export function absorb(state: SyncState, response: OpsResponse): SyncState {
  return { ...state, ...merged(state, response) };
}

/**
 * A write this tab made outside its queue and knows the `seq` of, a restore from the Versions panel
 * for one: what the feed reports under that `seq` is this tab's own, whoever the rows name.
 */
export function ownWrite(state: SyncState, seq: number): SyncState {
  return state.ownSeqs.has(seq) || seq <= state.since ? state : { ...state, ownSeqs: new Set([...state.ownSeqs, seq]) };
}

/**
 * The running request succeeded. Its elements replace their `base` entries by the `seq` rule, its
 * ops leave `pending`, and `since` stays where it is: other writers may sit between the two numbers.
 */
export function opsSucceeded(state: SyncState, response: OpsResponse): Outcome {
  const sent = state.pending.slice(0, state.flight);
  const next = merged(state, response, sent);
  // The name the server stored this tab's write under: a guest's name is cleaned there.
  const named = new Set(sent.flatMap((p) => (p.op.op === "set" ? opIds(p.op) : [])));
  const mine = (response.elements ?? []).find((e) => e.seq === response.seq && named.has(e.id));

  const effects: SyncEffect[] = [];
  for (const p of sent) {
    if (!p.replaced || !p.text || p.op.op !== "set") continue;
    // Their change may have reached the server after this one. Then theirs stands and there is nothing to say.
    const el = next.base.get(p.text.id) as Record<string, unknown> | undefined;
    if (el && el[p.text.field] === p.op[p.text.field]) effects.push({ type: "replaced", id: p.text.id, field: p.text.field, ...p.replaced });
  }
  const pending = state.pending.slice(state.flight);
  // An action larger than one request goes out in parts (see `nextBatch`): this part is stored, the rest waits.
  const waiting = new Set(pending.map((p) => p.action));
  const partial = [...state.partial, ...sent.map((p) => p.action)].filter((a) => waiting.has(a));
  return {
    state: { ...state, ...next, actor: mine?.updatedBy ?? state.actor, pending, flight: 0, failures: 0, retryAt: 0, rounds: 0, partial: partial.length ? new Set(partial) : NO_ACTIONS },
    effects,
  };
}

function goneOutcome(state: SyncState): Outcome {
  const texts = lostTexts(state.pending);
  const effects: SyncEffect[] = [{ type: "gone", unsent: state.pending.length }];
  if (texts.length) effects.push({ type: "lostText", texts });
  return { state: { ...state, link: "gone", pending: [], flight: 0, held: new Map(), notices: [] }, effects };
}

/** Drops every pending op of these actions (9.5) and says what was lost. */
function dropActions(state: SyncState, actions: ReadonlySet<number>, rule: ErrorRule | null): Outcome {
  const dropped = state.pending.filter((p) => actions.has(p.action));
  const partial = [...actions].filter((a) => state.partial.has(a));
  const effects: SyncEffect[] = [{ type: "dropped", actions: [...actions], rule, ids: [...new Set(dropped.flatMap((p) => opIds(p.op)))], partial }];
  const texts = lostTexts(dropped);
  if (texts.length) effects.push({ type: "lostText", texts });
  const left = partial.length ? new Set([...state.partial].filter((a) => !actions.has(a))) : state.partial;
  return { state: { ...state, pending: state.pending.filter((p) => !actions.has(p.action)), flight: 0, retryAt: 0, partial: left.size ? left : NO_ACTIONS }, effects };
}

/**
 * The running request failed (9.5).
 * - No answer, a 5xx or 503 `busy`: `pending` is kept and the save is tried again after 1, 2, 4, 8, 16 and then every 30 seconds.
 * - 429: wait for `Retry-After`.
 * - 401: `pending` is kept until the next feed answer arrives.
 * - 404 without an op number: the canvas or the link is gone.
 * - A refusal that names an op: every pending op of that op's action is dropped and the rest is sent again at once, at most 5 times, then the whole request is dropped. When the refused op was merged from several actions, those go again one by one first.
 * - A refusal that names none: each action is sent again alone, and an action that was alone is dropped.
 */
export function opsFailed(state: SyncState, failure: RequestFailure, now: number): Outcome {
  if (!state.flight) return { state, effects: [] };
  const { status } = failure;
  const detail = failure.detail ?? {};
  if (status === 0 || status === 408 || status >= 500) {
    const failures = state.failures + 1;
    const wait = RETRY_SECONDS[Math.min(failures, RETRY_SECONDS.length) - 1];
    return { state: { ...state, flight: 0, failures, retryAt: now + wait * 1000 }, effects: [] };
  }
  if (status === 429) return { state: { ...state, flight: 0, retryAt: now + (detail.retryAfter ?? DEFAULT_RETRY_AFTER) * 1000 }, effects: [] };
  if (status === 401) return { state: { ...state, flight: 0, link: "signedOut" }, effects: [] };
  if (status === 404 && detail.op === undefined) return goneOutcome(state);

  const sent = state.pending.slice(0, state.flight);
  const all = new Set(actionsOf(sent));
  const rounds = state.rounds + 1;
  const sources = detail.op === undefined ? undefined : coalesceOps(sent.map((p) => p.op)).sources[detail.op - 1];
  const blamed = sources ? new Set(sources.map((i) => sent[i].action)) : all;
  const alone = (actions: ReadonlySet<number>): Outcome => {
    const pending = state.pending.map((p) => (actions.has(p.action) ? { ...p, alone: true } : p));
    return { state: { ...state, pending, flight: 0, retryAt: 0, failures: 0, rounds }, effects: [] };
  };
  if (rounds <= MAX_REFUSALS) {
    // A refused op that two actions were merged into, or a refusal that names no op: the actions go
    // again one by one, so only the one the server refuses is dropped.
    if (blamed.size > 1) return alone(blamed);
    if (sources) {
      const out = dropActions(state, blamed, detail.rule ?? null);
      // The count is for one request: it starts again once nothing of it is left.
      return { state: { ...out.state, rounds: out.state.pending.length ? rounds : 0, failures: 0 }, effects: out.effects };
    }
  }
  const out = dropActions(state, all, detail.rule ?? null);
  return { state: { ...out.state, rounds: 0, failures: 0 }, effects: out.effects };
}

/** The browser went offline or came back. Coming back sends at once. */
export function setOnline(state: SyncState, online: boolean): SyncState {
  if (state.online === online) return state;
  return online ? { ...state, online, failures: 0, retryAt: 0 } : { ...state, online };
}

// ── The change feed ──────────────────────────────────────────────────────────

const PLACE_FIELDS = new Set(["x", "y", "w", "h", "seq", "updatedAt"]);
/** True when a row differs from the one this tab held only in its place and size. */
function onlyMoved(was: CanvasElement | undefined, now: CanvasElement): boolean {
  if (!was) return false;
  const a = was as unknown as Record<string, unknown>;
  const b = now as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => PLACE_FIELDS.has(k) || sameValue(a[k], b[k]));
}

const refersTo = (op: CanvasOp, ids: ReadonlySet<string>): boolean =>
  op.op === "set" && ((typeof op.id === "string" && ids.has(op.id)) || [op.frame, op.from, op.to].some((v) => typeof v === "string" && ids.has(v)));

/**
 * The seqs in a feed that are this tab's own writes although no answer has named them yet: the feed
 * overtook the answer of the running request, or the answer was lost. A row under this tab's name
 * for an id that request named is its own. The name alone never decides: two tabs, or two visitors
 * of one link, can share it. A reset feed names nothing: nothing this tab holds vouches for its rows.
 */
export function landedIn(state: SyncState, feed: Feed, opts: { ownActor?: boolean } = {}): Set<number> {
  const landed = new Set<number>();
  if (feed.reset) return landed;
  const mayHaveLanded = state.flight > 0 || state.failures > 0;
  const sentIds = new Set(mayHaveLanded ? state.pending.slice(0, state.flight || state.pending.length).flatMap((p) => opIds(p.op)) : []);
  for (const row of [...feed.elements, ...feed.removed]) {
    const by = "by" in row ? row.by : row.updatedBy;
    if (by === state.actor && (opts.ownActor === true || sentIds.has(row.id))) landed.add(row.seq);
  }
  return landed;
}

/**
 * A change feed answer arrived (9.4). `selected` holds the ids the person has selected, which decides
 * with `pending` and the holds whether a removal by someone else is worth a "Put back". `ownActor` is
 * set while this tab waits for a write it made outside the queue, a restore for one: rows under its
 * own actor are then its own.
 */
export function feedArrived(state: SyncState, feed: Feed, now: number, opts: { selected?: ReadonlySet<string>; ownActor?: boolean } = {}): Outcome {
  if (state.link === "gone") return { state, effects: [] };
  if (feed.canvas.archived) return goneOutcome(state);
  const link = "ok" as const;
  const canvas = feed.canvas.title === state.canvas.title && feed.canvas.description === state.canvas.description ? state.canvas : { title: feed.canvas.title, description: feed.canvas.description };

  if (feed.reset) {
    // `since` ahead of the server means its numbers started again, and nothing this tab holds can be trusted.
    const behind = state.since > feed.seq;
    const base = new Map(feed.elements.map((e) => [e.id, e]));
    const gone = new Map<string, { seq: number; by: string }>();
    if (!behind) {
      // What an ops answer brought after the server read this feed stays until the next poll confirms it.
      for (const [id, e] of state.base) if (e.seq > feed.seq && e.seq > (base.get(id)?.seq ?? -1)) base.set(id, e);
      for (const [id, g] of state.gone) {
        if (g.seq <= feed.seq) continue;
        gone.set(id, g);
        base.delete(id);
      }
    }
    const held = new Map([...state.held].filter(([id]) => base.has(id)));
    return {
      state: { ...state, link, canvas, base, gone, held, since: feed.seq, ownSeqs: behind ? new Set() : state.ownSeqs, notices: withoutLiveNotices(state.notices, base), lastChange: now },
      effects: [],
    };
  }

  // This tab's own writes, by their `seq`. A feed can also overtake the answer of a request that is
  // running, or bring a write whose answer was lost: then a row under this tab's name for an id that
  // request named is its own, and so is everything else of that `seq`, which the write changed with it.
  // The name alone never decides: two tabs, or two visitors of one link, can share it.
  const landed = landedIn(state, feed, opts);
  const own = (seq: number) => state.ownSeqs.has(seq) || landed.has(seq);
  const before = viewOf(release(state));
  const base = new Map(state.base);
  const gone = new Map(state.gone);
  let pending = state.pending;
  const effects: SyncEffect[] = [];
  const arrived: CanvasElement[] = [];

  for (const el of mergeRows(base, gone, feed.elements)) {
    if (own(el.seq)) continue;
    arrived.push(el);
    // A text this tab has committed and not saved yet lands later and wins: remember whose change it replaces.
    const was = state.base.get(el.id) as Record<string, unknown> | undefined;
    pending = pending.map((p) => {
      if (!p.text || p.text.id !== el.id || p.op.op !== "set") return p;
      const theirs = (el as Record<string, unknown>)[p.text.field];
      if (typeof theirs !== "string" || theirs === was?.[p.text.field] || theirs === p.op[p.text.field]) return p;
      return { ...p, replaced: { by: el.updatedBy, theirs } };
    });
  }

  // Removals. One that is older than the row this tab holds does not apply (edge case 208).
  const applied: RemovedElement[] = [];
  for (const r of feed.removed) {
    const cur = base.get(r.id);
    if (cur && r.seq <= cur.seq) continue;
    if ((gone.get(r.id)?.seq ?? -1) < r.seq) gone.set(r.id, { seq: r.seq, by: r.by });
    if (cur) applied.push(r);
  }
  const held = new Map(state.held);
  let notices = state.notices;
  const removedByOthers: string[] = [];
  if (applied.length) {
    const removed = new Set(applied.map((r) => r.id));
    // With what only this tab knows of: a note it just added to a removed frame, a connector it just drew to a removed shape.
    const doomed = new Set([...removed, ...cascadeOf(before, removed)]);
    for (const id of removed) base.delete(id);
    const inFlight = new Set(pending.slice(0, state.flight).flatMap((p) => opIds(p.op)));
    const hadPending = new Set<string>(inFlight);
    const waiting = pending.slice(state.flight).flatMap((p): PendingOp[] => {
      if (p.op.op === "remove") {
        const ids = removeIds(p.op).filter((id) => !doomed.has(id));
        if (ids.length === removeIds(p.op).length) return [p];
        for (const id of removeIds(p.op)) if (doomed.has(id)) hadPending.add(id);
        return ids.length ? [{ ...p, op: { op: "remove", ids } }] : [];
      }
      if (!refersTo(p.op, doomed)) return [p];
      for (const id of opIds(p.op)) hadPending.add(id);
      return [];
    });
    pending = [...pending.slice(0, state.flight), ...waiting];

    const isRoot = (el: CanvasElement) => {
      if (el.kind === "connector") return !doomed.has(el.from) && !doomed.has(el.to);
      return el.frame === null || !removed.has(el.frame);
    };
    for (const r of applied) {
      const root = before.get(r.id);
      held.delete(r.id);
      if (own(r.seq)) continue;
      removedByOthers.push(r.id);
      // What the person had already removed here is not theirs to put back.
      if (!root || !isRoot(root)) continue;
      const ids = new Set(cascadeOf(before, [r.id]));
      const elements = [...ids].map((id) => before.get(id)).filter((e): e is CanvasElement => e !== undefined);
      const stake = [...ids].some((id) => hadPending.has(id) || state.held.has(id) || opts.selected?.has(id));
      const notice: RemovedNotice = { id: r.id, by: r.by, seq: r.seq, elements, notify: stake };
      if (stake) notices = [...notices.filter((n) => n.id !== r.id), notice];
      effects.push({ type: "removed", notice });
    }
    for (const id of doomed) held.delete(id);
  }

  if (arrived.length || removedByOthers.length) {
    // A frame that only grew or moved because of what was put into it keeps its last editor's name
    // (5.4). The change is named after what was written, not after such a frame.
    const written = arrived.filter((el) => !(el.kind === "frame" && onlyMoved(state.base.get(el.id), el)));
    const named = written.length ? written : arrived;
    const newest = named.reduce<CanvasElement | null>((a, b) => (a && a.seq >= b.seq ? a : b), null);
    const by = newest?.updatedBy ?? applied.find((r) => removedByOthers.includes(r.id))?.by ?? "";
    effects.push({ type: "arrived", by, ids: named.map((e) => e.id), removed: removedByOthers });
  }

  const since = Math.max(state.since, feed.seq);
  for (const [id, g] of gone) if (g.seq <= since) gone.delete(id);
  const ownSeqs = new Set([...state.ownSeqs].filter((seq) => seq > since));
  const changed = arrived.length > 0 || applied.length > 0;
  return {
    state: {
      ...state,
      link,
      canvas,
      base,
      gone,
      pending,
      held,
      since,
      ownSeqs: ownSeqs.size === state.ownSeqs.size ? state.ownSeqs : ownSeqs,
      notices: withoutLiveNotices(notices, base),
      lastChange: changed ? now : state.lastChange,
    },
    effects,
  };
}

/** A poll failed (9.1): a 404 means the canvas or the link is gone, a 401 that the owner is signed out, a 429 waits. Anything else is tried again by the next tick. */
export function feedFailed(state: SyncState, failure: RequestFailure, now: number): Outcome {
  if (state.link === "gone") return { state, effects: [] };
  if (failure.status === 404) return goneOutcome(state);
  if (failure.status === 401) return { state: state.link === "signedOut" ? state : { ...state, link: "signedOut" }, effects: [] };
  if (failure.status === 429) return { state: { ...state, pollAfter: now + (failure.detail?.retryAfter ?? DEFAULT_RETRY_AFTER) * 1000 }, effects: [] };
  return { state, effects: [] };
}

// ── "Put back" (9.4 step 4) ──────────────────────────────────────────────────

/** Lays typed text, or any other field, over the copy a notice keeps: what the person was typing when the element was removed (edge case 120). */
export function amendNotice(state: SyncState, id: string, fields: Record<string, unknown>): SyncState {
  const notices = state.notices.map((n) => (n.id !== id ? n : { ...n, elements: n.elements.map((e) => (e.id === id ? ({ ...e, ...fields } as CanvasElement) : e)) }));
  return { ...state, notices };
}

export function dismissNotice(state: SyncState, id: string): SyncState {
  const notices = state.notices.filter((n) => n.id !== id);
  return notices.length === state.notices.length ? state : { ...state, notices };
}

/**
 * "Put back": one action that creates the removed element again from its last local copy, and a frame
 * with its children and their connectors, because reviving a frame does not revive what was in it.
 * The notice goes away. On an edit link the ops carry no `task`.
 */
export function putBack(state: SyncState, id: string, action: number, now: number, opts: { guest?: boolean } = {}): Outcome & { accepted: boolean } {
  const notice = state.notices.find((n) => n.id === id);
  if (!notice) return { state, effects: [], accepted: false };
  const cleared = dismissNotice(state, id);
  const ops = recreateOps(notice.elements, viewOf(state), opts);
  if (!ops.length) return { state: cleared, effects: [{ type: "cannotPutBack", id }], accepted: false };
  return enqueue(cleared, { id: action, ops }, now);
}

// ── Status and wording ───────────────────────────────────────────────────────

export type SaveStatus = "saved" | "saving" | "retrying" | "offline" | "signedOut" | "gone";

export function saveStatus(state: SyncState): SaveStatus {
  if (state.link !== "ok") return state.link;
  if (!state.online) return "offline";
  if (!state.pending.length) return "saved";
  return state.failures > 0 ? "retrying" : "saving";
}

export const SAVE_STATUS_TEXT: Record<SaveStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  retrying: "Not saved. Retrying",
  offline: "Offline. Changes will be saved when you are back online. Keep this tab open.",
  signedOut: "Signed out. Sign in to save",
  gone: "",
};

/** The actions with an op the server has not confirmed. */
export function unsavedActions(state: SyncState): Set<number> {
  return new Set(state.pending.map((p) => p.action));
}

/** The typed text in ops that are not saved yet, for the box "Your text was not saved". */
export function unsentTexts(state: SyncState): LostText[] {
  return lostTexts(state.pending);
}

const TEXT_LIMITS: Partial<Record<ElementKind, string>> = {
  note: "This note is too long. The limit is 10,000 characters.",
  shape: "This label is too long. The limit is 500 characters.",
  connector: "This label is too long. The limit is 200 characters.",
};

const RULE_TEXT: Partial<Record<ErrorRule, string>> = {
  locked: "This element is locked by the owner.",
  locked_cascade: "That would also remove something the owner has locked.",
  element_missing: "That element is no longer on this canvas.",
  frame_missing: "That frame is no longer on this canvas.",
  connector_end: "A connector needs an element at both ends.",
  element_limit: "This canvas is full (1,000 elements).",
  frame_limit: "This canvas has all the frames it can hold (100).",
  props_limit: "That element would hold too much data.",
  canvas_bytes_limit: "This canvas holds too much text. Remove some notes or start a new canvas.",
  frame_too_large: "That frame would be too large. Put this in a new frame.",
  layout_limit: "Too many frames were laid out at once.",
  archived: "This canvas is archived.",
  not_allowed: "This link cannot do that.",
  body_too_large: "That change is too large to save at once.",
};

/**
 * The editor's own sentence for a refused save (9.5). The server's message is written for chats and
 * is never shown. `kind` is the kind of the element the refused op named, `guest` is true on an edit link.
 */
export function saveErrorText(rule: ErrorRule | null | undefined, opts: { kind?: ElementKind; guest?: boolean } = {}): string {
  if (rule === "text_too_long") return (opts.kind && TEXT_LIMITS[opts.kind]) || "This text is too long.";
  if (rule === "asset_missing") return opts.guest ? "This image can no longer be added here." : "That image is no longer available.";
  return (rule && RULE_TEXT[rule]) || "That change could not be saved.";
}

// ── Polling schedule (9.1) ───────────────────────────────────────────────────

export const POLL_FAST_MS = 2000;
export const POLL_ACTIVE_MS = 5000;
export const POLL_IDLE_MS = 30_000;
/** How long after a local or remote change the fast interval lasts. */
export const POLL_FAST_FOR = 30_000;
export const POLL_IDLE_AFTER = 5 * 60_000;
export const POLL_STOP_AFTER = 10 * 60_000;

export type PollClock = {
  now: number;
  /** The last pointer, key or scroll event. */
  lastActivity: number;
  /** `SyncState.lastChange`. */
  lastChange: number;
  visible: boolean;
  /** `SyncState.pollAfter`. */
  pollAfter?: number;
};

/** The time between two polls of the change feed, or null while polling is stopped: a hidden tab, or ten idle minutes. */
export function pollInterval(c: PollClock): number | null {
  if (!c.visible) return null;
  const idle = c.now - c.lastActivity;
  if (idle >= POLL_STOP_AFTER) return null;
  if (c.now - c.lastChange < POLL_FAST_FOR) return POLL_FAST_MS;
  return idle >= POLL_IDLE_AFTER ? POLL_IDLE_MS : POLL_ACTIVE_MS;
}

/** Milliseconds until the next poll, 0 for at once, null while stopped. A tick that finds a request still running is skipped by the caller. */
export function pollDelay(c: PollClock, lastPoll: number): number | null {
  const every = pollInterval(c);
  if (every === null) return null;
  return Math.max(0, lastPoll + every - c.now, (c.pollAfter ?? 0) - c.now);
}

/** True while polling is stopped for idleness: the save status then adds "Updates paused". */
export function updatesPaused(c: PollClock): boolean {
  return c.visible && c.now - c.lastActivity >= POLL_STOP_AFTER;
}

/**
 * True when an event must poll at once: the tab became visible, or the person came back after polling
 * had stopped. `before` is the clock as it was just before the event.
 */
export function pollsAtOnce(before: PollClock, event: "visible" | "activity"): boolean {
  return event === "visible" ? !before.visible : pollInterval(before) === null && before.visible;
}
