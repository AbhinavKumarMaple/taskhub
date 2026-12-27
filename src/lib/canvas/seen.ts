/**
 * Which elements of a canvas this browser has not looked at yet (docs/canvas/SPEC.md 8.18).
 *
 * Everything here is pure: the stored state and its text form, the rules for what is unseen, the
 * maths for "is on screen and readable", the dwell before something counts as seen, and the small
 * index the list pages read. `src/components/canvas/seen-tracker.ts` adds the timers and the storage.
 */
import type { Box } from "./geometry";
import type { ElementKind } from "./types";

// ── Thresholds ───────────────────────────────────────────────────────────────

/** An element has to stay in view this long, with the tab visible, before it counts as seen. */
export const SEEN_DWELL_MS = 1000;
/** The ring then fades for this long (the `cv-seen` animation in globals.css), and the state is saved at the end. */
export const SEEN_FADE_MS = 3000;
/** With reduced motion nothing fades: the ring stays this long after the dwell and then goes. */
export const SEEN_HOLD_MS = 600;
/** The share of an element that has to be on screen. For one larger than the screen: the share of the screen it fills. */
export const SEEN_MIN_SHARE = 0.6;
/** A frame this much on screen, at a zoom text can be read at, shows all of its children at once. */
export const SEEN_WHOLE_SHARE = 0.95;
/** Below this zoom nothing counts as seen: frames, images and comparisons are recognisable from here. */
export const SEEN_MIN_ZOOM = 0.25;
/** Notes, shapes, connectors and charts are text: below this zoom they cannot be read. */
export const SEEN_MIN_TEXT_ZOOM = 0.5;
/**
 * An element has to be this tall on screen, in px. At 100 percent and above it is as large as it
 * gets. A one-line note is 44 px tall, so it is 22 px at the 50 percent step and counts there.
 */
export const SEEN_MIN_PX = 20;
/** After the page went to an element by request, the view is taken as settled this much later: the editor's move is animated. */
export const SEEN_SHOWN_SETTLE_MS = 300;

/** At most this many "seen at" entries are kept for one canvas. */
export const SEEN_MAX_ENTRIES = 1000;
/** At most this many write numbers of this browser are kept for one canvas. */
export const SEEN_MAX_OWN = 32;
/** The stored text of one canvas never grows past this many characters. */
export const SEEN_MAX_CHARS = 60_000;
/** The index holds at most this many canvases. */
export const SEEN_MAX_INDEX = 500;

/** `localStorage` key of one canvas's state: the canvas id on the owner page, the share id on a share page. */
export const seenKey = (viewKey: string) => `canvas.unseen.${viewKey}`;
/** The key the page used before, holding one number: the seq of the last visit. Read once, as the baseline. */
export const legacySeenKey = (viewKey: string) => `canvas.seen.${viewKey}`;
/** `localStorage` key of the index the list pages read. */
export const SEEN_INDEX_KEY = "canvas.unseen.index";

// ── The state ────────────────────────────────────────────────────────────────

export type SeenState = {
  /** Every element at or below this seq counts as seen. */
  readonly base: number;
  /** Element id to the seq it was seen at. Only entries above `base`. */
  readonly seen: Readonly<Record<string, number>>;
  /** Seqs of writes this browser made outside the editor (a restore, Tidy frames): what carries one is its own change. */
  readonly own: readonly number[];
};

/** What is needed of an element to say whether it is unseen. */
export type SeenEl = { readonly id: string; readonly seq: number };

/**
 * The state of a canvas this browser opens for the first time. Its baseline is the canvas's seq at
 * that moment: nothing that is already there lights up, and everything that changes later does.
 */
export const firstSeen = (seq: number): SeenState => ({ base: Math.max(0, seq), seen: {}, own: [] });

const isSeq = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/** The stored text back as a state. Null for anything that is not one. */
export function decodeSeen(raw: string | null | undefined): SeenState | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const { v, b, s, o } = data as Record<string, unknown>;
  if (v !== 1 || !isSeq(b)) return null;
  const seen: Record<string, number> = {};
  if (typeof s === "object" && s !== null && !Array.isArray(s)) {
    for (const [id, seq] of Object.entries(s)) if (isSeq(seq) && seq > b) seen[id] = seq;
  }
  const own = Array.isArray(o) ? o.filter((n): n is number => isSeq(n) && n > b) : [];
  return { base: b, seen, own: own.slice(-SEEN_MAX_OWN) };
}

/** The number the page kept before per-element state: it becomes the baseline. */
export function decodeLegacySeen(raw: string | null | undefined): SeenState | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return isSeq(n) ? firstSeen(n) : null;
}

export function encodeSeen(state: SeenState): string {
  return JSON.stringify({ v: 1, b: state.base, s: state.seen, ...(state.own.length ? { o: state.own } : {}) });
}

export const isUnseen = (state: SeenState, el: SeenEl): boolean =>
  el.seq > state.base && el.seq > (state.seen[el.id] ?? 0) && !state.own.includes(el.seq);

/** The ids of the live elements this browser has not seen at their current seq. */
export function unseenOf(state: SeenState, rows: readonly SeenEl[]): string[] {
  return rows.filter((row) => isUnseen(state, row)).map((row) => row.id);
}

/** These elements were seen (or written here) at these seqs. The same state when nothing changes. */
export function markSeen(state: SeenState, els: readonly SeenEl[]): SeenState {
  let seen: Record<string, number> | null = null;
  for (const el of els) {
    if (el.seq <= state.base || el.seq <= ((seen ?? state.seen)[el.id] ?? 0)) continue;
    seen ??= { ...state.seen };
    seen[el.id] = el.seq;
  }
  return seen ? { ...state, seen } : state;
}

/** This browser made the write `seq` itself. */
export function markOwnSeq(state: SeenState, seq: number): SeenState {
  if (seq <= state.base || state.own.includes(seq)) return state;
  return { ...state, own: [...state.own, seq].slice(-SEEN_MAX_OWN) };
}

/** Everything on the canvas up to `seq` is seen. */
export function markAllSeen(state: SeenState, seq: number): SeenState {
  const base = Math.max(state.base, seq);
  const seen: Record<string, number> = {};
  for (const [id, n] of Object.entries(state.seen)) if (n > base) seen[id] = n;
  return { base, seen, own: state.own.filter((n) => n > base) };
}

/**
 * The smallest state that says the same about the live elements. The baseline rises to just under
 * the oldest unseen element, or to `seq` (the seq the element list is complete for) when nothing is
 * unseen. Entries at or below it, entries of removed elements and entries an element has moved past
 * are dropped. An entry above `seq` whose element is not in the list stays: the list is behind (the
 * kept page of a canvas that was just edited, a tab that has not polled yet), not the element gone.
 * Over the cap, the baseline rises further: the oldest unseen elements then count as seen, which is
 * better than lighting up what was looked at.
 */
export function compactSeen(state: SeenState, rows: readonly SeenEl[], seq: number, maxEntries = SEEN_MAX_ENTRIES): SeenState {
  let oldest = Infinity;
  for (const row of rows) if (isUnseen(state, row) && row.seq < oldest) oldest = row.seq;
  let base = Math.max(state.base, oldest === Infinity ? seq : oldest - 1);
  const live = new Map(rows.map((row) => [row.id, row.seq]));
  let entries = Object.entries(state.seen).filter(([id, n]) => {
    if (n <= base) return false;
    const now = live.get(id);
    return now === undefined ? n > seq : n >= now;
  });
  if (entries.length > maxEntries) {
    entries.sort((a, b) => a[1] - b[1]);
    base = entries[entries.length - maxEntries - 1][1];
    entries = entries.filter(([, n]) => n > base);
  }
  const own = state.own.filter((n) => n > base);
  const same = base === state.base && own.length === state.own.length && entries.length === Object.keys(state.seen).length;
  return same ? state : { base, seen: Object.fromEntries(entries), own };
}

/** Compacts until the stored text fits. */
export function fitSeen(state: SeenState, rows: readonly SeenEl[], seq: number, maxChars = SEEN_MAX_CHARS): SeenState {
  let out = compactSeen(state, rows, seq);
  let cap = Math.min(SEEN_MAX_ENTRIES, Object.keys(out.seen).length);
  while (encodeSeen(out).length > maxChars && cap > 0) {
    cap = Math.floor(cap / 2);
    out = compactSeen(out, rows, seq, cap);
  }
  return out;
}

/** What two tabs know, together: nothing either of them saw is unseen. */
export function mergeSeen(a: SeenState, b: SeenState): SeenState {
  const base = Math.max(a.base, b.base);
  const seen: Record<string, number> = {};
  for (const source of [a.seen, b.seen]) for (const [id, n] of Object.entries(source)) if (n > base && n > (seen[id] ?? 0)) seen[id] = n;
  const own = [...new Set([...a.own, ...b.own])].filter((n) => n > base).sort((x, y) => x - y).slice(-SEEN_MAX_OWN);
  return { base, seen, own };
}

export const sameSeen = (a: SeenState, b: SeenState): boolean => a === b || encodeSeen(a) === encodeSeen(b);

/**
 * The elements this browser wrote itself, among those whose seq rose since `previous`. Only what
 * `own` names is its own: a change nobody vouches for is someone else's, and stays unseen.
 */
export function ownAmong(rows: readonly SeenEl[], previous: ReadonlyMap<string, number>, own: ReadonlySet<string>): SeenEl[] {
  return rows.filter((row) => {
    const before = previous.get(row.id);
    return (before === undefined || row.seq > before) && own.has(row.id);
  });
}

/** The ids of the rows whose seq is one of this browser's own writes. */
export function ownIds(rows: readonly SeenEl[], seqs: ReadonlySet<number>): Set<string> {
  const out = new Set<string>();
  for (const row of rows) if (seqs.has(row.seq)) out.add(row.id);
  return out;
}

// ── Is it on screen, and can it be read ──────────────────────────────────────

/** The part of the canvas on screen, in the coordinates of the rows' boxes, and the zoom. */
export type SeenView = { readonly box: Box; readonly zoom: number };

export type SeenRow = SeenEl & { readonly kind: ElementKind; readonly frame: string | null; readonly box: Box };

const TEXT_KINDS: ReadonlySet<ElementKind> = new Set<ElementKind>(["note", "shape", "connector", "chart"]);

/** The share of `box` inside `view`. For a box larger than the view: the share of the view it fills. 0 to 1. */
export function shareInView(box: Box, view: Box): number {
  const w = Math.max(box.w, 1);
  const h = Math.max(box.h, 1);
  const iw = Math.min(box.x + w, view.x + view.w) - Math.max(box.x, view.x);
  const ih = Math.min(box.y + h, view.y + view.h) - Math.max(box.y, view.y);
  if (iw <= 0 || ih <= 0 || view.w <= 0 || view.h <= 0) return 0;
  return Math.min(1, (iw * ih) / Math.min(w * h, view.w * view.h));
}

/** True when an element of this kind and size can be made out at this zoom. */
export function readableAt(kind: ElementKind, box: Box, zoom: number): boolean {
  if (zoom < (TEXT_KINDS.has(kind) ? SEEN_MIN_TEXT_ZOOM : SEEN_MIN_ZOOM)) return false;
  return zoom >= 1 || box.h * zoom >= SEEN_MIN_PX;
}

/**
 * The ids among `ids` that are in view now. An element is in view when enough of it is on screen
 * and it is readable. When a whole frame is on screen at a zoom text can be read at, its children
 * are in view with it. `shown` is the element the page was asked to go to: the page fitted it, so
 * its zoom is not judged.
 */
export function idsInView(rows: ReadonlyMap<string, SeenRow>, ids: Iterable<string>, view: SeenView, shown: string | null = null): Set<string> {
  const out = new Set<string>();
  const whole = new Map<string, boolean>();
  const frameWhole = (key: string): boolean => {
    let is = whole.get(key);
    if (is === undefined) {
      const frame = rows.get(key);
      is = frame !== undefined && view.zoom >= SEEN_MIN_TEXT_ZOOM && frame.box.w > 0 && frame.box.h > 0 && shareOf(frame.box, view.box) >= SEEN_WHOLE_SHARE;
      whole.set(key, is);
    }
    return is;
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) continue;
    if (row.kind !== "frame" && row.frame !== null && frameWhole(row.frame)) out.add(id);
    else if (shareInView(row.box, view.box) >= SEEN_MIN_SHARE && (id === shown || readableAt(row.kind, row.box, view.zoom))) out.add(id);
  }
  return out;
}

/** The element the page went to by request, the zoom its fit ended at, and whether it has been on screen since. */
export type SeenShown = { readonly id: string; readonly zoom: number | null; readonly was: boolean };

/**
 * Whether the element the page went to keeps its waiver of the zoom rule. It holds for the view the
 * fit gave: it ends when the element leaves the screen, when the person zooms out from there, and
 * when the fit never brought it on screen. `settled` is true once the move to it has ended.
 */
export function keepShown(shown: SeenShown, row: SeenRow | undefined, view: SeenView, settled: boolean): SeenShown | null {
  if (!row) return null;
  if (shareInView(row.box, view.box) < SEEN_MIN_SHARE) return shown.was || settled ? null : shown;
  if (shown.zoom !== null && view.zoom < shown.zoom * 0.98) return null;
  const zoom = shown.zoom ?? (settled ? view.zoom : null);
  return shown.was && zoom === shown.zoom ? shown : { id: shown.id, zoom, was: true };
}

/** The share of `box` itself that is inside `view`. */
function shareOf(box: Box, view: Box): number {
  const iw = Math.min(box.x + box.w, view.x + view.w) - Math.max(box.x, view.x);
  const ih = Math.min(box.y + box.h, view.y + view.h) - Math.max(box.y, view.y);
  return iw <= 0 || ih <= 0 ? 0 : (iw * ih) / (box.w * box.h);
}

/**
 * One step of the dwell. `since` holds when each element came into view. An element that left the
 * view loses its time, so panning past does not count. `done` are the ones in view for `ms`, and
 * `next` is when the next one will be.
 */
export function dwell(
  since: ReadonlyMap<string, number>,
  inView: ReadonlySet<string>,
  now: number,
  ms = SEEN_DWELL_MS,
): { since: Map<string, number>; done: string[]; next: number | null } {
  const out = new Map<string, number>();
  const done: string[] = [];
  let next: number | null = null;
  for (const id of inView) {
    const at = since.get(id) ?? now;
    if (now - at >= ms) {
      done.push(id);
      continue;
    }
    out.set(id, at);
    if (next === null || at + ms < next) next = at + ms;
  }
  return { since: out, done, next };
}

/** The next unseen element after `from` in reading order, or before it. It wraps around. Null when nothing is unseen. */
export function stepUnseen(order: readonly string[], unseen: ReadonlySet<string>, from: string | null, dir: 1 | -1): string | null {
  const n = order.length;
  if (!n || !unseen.size) return null;
  const at = from === null ? -1 : order.indexOf(from);
  const start = at === -1 ? (dir === 1 ? -1 : n) : at;
  for (let step = 1; step <= n; step++) {
    const id = order[(((start + dir * step) % n) + n) % n];
    if (unseen.has(id)) return id;
  }
  return null;
}

// ── The index for the list pages ─────────────────────────────────────────────

/**
 * Canvas id to the highest seq this browser has read of it, how many elements were unseen then, and
 * when it was last opened here (seconds), which decides what goes first when the index is full.
 */
export type SeenIndex = Readonly<Record<string, readonly [known: number, unseen: number, opened: number]>>;

export function decodeIndex(raw: string | null | undefined): SeenIndex {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return {};
  const out: Record<string, [number, number, number]> = {};
  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value) && isSeq(value[0]) && isSeq(value[1])) out[key] = [value[0], value[1], isSeq(value[2]) ? value[2] : 0];
  }
  return out;
}

export const encodeIndex = (index: SeenIndex): string => JSON.stringify(index);

/** The index with one canvas set. The same index when nothing changes. Over the cap, the canvases opened longest ago go. */
export function withIndexEntry(index: SeenIndex, key: string, known: number, unseen: number, opened = 0, max = SEEN_MAX_INDEX): SeenIndex {
  const now = index[key];
  if (now && now[0] === known && now[1] === unseen && now[2] === opened) return index;
  const next: Record<string, readonly [number, number, number]> = { ...index, [key]: [known, unseen, opened] };
  const over = Object.keys(next).length - max;
  if (over > 0) {
    const oldest = Object.keys(next)
      .filter((k) => k !== key)
      .sort((a, b) => next[a][2] - next[b][2]);
    for (const k of oldest.slice(0, over)) delete next[k];
  }
  return next;
}

/**
 * The stored keys to remove when the store is full, so the open canvas can be written. First the
 * states no index entry names (a canvas that was deleted, a share link, the number kept before
 * per-element state). When there are none, the states of the canvases opened longest ago, half of
 * them. `keep` is the key being written.
 */
export function seenKeysToDrop(keys: readonly string[], index: SeenIndex, keep: string): string[] {
  const prefix = seenKey("");
  const old = keys.filter((k) => k.startsWith(legacySeenKey("")));
  const ours = keys.filter((k) => k.startsWith(prefix) && k !== SEEN_INDEX_KEY && k !== keep);
  const orphans = ours.filter((k) => !(k.slice(prefix.length) in index));
  if (old.length || orphans.length) return [...old, ...orphans];
  const byAge = [...ours].sort((a, b) => index[a.slice(prefix.length)][2] - index[b.slice(prefix.length)][2]);
  return byAge.slice(0, Math.ceil(byAge.length / 2));
}

/** What a list shows beside a canvas. `more` is true when an element changed since this browser last read the canvas. */
export type SeenBadge = { count: number; more: boolean };

/**
 * The mark for one canvas of a list. `elementSeq` is the highest seq of the canvas's live elements:
 * the canvas's own seq also moves for a new title, an archive or a removal, which leave nothing to
 * look at. A canvas this browser never opened has no entry and no mark: its first open sets the baseline.
 */
export function badgeOf(index: SeenIndex, key: string, elementSeq: number): SeenBadge | null {
  const entry = index[key];
  if (!entry) return null;
  const more = elementSeq > entry[0];
  return more || entry[1] > 0 ? { count: entry[1], more } : null;
}

/** The marks of several canvases as one, for a folder or a Space. */
export function sumBadges(badges: readonly (SeenBadge | null)[]): SeenBadge | null {
  const marked = badges.filter((b): b is SeenBadge => b !== null);
  if (!marked.length) return null;
  return { count: marked.reduce((n, b) => n + b.count, 0), more: marked.some((b) => b.more) };
}

/** "3", "3+" when there is more than was counted, "" when only that is known. */
export const badgeText = (badge: SeenBadge): string => (badge.count === 0 ? "" : `${badge.count}${badge.more ? "+" : ""}`);

/** The same for a screen reader. */
export function badgeLabel(badge: SeenBadge): string {
  if (badge.count === 0) return "new changes";
  return `${badge.count} unseen ${badge.count === 1 ? "change" : "changes"}${badge.more ? " and more" : ""}`;
}
