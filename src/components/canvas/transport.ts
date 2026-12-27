/**
 * How the static view and the editor talk to the server (docs/canvas/SPEC.md 8.1 and section 9): one
 * interface with two implementations, the owner's routes and a share link's routes.
 */
import type { CanvasElement, CanvasOp, ErrorRule, OpsResponse, RemovedElement, ShareMode } from "@/lib/canvas/types";

/** Which transport a page uses. Plain data, so a Server Component can pass it to the client shell. */
export type TransportSpec = { kind: "owner"; ref: string } | { kind: "share"; token: string };

/**
 * What only a share link's answers carry. Times are ISO strings, as JSON delivers them. `frozenAt` is
 * when a frozen link's copy was taken, for the page header.
 */
export type ShareState = {
  mode: ShareMode;
  frozen?: boolean;
  frozenAt?: string | null;
  expiresAt: string | null;
  expiresInSeconds: number | null;
};

/** The first state of the editor. The server read `seq` before the elements. */
export type TransportSnapshot = {
  seq: number;
  title: string;
  description: string;
  archived: boolean;
  elements: CanvasElement[];
  share?: ShareState;
};

export type TransportChanges = {
  seq: number;
  reset: boolean;
  canvas: { title: string; description: string; archived: boolean };
  elements: CanvasElement[];
  removed: RemovedElement[];
  /** The marker of the requests, as on `seq`: the editor's feed carries it, so the page needs no second poll. */
  requests?: RequestsMarker;
};

/**
 * `requests` rides on the same poll (docs/canvas/SPEC.md 15.6): for the owner the marker, the counts
 * and whether a chat is connected; on a share link that can ask, the marker alone. Ask for the list of
 * requests again when `version` moves.
 */
export type TransportSeq = { seq: number; archived: boolean; share?: ShareState; requests?: RequestsMarker };

/** Times are ISO strings, as JSON delivers them. */
export type RequestsMarker = {
  version: string;
  pendingApproval?: number;
  open?: number;
  presence?: { state: "listening" | "recent" | "none"; connected: boolean; actor: string | null; seenAt: string | null };
};

/** Where an uploaded image goes. `id` is the element id the editor made, so a retry adds no duplicate. */
export type UploadPlacement = { id: string; alt: string; frame: string | null; x: number; y: number };

/** The stored asset, and on a share link the ops response that created its `image` element. */
export type UploadResult = { asset: number; width: number | null; height: number | null; response?: OpsResponse };

export type CanvasTransport = {
  snapshot(): Promise<TransportSnapshot>;
  changes(since: number): Promise<TransportChanges>;
  seq(): Promise<TransportSeq>;
  /** `POST .../ops?elements=1&outline=0`. Never sends `if_seq`. */
  ops(batch: CanvasOp[]): Promise<OpsResponse>;
  upload(file: File, placement: UploadPlacement): Promise<UploadResult>;
  assetUrl(id: number): string;
};

/**
 * A response that was not 2xx. `rule`, `op` and `id` come from the error body (5.16). A request that
 * got no answer at all has status 0 and the code `network`.
 */
export class TransportError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail: { rule?: ErrorRule; op?: number; id?: string; retryAfter?: number } = {},
  ) {
    super(message);
    this.name = "TransportError";
  }
}

type ErrorBody = { error?: { code?: unknown; message?: unknown; rule?: unknown; op?: unknown; id?: unknown } };

export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-store", credentials: "same-origin", ...init });
  } catch {
    throw new TransportError(0, "network", "The server could not be reached");
  }
  if (res.ok) return (await res.json()) as T;
  // The host answers some failures itself, without the JSON error shape (a 413, a gateway error).
  const body = (await res.json().catch(() => ({}))) as ErrorBody;
  const e = body.error ?? {};
  const retry = Number(res.headers.get("retry-after"));
  throw new TransportError(res.status, typeof e.code === "string" ? e.code : "http", typeof e.message === "string" ? e.message : `Request failed (${res.status})`, {
    rule: typeof e.rule === "string" ? (e.rule as ErrorRule) : undefined,
    op: typeof e.op === "number" ? e.op : undefined,
    id: typeof e.id === "string" ? e.id : undefined,
    retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined,
  });
}

const json = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

type OwnerCanvas = { seq: number; title: string; description: string; archivedAt: string | null; elements?: CanvasElement[] };
type OwnerChanges = Omit<TransportChanges, "canvas"> & { canvas: { title: string; description: string; archivedAt: string | null } };
type OwnerAsset = { asset: number; width: number | null; height: number | null };

/** Over `/api/v1/canvases/{ref}/...` with the owner cookie. */
export function ownerTransport(ref: string): CanvasTransport {
  const base = `/api/v1/canvases/${encodeURIComponent(ref)}`;
  return {
    async snapshot() {
      const c = await request<OwnerCanvas>(`${base}?include=elements`);
      return { seq: c.seq, title: c.title, description: c.description, archived: c.archivedAt !== null, elements: c.elements ?? [] };
    },
    async changes(since) {
      const c = await request<OwnerChanges>(`${base}/changes?since=${since}`);
      return { ...c, canvas: { title: c.canvas.title, description: c.canvas.description, archived: c.canvas.archivedAt !== null } };
    },
    async seq() {
      const s = await request<{ seq: number; archivedAt: string | null; requests?: RequestsMarker }>(`${base}/seq`);
      return { seq: s.seq, archived: s.archivedAt !== null, ...(s.requests ? { requests: s.requests } : {}) };
    },
    ops(batch) {
      return request<OpsResponse>(`${base}/ops?elements=1&outline=0`, json({ ops: batch }));
    },
    async upload(file) {
      const form = new FormData();
      form.set("file", file);
      if (file.name) form.set("filename", file.name);
      const a = await request<OwnerAsset>(`${base}/assets`, { method: "POST", body: form });
      return { asset: a.asset, width: a.width, height: a.height };
    },
    assetUrl: (id) => `${base}/assets/${id}`,
  };
}

/** Where the share page keeps the visitor's name (8.11). */
export const GUEST_NAME_KEY = "taskhub.guestName";

export function guestHeaders(): Record<string, string> {
  try {
    const name = localStorage.getItem(GUEST_NAME_KEY)?.trim();
    return name ? { "x-guest-name": encodeURIComponent(name) } : {};
  } catch {
    return {};
  }
}

type ShareSnapshotBody = ShareState & { title: string; description: string; seq: number; elements: CanvasElement[] };
type ShareChangesBody = Omit<TransportChanges, "canvas"> & { canvas: { title: string; description: string } };

/** Over `/api/share/{token}/...`. Sends the guest's name as a percent-encoded `X-Guest-Name`. */
export function shareTransport(token: string): CanvasTransport {
  const base = `/api/share/${encodeURIComponent(token)}`;
  // Only the fields the answer holds, so a `seq` answer does not wipe what the snapshot said.
  const state = (s: ShareState): ShareState => ({
    mode: s.mode,
    ...(s.frozen === undefined ? {} : { frozen: s.frozen }),
    ...(s.frozenAt === undefined ? {} : { frozenAt: s.frozenAt }),
    expiresAt: s.expiresAt,
    expiresInSeconds: s.expiresInSeconds,
  });
  // A share link is its own credential: no cookie goes with these requests.
  const open: RequestInit = { credentials: "omit" };
  return {
    async snapshot() {
      const s = await request<ShareSnapshotBody>(base, open);
      return { seq: s.seq, title: s.title, description: s.description, archived: false, elements: s.elements, share: state(s) };
    },
    async changes(since) {
      const c = await request<ShareChangesBody>(`${base}/changes?since=${since}`, open);
      return { ...c, canvas: { ...c.canvas, archived: false } };
    },
    async seq() {
      const s = await request<ShareState & { seq: number; requests?: RequestsMarker }>(`${base}/seq`, open);
      return { seq: s.seq, archived: false, share: state(s), ...(s.requests ? { requests: s.requests } : {}) };
    },
    ops(batch) {
      return request<OpsResponse>(`${base}/ops`, { ...open, ...json({ ops: batch }, guestHeaders()) });
    },
    async upload(file, placement) {
      const form = new FormData();
      form.set("file", file);
      form.set("alt", placement.alt);
      form.set("id", placement.id);
      if (placement.frame !== null) form.set("frame", placement.frame);
      form.set("x", String(placement.x));
      form.set("y", String(placement.y));
      const response = await request<OpsResponse>(`${base}/assets`, { ...open, method: "POST", headers: guestHeaders(), body: form });
      const image = response.elements?.find((e) => e.id === placement.id);
      if (image?.kind !== "image") throw new TransportError(500, "internal", "The upload did not return its image");
      return { asset: image.asset, width: null, height: null, response };
    },
    assetUrl: (id) => `${base}/assets/${id}`,
  };
}

export function transportFor(spec: TransportSpec): CanvasTransport {
  return spec.kind === "owner" ? ownerTransport(spec.ref) : shareTransport(spec.token);
}
