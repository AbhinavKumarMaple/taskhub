/**
 * The rules of the request UI that need no React (docs/canvas/SPEC.md 15.12): which requests a filter
 * shows, where a pin sits, what a composer asks about, how dictated words join the typed text and
 * what the page announces when a request moves on. No server imports.
 */
import type { Box } from "@/lib/canvas/geometry";
import { isFinalRequest, isOpenRequest, MAX_REQUEST_BODY, MAX_REQUEST_ELEMENTS, type RequestStatus } from "@/lib/canvas/requests";
import type { ElementKind, ShareMode } from "@/lib/canvas/types";
import type { WireRequest } from "./request-transport";

/** A row of the canvas as the request UI needs it: `box` in canvas coordinates. */
export type RequestRow = { id: string; kind: ElementKind; frame: string | null; label: string; box: Box };

export type Reader = "owner" | "guest";

// ── Who may ask ──────────────────────────────────────────────────────────────

/** Whether this page can send requests: the owner on a canvas that is not archived, a guest on an ask or edit link that is not frozen. */
export function canAsk(page: { owner: boolean; archived: boolean; share: { mode: ShareMode; frozen?: boolean } | null }): boolean {
  if (page.owner) return !page.archived;
  return page.share !== null && page.share.frozen !== true && (page.share.mode === "ask" || page.share.mode === "edit");
}

/** The chip beside a share page's title. */
export function shareModeText(mode: ShareMode): string {
  return mode === "edit" ? "Can edit" : mode === "ask" ? "Can ask" : "View only";
}

// ── Lists and filters ────────────────────────────────────────────────────────

export type RequestFilter = "open" | "done" | "mine";

/** The owner filters by open, closed and their own. A guest sees only their own, so "mine" is left out. */
export function requestFilters(reader: Reader): { key: RequestFilter; label: string }[] {
  const base: { key: RequestFilter; label: string }[] = [
    { key: "open", label: "Open" },
    { key: "done", label: "Closed" },
  ];
  return reader === "owner" ? [...base, { key: "mine", label: "Mine" }] : base;
}

export function filterRequests(requests: readonly WireRequest[], filter: RequestFilter): WireRequest[] {
  if (filter === "open") return requests.filter((r) => isOpenRequest(r.status));
  if (filter === "done") return requests.filter((r) => isFinalRequest(r.status));
  return requests.filter((r) => r.author.kind === "owner");
}

const time = (iso: string | null) => (iso ? new Date(iso).getTime() : 0);

/** Newest first, by when the request last moved. */
export function sortRequests(requests: readonly WireRequest[]): WireRequest[] {
  return [...requests].sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || (a.id < b.id ? 1 : -1));
}

/** A guest's requests that wait for the owner, oldest first: the approval queue. */
export function approvalQueue(requests: readonly WireRequest[]): WireRequest[] {
  return requests.filter((r) => r.status === "pending_approval").sort((a, b) => time(a.createdAt) - time(b.createdAt));
}

/** The first line of a request's text, cut to `max` characters, for a list and a pin's name. */
export function requestTitle(body: string, max = 80): string {
  const line = body.trim().split(/\r?\n/)[0]?.trim() ?? "";
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : line || "Request";
}

/** What a request is about: "Whole canvas", the one element's title, or "3 elements". */
export function targetText(r: Pick<WireRequest, "scope" | "selection">): string {
  if (r.scope === "canvas" || r.selection.length === 0) return "Whole canvas";
  if (r.selection.length === 1) return r.selection[0].title || r.selection[0].id;
  return `${r.selection.length} elements`;
}

/** Who wrote it, as the reader sees it. A guest's name is what they typed, so it is marked as such. */
export function authorText(r: Pick<WireRequest, "author">, reader: Reader): string {
  if (r.author.kind === "owner") return reader === "owner" ? "You" : "The owner";
  if (reader === "guest") return "You";
  return `${r.author.name || "Guest"} (guest, unverified name)`;
}

// ── Pins ─────────────────────────────────────────────────────────────────────

export type PinTone = "waiting" | "todo" | "progress" | "done" | "danger";

export function pinTone(status: RequestStatus): PinTone {
  switch (status) {
    case "pending_approval":
      return "waiting";
    case "sent":
      return "todo";
    case "claimed":
    case "working":
      return "progress";
    case "done":
      return "done";
    default:
      return "danger";
  }
}

/** A closed request keeps its pin this long when its thread was never opened. */
export const CLOSED_PIN_DAYS = 7;

/**
 * Whether a request shows a pin. An open one always does. A closed one does until its thread was
 * opened on this device, and for a week at most, so an old canvas is not covered in ticks.
 */
export function showsPin(r: Pick<WireRequest, "id" | "status" | "closedAt">, read: ReadonlySet<string>, now: number): boolean {
  if (isOpenRequest(r.status)) return true;
  if (read.has(r.id)) return false;
  return r.closedAt !== null && now - new Date(r.closedAt).getTime() < CLOSED_PIN_DAYS * 86_400_000;
}

export type Pin = {
  request: WireRequest;
  /** The top right corner of the first selected element that is still there, in canvas coordinates. */
  at: { x: number; y: number };
  /** How many pins sit at the same corner before this one: each is drawn one pin's width further left. */
  stack: number;
  /** The boxes of the selection, for the outline shown with the pin's hover and focus. */
  boxes: Box[];
  /** The ids of the selection, for bringing it into view. Empty for a request about the whole canvas. */
  ids: string[];
};

const unionOf = (boxes: readonly Box[]): Box | null => {
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  return { x: left, y: top, w: Math.max(...boxes.map((b) => b.x + b.w)) - left, h: Math.max(...boxes.map((b) => b.y + b.h)) - top };
};

/**
 * One pin per request that shows one. An element that is still on the canvas is pinned where it is
 * now, and one that is gone where it was when the request was sent. A request about the whole canvas
 * is pinned to the top right corner of the content.
 */
export function pinsOf(requests: readonly WireRequest[], rows: readonly RequestRow[], read: ReadonlySet<string>, now: number): Pin[] {
  const live = new Map(rows.map((row) => [row.id, row.box]));
  const content = unionOf(rows.filter((row) => row.kind !== "connector").map((row) => row.box));
  const taken = new Map<string, number>();
  const pins: Pin[] = [];
  // Oldest first, so a pin keeps its place when a newer request joins it.
  const ordered = [...requests].filter((r) => showsPin(r, read, now)).sort((a, b) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : 1));
  for (const request of ordered) {
    const boxes = request.selection.map((item) => live.get(item.id) ?? item.box);
    const first = boxes[0] ?? content;
    if (!first) continue;
    const at = { x: first.x + first.w, y: first.y };
    const key = `${Math.round(at.x)},${Math.round(at.y)}`;
    const stack = taken.get(key) ?? 0;
    taken.set(key, stack + 1);
    pins.push({ request, at, stack, boxes: boxes.length ? boxes : [first], ids: request.selection.map((item) => item.id) });
  }
  return pins;
}

// ── What the composer asks about ─────────────────────────────────────────────

export type AskItem = { id: string; label: string; kind: ElementKind };

/** The chips of a composer: the selected rows that are on the canvas, in the order they were selected, 50 at most. */
export function askItems(ids: readonly string[], rows: readonly RequestRow[]): AskItem[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const seen = new Set<string>();
  const out: AskItem[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    if (!row || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label: row.label || id, kind: row.kind });
    if (out.length === MAX_REQUEST_ELEMENTS) break;
  }
  return out;
}

/**
 * With nothing selected the request is about the frame in view: the frame under the centre of the
 * view, when one is there. Else it is about the whole canvas, which is the empty list.
 */
export function defaultAskTarget(rows: readonly RequestRow[], view: Box | null): string[] {
  if (!view) return [];
  const cx = view.x + view.w / 2;
  const cy = view.y + view.h / 2;
  const under = rows.filter((row) => row.kind === "frame" && cx >= row.box.x && cx <= row.box.x + row.box.w && cy >= row.box.y && cy <= row.box.y + row.box.h);
  if (!under.length) return [];
  // Frames do not nest, but two may overlap: the smaller one is the one being looked at.
  return [under.reduce((best, row) => (row.box.w * row.box.h < best.box.w * best.box.h ? row : best)).id];
}

/** The box a composer is anchored to: around the chips' elements, or null for the whole canvas. */
export function askBox(ids: readonly string[], rows: readonly RequestRow[]): Box | null {
  const wanted = new Set(ids);
  return unionOf(rows.filter((row) => wanted.has(row.id)).map((row) => row.box));
}

/** Why a draft cannot be sent, or null when it can. */
export function draftProblem(body: string): string | null {
  const text = body.trim();
  if (!text) return "Write what you want changed.";
  if ([...text].length > MAX_REQUEST_BODY) return `Keep it under ${MAX_REQUEST_BODY.toLocaleString("en-US")} characters.`;
  return null;
}

// ── Selecting in Read mode ───────────────────────────────────────────────────

const touches = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const inside = (a: Box, b: Box) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;

/**
 * What a dragged rectangle selects: every element it touches. A frame only when the rectangle holds
 * all of it, so a drag across a frame's children does not take the frame along. Connectors are left out.
 */
export function marqueeHits(rows: readonly RequestRow[], rect: Box): string[] {
  return rows.filter((row) => row.kind !== "connector" && (row.kind === "frame" ? inside(row.box, rect) : touches(row.box, rect))).map((row) => row.id);
}

/** The selection after a click: alone, or with Shift added to it or taken out of it. */
export function clickSelection(selected: readonly string[], id: string | null, shift: boolean): string[] {
  if (id === null) return shift ? [...selected] : [];
  if (!shift) return [id];
  return selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id];
}

/** The selection after a drag: the hits alone, or with Shift added to what was selected. */
export function marqueeSelection(selected: readonly string[], hits: readonly string[], shift: boolean): string[] {
  return shift ? [...selected, ...hits.filter((id) => !selected.includes(id))] : [...hits];
}

// ── Keys ─────────────────────────────────────────────────────────────────────

type KeyLike = { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };

/** Alt+A asks the chat about the selection and Alt+R opens the list of requests. Read from `code`: on a Mac, Option changes `key`. */
export function requestShortcut(e: KeyLike): "ask" | "list" | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  return e.code === "KeyA" ? "ask" : e.code === "KeyR" ? "list" : null;
}

// ── Dictation ────────────────────────────────────────────────────────────────

/**
 * The text of the box while the browser listens: what was there when listening started, then the
 * words the browser has settled on, then the ones it is still guessing. A space joins the parts
 * where neither side brings one.
 */
export function withDictation(base: string, settled: string, guess = ""): string {
  const spoken = `${settled} ${guess}`.replace(/\s+/g, " ").trim();
  if (!spoken) return base;
  const gap = base === "" || /\s$/.test(base) ? "" : " ";
  return [...`${base}${gap}${spoken}`].slice(0, MAX_REQUEST_BODY).join("");
}

/**
 * One dictation, from the press of the microphone to its end. `base` is the text of the box that
 * speech is added to, `settled` the words the browser has settled on since, `from` the first result
 * that still counts, and `seen` the last result the browser has reported.
 */
export type Dictation = { base: string; settled: string; from: number; seen: number };

export const startDictation = (base: string): Dictation => ({ base, settled: "", from: 0, seen: -1 });

/** One `result` event of the browser: its results from `resultIndex` on. Returns the next state and the text for the box. */
export function dictationResult(s: Dictation, resultIndex: number, results: { length: number; [index: number]: { isFinal: boolean; 0: { transcript: string } } }): { state: Dictation; text: string } {
  let { settled, from } = s;
  let guess = "";
  for (let i = Math.max(resultIndex, from); i < results.length; i++) {
    const result = results[i];
    if (result.isFinal) {
      settled = `${settled} ${result[0].transcript}`;
      from = i + 1;
    } else guess += result[0].transcript;
  }
  const state = { base: s.base, settled, from, seen: Math.max(s.seen, results.length - 1) };
  return { state, text: withDictation(state.base, settled, guess) };
}

/**
 * The person typed while the browser listens. The box already holds the phrase the browser was
 * still guessing, as the person left it, so that phrase is dropped when it settles: otherwise its
 * words would be added a second time. What is said next goes after what they typed.
 */
export function dictationTyped(s: Dictation, value: string): Dictation {
  return { base: value, settled: "", from: Math.max(s.from, s.seen + 1), seen: s.seen };
}

// ── Announcements ────────────────────────────────────────────────────────────

/**
 * What the live region says when the list came back changed: one sentence for the first request that
 * moved on, or for a new one that waits for the owner. Null when nothing a person needs to hear changed.
 */
export function requestNews(before: readonly WireRequest[], after: readonly WireRequest[], reader: Reader): string | null {
  const old = new Map(before.map((r) => [r.id, r]));
  for (const r of after) {
    const was = old.get(r.id);
    const name = `Request "${requestTitle(r.body, 40)}"`;
    if (!was) {
      if (reader === "owner" && r.status === "pending_approval") return `${r.author.name || "A guest"} sent a request that waits for your approval`;
      continue;
    }
    if (was.status !== r.status) {
      const who = reader === "guest" || !r.claim ? "the chat" : r.claim.by;
      if (r.status === "sent" && was.status === "pending_approval") return `${name} was approved and sent to the chat`;
      if (r.status === "claimed") return `${name} was picked up by ${who}`;
      if (r.status === "working") return `${name}: ${who} is working on it`;
      if (r.status === "done") return `${name} is done`;
      if (r.status === "declined") return `${name} was declined`;
      if (r.status === "cancelled") return `${name} was cancelled`;
      if (r.status === "sent") return `${name} is waiting for a chat again`;
    }
    if (r.replies.length > was.replies.length && r.replies[r.replies.length - 1].kind === "chat") return `New reply on ${name.toLowerCase()}`;
  }
  return null;
}

// ── What was read on this device ─────────────────────────────────────────────

export const READ_REQUESTS_KEY = "canvas.requests.read";
const READ_MAX = 400;

/** The ids of the closed requests whose thread was opened here, newest last. Anything that is not such a list reads as empty. */
export function decodeRead(raw: string | null | undefined): string[] {
  try {
    const list = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string" && id.length <= 64).slice(-READ_MAX) : [];
  } catch {
    return [];
  }
}

export function encodeRead(read: readonly string[], id: string): string {
  return JSON.stringify([...read.filter((r) => r !== id), id].slice(-READ_MAX));
}
