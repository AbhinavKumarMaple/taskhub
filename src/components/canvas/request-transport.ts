/**
 * How a canvas page talks to the server about requests (docs/canvas/SPEC.md section 15): one
 * interface with two implementations, the owner's routes and a share link's routes. The page takes
 * the one that matches its canvas transport and never builds a URL itself.
 *
 * Times are ISO strings here, as JSON delivers them: `WireRequest` is `CanvasRequest` with every
 * `Date` turned into a string.
 */
import {
  GUEST_KEY_HEADER,
  GUEST_KEY_PATTERN,
  randomKey,
  type AgentPresence,
  type CanvasRequest,
  type RequestPulse,
} from "@/lib/canvas/requests";
import { guestHeaders, request, type TransportSpec } from "./transport";

/** A shape as it arrives over JSON: every `Date` is an ISO string. */
export type Wire<T> = T extends Date ? string : T extends (infer U)[] ? Wire<U>[] : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;

export type WireRequest = Wire<CanvasRequest>;
export type WirePresence = Wire<AgentPresence>;

/**
 * What a page shows. The owner gets every request of the canvas, the counts and whether a chat is
 * connected. A guest gets the requests their browser sent, and `approval`: true when the link sends
 * requests to the owner first.
 */
export type RequestList = {
  version: string;
  requests: WireRequest[];
  /** Owner only. */
  pendingApproval?: number;
  open?: number;
  presence?: WirePresence;
  /** Guest only. */
  approval?: boolean;
};

/** A request about to be sent. `elements` empty asks about the whole canvas. */
export type RequestDraft = {
  body: string;
  elements: string[];
  /** Made once per composer, with `newIdempotencyKey()`: sending the same draft twice makes one request. */
  idempotencyKey: string;
  /** A PNG, JPEG or WebP of the selection, from the canvas's own export code. At most 1 MB on a share link. */
  snapshot?: Blob;
};

export type RequestTransport = {
  reader: "owner" | "guest";
  /** The requests and what goes with them. Ask again when the marker on the canvas's `seq` poll moves. */
  list(): Promise<RequestList>;
  /** 201, or the request that key already made, with `existing: true`. */
  create(draft: RequestDraft): Promise<WireRequest>;
  /** The author changes the text. Allowed while `canEditRequest` says so. */
  edit(r: WireRequest, body: string): Promise<WireRequest>;
  /** The author takes it back, or the owner stops any open request. */
  cancel(r: WireRequest, reason?: string): Promise<WireRequest>;
  /** The snapshot as a blob for an object URL, or null when the request has none. */
  snapshot(r: WireRequest): Promise<Blob | null>;
  /**
   * Owner only: sends a guest's waiting request to the chat, with the text changed first when `body` is
   * given. `r` must be the request as the page shows it: a 409 `stale` means the guest changed it since.
   */
  approve?(r: WireRequest, body?: string): Promise<WireRequest>;
  /** Owner only: turns down a guest's waiting request. */
  decline?(r: WireRequest, reason?: string): Promise<WireRequest>;
  /** Owner only: a reply in the thread. On a request a chat holds, the chat is told to read it. */
  reply?(r: WireRequest, body: string): Promise<WireRequest>;
  /** Owner only: one cheap read with the marker, the counts and whether a chat is connected. */
  pulse?(): Promise<Wire<RequestPulse>>;
  /** Owner only: removes what a link's guests asked and no chat has taken. Returns how many. */
  purgeLink?(shareId: string): Promise<number>;
};

/** A new idempotency key for one composer. */
export const newIdempotencyKey = randomKey;

/** Where the share page keeps the secret that lets this browser read its own requests again. */
export const GUEST_KEY_STORAGE = "taskhub.guestKey";

let memoryKey: string | null = null;

/** The guest key of this browser, made on first use. Kept in memory when storage is not available. */
export function guestKey(): string {
  try {
    const stored = localStorage.getItem(GUEST_KEY_STORAGE);
    if (stored && GUEST_KEY_PATTERN.test(stored)) return stored;
    const made = randomKey();
    localStorage.setItem(GUEST_KEY_STORAGE, made);
    return made;
  } catch {
    return (memoryKey ??= randomKey());
  }
}

const json = (method: string, body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

function formOf(draft: RequestDraft): FormData {
  const form = new FormData();
  form.set("body", draft.body);
  form.set("elements", JSON.stringify(draft.elements));
  form.set("idempotency_key", draft.idempotencyKey);
  if (draft.snapshot) form.set("snapshot", draft.snapshot, "request-snapshot.png");
  return form;
}

async function blobOf(url: string, init: RequestInit): Promise<Blob | null> {
  const res = await fetch(url, { cache: "no-store", ...init });
  return res.ok ? res.blob() : null;
}

/** Over `/api/v1/canvases/{ref}/requests` and `/api/v1/requests/{ref}` with the owner cookie. */
export function ownerRequestTransport(canvasRef: string): RequestTransport {
  const canvas = `/api/v1/canvases/${encodeURIComponent(canvasRef)}`;
  const one = (r: WireRequest) => `/api/v1/requests/${encodeURIComponent(r.ref ?? "")}`;
  return {
    reader: "owner",
    list: () => request<RequestList>(`${canvas}/requests`),
    create: (draft) => request<WireRequest>(`${canvas}/requests`, { method: "POST", body: formOf(draft) }),
    edit: (r, body) => request<WireRequest>(one(r), json("PATCH", { body })),
    cancel: (r, reason) => request<WireRequest>(`${one(r)}/cancel`, json("POST", reason ? { reason } : {})),
    snapshot: (r) => (r.snapshot ? blobOf(r.snapshot.url, { credentials: "same-origin" }) : Promise.resolve(null)),
    // `seen` binds the approval to the text this page showed: the server refuses when the request changed since.
    approve: (r, body) => request<WireRequest>(`${one(r)}/approve`, json("POST", { seen: r.updatedAt, ...(body === undefined ? {} : { body }) })),
    decline: (r, reason) => request<WireRequest>(`${one(r)}/decline`, json("POST", reason ? { reason } : {})),
    reply: (r, body) => request<WireRequest>(`${one(r)}/replies`, json("POST", { body })),
    pulse: () => request<Wire<RequestPulse>>(`${canvas}/requests/pulse`),
    purgeLink: async (shareId) => (await request<{ purgedRequests: number }>(`${canvas}/shares/${encodeURIComponent(shareId)}/requests`, { method: "DELETE" })).purgedRequests,
  };
}

/**
 * Over `/api/share/{token}/requests`. Sends the guest's name and the guest key, and no cookie. Only
 * for a link whose mode is `ask` or `edit`: any other link answers 403.
 */
export function shareRequestTransport(token: string): RequestTransport {
  const base = `/api/share/${encodeURIComponent(token)}/requests`;
  const one = (r: WireRequest) => `${base}/${encodeURIComponent(r.id)}`;
  const who = (): Record<string, string> => ({ ...guestHeaders(), [GUEST_KEY_HEADER]: guestKey() });
  const open: RequestInit = { credentials: "omit" };
  return {
    reader: "guest",
    list: () => request<RequestList>(base, { ...open, headers: who() }),
    create: (draft) => request<WireRequest>(base, { ...open, method: "POST", headers: who(), body: formOf(draft) }),
    edit: (r, body) => request<WireRequest>(one(r), { ...open, ...json("POST", { body }, who()) }),
    cancel: (r) => request<WireRequest>(`${one(r)}/cancel`, { ...open, ...json("POST", {}, who()) }),
    snapshot: (r) => (r.snapshot ? blobOf(r.snapshot.url, { ...open, headers: who() }) : Promise.resolve(null)),
  };
}

export function requestTransportFor(spec: TransportSpec): RequestTransport {
  return spec.kind === "owner" ? ownerRequestTransport(spec.ref) : shareRequestTransport(spec.token);
}
