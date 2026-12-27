/**
 * Shared plumbing for the public share routes (/api/share/{token}/*, docs/canvas/SPEC.md 6.7). They
 * take no agent token, never read a cookie and build no Access: the token in the path is the only
 * credential, and a route reaches the canvas through the share functions of the service alone.
 */
import { unstable_rethrow } from "next/navigation";
import { GUEST_MAX_ASSET_BYTES, GUEST_REQUEST_JSON_BYTES, formatBytes, formatLimit } from "@/lib/canvas/limits";
import type { AssetFileResult, ErrorRule } from "@/lib/types";
import { assetResponse as sendAsset, SHARE_ASSET_CACHE } from "@/server/asset-response";
import { errorBody, Invalid, NotFound, retryAfterOf } from "@/server/errors";
import { readLimited } from "@/server/request-body";
import { resolveShare, type ResolvedShare } from "@/server/service/canvas-shares";
import { isShareHost, shareOrigin } from "@/server/share-origin";
import { parseShareToken } from "@/server/share-token";
import { spendShareUnits, type ShareCost } from "./limit";

export type ShareContext<P> = {
  req: Request;
  url: URL;
  token: string;
  params: P;
  /** One clock reading for the whole request. */
  now: Date;
  /** The live link and its canvas. Every dead or wrong link is the same 404. */
  resolve(): Promise<ResolvedShare>;
  /** The request body, read only as far as the route's limit. */
  body(): Promise<Uint8Array<ArrayBuffer>>;
};

type RouteCtx<P> = { params: Promise<P> };

/** On every JSON answer, errors included. No CORS header is ever sent. */
const JSON_HEADERS = { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" };

const unavailable = () => new NotFound("Link not available");

/** The canvas ref and the Space id never leave through a link, whatever code wrote the message. */
const PRIVATE_NAMES = /CV-\d+|RQ-\d+|sp_[a-z2-7]{10}/g;
/** The fields of 5.16 a guest's editor needs. An `outline` holds the ref and is dropped. */
const PUBLIC_EXTRA = ["rule", "op", "id", "seq"] as const;

function shareError(err: unknown): Response {
  const { status, body } = errorBody(err);
  const error: Record<string, unknown> = {};
  for (const key of PUBLIC_EXTRA) if (body.error[key] !== undefined) error[key] = body.error[key];
  error.code = body.error.code;
  error.message = body.error.message.replace(PRIVATE_NAMES, (name) => (name.startsWith("RQ-") ? "this request" : "this canvas"));
  const retryAfter = retryAfterOf(err);
  return Response.json(
    { error },
    { status, headers: retryAfter === undefined ? JSON_HEADERS : { ...JSON_HEADERS, "retry-after": String(retryAfter) } },
  );
}

function declaredLength(req: Request): number {
  const raw = req.headers.get("content-length")?.trim();
  if (!raw || !/^\d{1,15}$/.test(raw))
    throw new Invalid("Send a Content-Length header with the request body.", { rule: "bad_value" satisfies ErrorRule });
  return Number(raw);
}

function noBody(bytes: number): void {
  if (bytes > 0) throw new Invalid("This route takes no request body.", { rule: "body_too_large" satisfies ErrorRule });
}

/** The multipart framing and the text fields beside the file. */
const UPLOAD_FORM_ALLOWANCE = 16 * 1024;

/** 400 when an upload through a link is larger than one image of the link's size limit can be. */
export function assertUploadBodyBytes(bytes: number): void {
  if (bytes <= GUEST_MAX_ASSET_BYTES + UPLOAD_FORM_ALLOWANCE) return;
  throw new Invalid(`The image is ${formatBytes(bytes)}; the limit on this link is ${formatLimit(GUEST_MAX_ASSET_BYTES)}.`, {
    rule: "body_too_large" satisfies ErrorRule,
  });
}

/** 400 when "send a request" through a link is larger than its text, its ids and one snapshot of the link's size limit can be. */
export function assertRequestFormBytes(bytes: number): void {
  if (bytes <= GUEST_MAX_ASSET_BYTES + GUEST_REQUEST_JSON_BYTES) return;
  throw new Invalid(`The request is ${formatBytes(bytes)}; the picture on this link can be at most ${formatLimit(GUEST_MAX_ASSET_BYTES)}.`, {
    rule: "body_too_large" satisfies ErrorRule,
  });
}

/** 400 when the JSON body of a request route (new text, or nothing) is larger than a request's text can be. */
export function assertRequestJsonBytes(bytes: number): void {
  if (bytes <= GUEST_REQUEST_JSON_BYTES) return;
  throw new Invalid(`The request body is ${formatBytes(bytes)}; the limit is ${formatLimit(GUEST_REQUEST_JSON_BYTES)}.`, {
    rule: "body_too_large" satisfies ErrorRule,
  });
}

/**
 * Wraps a share route. In this order: the token must parse (no query for one that does not), a POST
 * must declare a body length within `bodyLimit`, the link's request budget is charged with `cost`,
 * then `fn` runs and its result goes out as JSON (or as the Response it returns). `c.resolve()`
 * answers a link this instance already found dead from memory.
 */
export function shareApi<P extends { token: string }>(
  cost: ShareCost,
  fn: (c: ShareContext<P>) => Promise<unknown>,
  opts: { status?: number; bodyLimit?: (bytes: number) => void } = {},
) {
  const bodyLimit = opts.bodyLimit ?? noBody;
  return async (req: Request, ctx: RouteCtx<P>): Promise<Response> => {
    try {
      // With SHARE_ORIGIN set, these routes exist on the share hostname only (11.3).
      if (shareOrigin() && !isShareHost(req)) throw unavailable();
      const params = await ctx.params;
      const id = parseShareToken(params.token);
      if (!id) throw unavailable();
      // A POST without a length is refused: the limit is checked before any of the body is read.
      if (req.method === "POST") bodyLimit(declaredLength(req));
      const now = new Date();
      spendShareUnits(id, cost, now);
      const out = await fn({
        req,
        url: new URL(req.url),
        token: params.token,
        params,
        now,
        resolve: () => resolveShare(params.token, now),
        body: () => readLimited(req, bodyLimit),
      });
      if (out instanceof Response) return out;
      return Response.json(out, { status: opts.status ?? 200, headers: JSON_HEADERS });
    } catch (err) {
      unstable_rethrow(err);
      return shareError(err);
    }
  };
}

/** An image with the headers of 11.2, kept by a visitor's browser for a day at most. */
export function assetResponse(req: Request, file: AssetFileResult): Response {
  return sendAsset(req, file, { cacheControl: SHARE_ASSET_CACHE });
}
