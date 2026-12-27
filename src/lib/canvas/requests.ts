/**
 * Canvas requests (docs/canvas/SPEC.md section 15): what a person asks the chat from a canvas, with
 * the elements they selected. Types, limits and the pure rules the server and the page share. No
 * imports from src/server, so the browser can use it.
 */
import type { CanvasElement, ElementKind } from "./types";
import type { SpaceRef } from "../types";

// ── Statuses ─────────────────────────────────────────────────────────────────

/**
 * `pending_approval`: a guest wrote it and the owner has not approved it; no chat can see it.
 * `sent`: waiting for a chat. `claimed`: a chat took it. `working`: the chat said it started.
 * `done`, `declined` and `cancelled` are final.
 */
export const REQUEST_STATUSES = ["pending_approval", "sent", "claimed", "working", "done", "declined", "cancelled"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const REQUEST_AUTHOR_KINDS = ["owner", "guest"] as const;
export type RequestAuthorKind = (typeof REQUEST_AUTHOR_KINDS)[number];

export const REPLY_AUTHOR_KINDS = ["owner", "chat"] as const;
export type ReplyAuthorKind = (typeof REPLY_AUTHOR_KINDS)[number];

/** The statuses a chat may set. `released` gives the request back so another chat can take it. */
export const AGENT_REQUEST_STATUSES = ["working", "done", "declined", "released"] as const;
export type AgentRequestStatus = (typeof AGENT_REQUEST_STATUSES)[number];

const FINAL: readonly RequestStatus[] = ["done", "declined", "cancelled"];
const HELD: readonly RequestStatus[] = ["claimed", "working"];

/** Done, declined or cancelled: nothing changes it any more. */
export const isFinalRequest = (status: RequestStatus): boolean => FINAL.includes(status);
/** Not final: it still shows a pin. */
export const isOpenRequest = (status: RequestStatus): boolean => !FINAL.includes(status);
/** A chat holds it. */
export const isHeldRequest = (status: RequestStatus): boolean => HELD.includes(status);

/**
 * The status a reader sees. A request a chat took and then went quiet on goes back to `sent` once
 * its lease has passed: the row keeps `claimed` or `working` and every read applies this rule.
 */
export function effectiveStatus(status: RequestStatus, leaseExpiresAt: Date | string | null, now: Date): RequestStatus {
  if (!isHeldRequest(status) || leaseExpiresAt === null) return status;
  return new Date(leaseExpiresAt).getTime() <= now.getTime() ? "sent" : status;
}

// ── Limits ───────────────────────────────────────────────────────────────────

export const MAX_REQUEST_BODY = 8000;
/** 0 elements means the whole canvas. */
export const MAX_REQUEST_ELEMENTS = 50;
export const MAX_REQUEST_REPLY = 8000;
export const MAX_REQUEST_RESOLUTION = 2000;
export const MAX_REQUEST_REFS = 50;
/** Characters kept of an element's text in the frozen summary of a selection. */
export const REQUEST_EXCERPT_MAX = 160;
export const MAX_REPLIES_PER_REQUEST = 200;
/** Requests that were sent to chats and are not final, per canvas. Ones that wait for approval have their own caps. */
export const MAX_OPEN_REQUESTS_PER_CANVAS = 200;
/** A final request is deleted this long after it closed, at the next create on its canvas. */
export const REQUEST_KEEP_DAYS = 90;
/** How long a chat holds a request it claimed and has not started. Any update by that chat renews it. */
export const REQUEST_CLAIM_LEASE_SECONDS = 15 * 60;
/** The same once the chat said it is working, because work goes quiet for longer. */
export const REQUEST_WORKING_LEASE_SECONDS = 60 * 60;
/** Requests one share link may send in 24 hours, failed ones included. */
export const GUEST_REQUESTS_PER_DAY = 20;
/** The JSON form of a guest's request: the text, the ids and the keys. */
export const GUEST_REQUEST_JSON_BYTES = 65_536;
/** A Space counts as having a chat connected this long after a chat's last call. */
export const PRESENCE_RECENT_SECONDS = 120;
/** `th listen` asks about every 30 seconds, so a listener is counted for this long after each ask. */
export const PRESENCE_LISTEN_SECONDS = 75;
/** A listening chat's presence is written at most this often per Space on one server instance. */
export const PRESENCE_LISTEN_WRITE_SECONDS = 40;
/** Requests of one share link that may wait for the owner's approval at one time. */
export const MAX_PENDING_REQUESTS_PER_LINK = 30;
/** Guest requests of one canvas that may wait for the owner's approval at one time, over all its links. */
export const MAX_PENDING_REQUESTS_PER_CANVAS = 60;
/** The stop hook offers one request to a chat at most once in this long. */
export const HOOK_OFFER_MINUTES = 10;
/** The `X-Taskhub-Requests` count is held this long per server instance. */
export const WAITING_COUNT_HOLD_MS = 5000;

export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
/** The secret a guest's browser makes and keeps, so that it can read its own requests again. */
export const GUEST_KEY_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
export const REQUEST_REF_PATTERN = /^RQ-\d+$/;
/** The id a guest names a request by. A guest never sees the ref. */
export const REQUEST_ID_PATTERN = /^[a-z2-7]{20}$/;

/** On the answer of `POST /requests/hook`: the ref of the request it offers, which the hook then acknowledges. */
export const OFFER_HEADER = "x-taskhub-offer";
/** The header every `/api/v1` answer to a chat carries while requests wait for its Spaces. */
export const REQUESTS_HEADER = "x-taskhub-requests";
/** The guest's secret, on every request route of a share link. */
export const GUEST_KEY_HEADER = "x-guest-key";

// ── Text a person wrote ──────────────────────────────────────────────────────

// Built from strings, so that no control character sits in this file.
const LINE_ENDS = new RegExp("\\r\\n?|[\\u000B\\u000C\\u0085\\u2028\\u2029]", "g");
const UNSAFE_CHARS = new RegExp("[\\u0000-\\u0008\\u000E-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069]", "g");

/**
 * The text of a request, a reply, a summary or a reason as it is stored and printed: every kind of
 * line end becomes `\n`, and the characters that could redraw a terminal line or reorder text are
 * removed (control characters other than tab and line feed, and the bidi overrides and isolates).
 * A chat reads this text in a terminal, where an escape sequence could otherwise erase the server's
 * line above it and draw a forged one.
 */
export function cleanRequestText(text: string): string {
  return text.replace(LINE_ENDS, "\n").replace(UNSAFE_CHARS, "");
}

// ── Shapes ───────────────────────────────────────────────────────────────────

/** One selected element as it was when the request was sent, so the request still reads right after the canvas changes. */
export type RequestItem = {
  id: string;
  kind: ElementKind;
  /** The element's title, label or text, cut to `REQUEST_EXCERPT_MAX` characters. */
  title: string;
  frame: string | null;
  frameTitle: string | null;
  /** The task refs the element and its frame carry. */
  tasks: string[];
  /** Its box on the canvas, in canvas coordinates. */
  box: { x: number; y: number; w: number; h: number };
};

export type RequestReply = {
  id: number;
  kind: ReplyAuthorKind;
  /** `owner`, or the chat's name. A guest reads `chat`. */
  author: string;
  body: string;
  /** Task refs the reply names. A guest gets only those the canvas already shows. */
  tasks: string[];
  /** Ids of elements the reply names. */
  elements: string[];
  createdAt: Date;
};

export type RequestSnapshot = { url: string; contentType: string; size: number; width: number | null; height: number | null };

export type RequestClaim = { by: string; at: Date; leaseExpiresAt: Date };

/**
 * A request as the owner, a chat or the guest who wrote it reads it. What differs by reader:
 * - `ref` and `canvas` are null for a guest, who names a request by `id`.
 * - `link` is set only for the owner, on a guest's request.
 * - `claim.by` and a chat reply's `author` are `chat` for a guest.
 */
export type CanvasRequest = {
  /** Opaque and stable. The only name a guest has for the request. */
  id: string;
  ref: string | null;
  canvas: string | null;
  /** As read now: a held request whose lease passed reads `sent`. */
  status: RequestStatus;
  author: { kind: RequestAuthorKind; name: string };
  /** The share link a guest's request came through. Owner only. `null` when the link's row is gone. */
  link: { id: string; label: string; status: "active" | "expired" | "revoked" } | null;
  /** A guest's request that went to the chat without the owner's approval. */
  direct: boolean;
  body: string;
  /** The owner changed a guest's text before approving it. */
  edited: boolean;
  /** `canvas` when nothing was selected. */
  scope: "elements" | "canvas";
  selection: RequestItem[];
  snapshot: RequestSnapshot | null;
  claim: RequestClaim | null;
  /** The summary of a done request, or the reason of a declined or cancelled one. */
  resolution: string;
  /** What the chat said it changed when it marked the request done. */
  changed: { elements: string[]; tasks: string[] };
  replies: RequestReply[];
  /** The owner replied while a chat holds the request, and that chat has not read the thread since. */
  attention: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** When it first became visible to chats. Null while it waits for approval. */
  sentAt: Date | null;
  closedAt: Date | null;
  /** Who closed it: `owner`, `guest` (the author cancelled), or the chat's name, which a guest reads as `chat`. */
  closedBy: string | null;
  /** True on the answer to a create that found the request already made with that idempotency key. */
  existing?: boolean;
};

/** What a chat gets when it reads or claims one request: the request with the canvas as it is now. */
export type RequestForAgent = CanvasRequest & {
  ref: string;
  canvas: string;
  canvasTitle: string;
  space: SpaceRef;
  /** A fixed line written by the server about who sent it. Set for every guest request. */
  notice: string | null;
  /** How to handle a request, written by the server. */
  handling: string;
  /** The selected elements as they are now. */
  elements: CanvasElement[];
  /** Selected ids that are no longer on the canvas. */
  missing: string[];
  /** The outline of the frames the selection sits in, or of the canvas. */
  outline: string;
};

/** One line of a chat's list: the request without replies and without the live canvas. */
export type RequestListItem = Omit<CanvasRequest, "replies"> & { ref: string; canvas: string; canvasTitle: string; notice: string | null; replyCount: number };

export type PresenceState = "listening" | "recent" | "none";
/** Whether a chat is connected to the Space. `actor` is the chat that was last seen. */
export type AgentPresence = { state: PresenceState; connected: boolean; actor: string | null; seenAt: Date | null };

/** What the owner's page polls: a marker that moves when any request of the canvas changes, and the counts. */
export type RequestPulse = { version: string; pendingApproval: number; open: number; presence: AgentPresence };

export type OwnerRequestList = RequestPulse & { requests: CanvasRequest[] };

/** What a guest's page reads: only the requests this browser sent through this link. */
export type GuestRequestList = {
  version: string;
  /** True when the link sends requests to the owner for approval first. */
  approval: boolean;
  requests: CanvasRequest[];
};

/** `GET /requests/listen` and the wait of `th listen`. */
export type RequestCounts = { waiting: number };

// ── Pure rules the page shares with the server ───────────────────────────────

/** The author may change the text: while it waits for approval, or while no chat has taken it and it never needed approval. */
export function canEditRequest(r: Pick<CanvasRequest, "status" | "author" | "direct"> & { edited?: boolean }, reader: "owner" | "guest"): boolean {
  // Once the owner changed a guest's text, the text is the owner's: the guest cannot put other words under it.
  if (reader === "guest" && r.edited) return false;
  if (r.status === "pending_approval") return true;
  if (r.status !== "sent") return false;
  if (reader === "owner") return r.author.kind === "owner";
  return r.direct;
}

/** The author, or the owner on any request, may cancel one that is not final. */
export const canCancelRequest = (r: Pick<CanvasRequest, "status">): boolean => isOpenRequest(r.status);

/** The line under a request's text. `label` is who holds it: the chat's name for the owner, "the chat" for a guest. */
export function requestStatusLine(r: Partial<Pick<CanvasRequest, "author" | "direct">> & Pick<CanvasRequest, "status"> & { claim: Pick<RequestClaim, "by"> | null }, reader: "owner" | "guest"): string {
  const who = reader === "guest" || !r.claim ? "the chat" : r.claim.by;
  switch (r.status) {
    case "pending_approval":
      return reader === "owner" ? "Waiting for your approval" : "Waiting for the owner's approval";
    case "sent":
      return "Sent, waiting for the chat";
    case "claimed":
      return `Picked up by ${who}`;
    case "working":
      return `${who === "the chat" ? "The chat" : who} is working on it`;
    case "done":
      return "Done";
    case "declined":
      return "Declined";
    case "cancelled":
      return "Cancelled";
  }
}

/**
 * What the composer says about who will receive a request. Only a chat that is listening gets it at
 * once. One that made a call lately is not waiting for anything: it reads the request on its next call.
 */
export function presenceLine(p: Pick<AgentPresence, "state" | "actor">): string {
  if (p.state === "listening") return `Chat connected${p.actor ? `: ${p.actor}` : ""}`;
  if (p.state === "recent") return "A chat was active a moment ago. It sees your request on its next call";
  return "No chat connected, your request will wait";
}

/** A new idempotency key or guest key: 32 url-safe characters from the browser's or Node's random source. */
export function randomKey(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (const b of bytes) out += alphabet[b & 63];
  return out;
}
