/**
 * Shared plumbing for the REST API (/api/v1/*): auth, JSON in/out, query parsing, errors.
 * Every route is a thin call into the service layer.
 */
import type { Access } from "@/lib/types";
import { getApiAccess } from "@/server/auth";
import { unstable_rethrow } from "next/navigation";
import { errorResponse, Forbidden, Invalid } from "@/server/errors";
import { readLimited } from "@/server/request-body";
import { touchPresenceQuietly, waitingFor } from "@/server/service/request-pulse";
import { assertAppHost, requestHost } from "@/server/share-origin";
import { REQUESTS_HEADER } from "@/lib/canvas/requests";

export { ASSET_CSP, assetResponse, type AssetBody } from "@/server/asset-response";

export type ApiContext<P> = {
  req: Request;
  url: URL;
  access: Access;
  params: P;
  /** Query string as an object (camelCased keys; repeated keys become arrays). */
  query: Record<string, string | string[]>;
};

type RouteCtx<P> = { params: Promise<P> };

const NO_STORE = { "cache-control": "no-store" };

/** snake_case → camelCase (top-level keys only), so `acceptance_criteria` works like `acceptanceCriteria`. */
export function camelKey(k: string): string {
  return k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

export function camelize(obj: unknown): Record<string, unknown> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = camelKey(k);
    // Assigning to "__proto__" would swap the prototype: the key would vanish and its fields would read as the body's own.
    if (key === "__proto__") Object.defineProperty(out, key, { value: v, enumerable: true, writable: true, configurable: true });
    else out[key] = v;
  }
  return out;
}

const RESERVED_QUERY = new Set(["space_key", "spaceKey"]);

/** Aliases accepted in query strings, mapped to service input names. */
const QUERY_ALIASES: Record<string, string> = { space: "spaces", label: "labels" };

export function queryObject(url: URL): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [rawKey, value] of url.searchParams) {
    if (RESERVED_QUERY.has(rawKey)) continue;
    const camel = camelKey(rawKey);
    const key = QUERY_ALIASES[camel] ?? camel;
    const prev = out[key];
    out[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value];
  }
  return out;
}

/** Comma/array query value → string[] (undefined when absent). */
export function listParam(v: string | string[] | undefined): string[] | undefined {
  if (v === undefined) return undefined;
  const parts = (Array.isArray(v) ? v : [v]).flatMap((s) => s.split(",")).map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts : undefined;
}

export function boolParam(v: string | string[] | undefined): boolean | undefined {
  const s = oneParam(v);
  return s === undefined ? undefined : s === "true" || s === "1";
}

export function intParam(v: string | string[] | undefined): number | undefined {
  const s = oneParam(v);
  if (s === undefined || s === "") return undefined;
  const n = Number(s);
  if (!Number.isInteger(n)) throw new Invalid(`Expected an integer, got "${s}"`);
  return n;
}

export function oneParam(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[v.length - 1] : v;
}

/**
 * JSON body as a camelCased object. Empty body → {}. Bad JSON → 400.
 * `assertBytes` throws for a body that is too large. With it the body is read through `readLimited`,
 * so one that is over the limit is never held in memory, with or without a `Content-Length`.
 */
export async function readBody(req: Request, assertBytes?: (bytes: number) => void): Promise<Record<string, unknown>> {
  const text = assertBytes ? new TextDecoder().decode(await readLimited(req, assertBytes)) : await req.text();
  if (!text.trim()) return {};
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Invalid("Body must be valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Invalid("Body must be a JSON object");
  return camelize(data);
}

/**
 * The owner cookie is sent by the browser on its own, so a write that carries it must come from the
 * app's own pages: `sameSite=lax` lets a same-site page through, and the body is parsed whatever its
 * Content-Type, so a plain HTML form could post one. Requests with the agent token are not checked.
 */
function assertSameOrigin(req: Request): void {
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  const foreign = (site !== null && site !== "same-origin" && site !== "none") || (origin !== null && hostOf(origin) !== requestHost(req));
  if (foreign) throw new Forbidden("Cross-site request refused");
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Wraps a route: resolves Access (owner cookie, or Bearer AGENT_TOKEN + X-Space-Key / `space_key`),
 * runs `fn`, and returns its result as JSON (or the Response it returns). Errors → `{error:{code,message}}`.
 */
export function api<P = Record<string, never>>(
  fn: (c: ApiContext<P>) => Promise<unknown>,
  /** `notice: false` leaves out the waiting header and the presence record, for the two routes that handle them themselves. */
  opts: { status?: number; notice?: boolean } = {},
) {
  return async (req: Request, ctx?: RouteCtx<P>): Promise<Response> => {
    let agent: Access | undefined;
    try {
      assertAppHost(req);
      const url = new URL(req.url);
      const access = await getApiAccess(req, { spaceKeys: url.searchParams.get("space_key") ?? undefined });
      if ((access.spaces === "all" || access.owner === true) && req.method !== "GET" && req.method !== "HEAD") assertSameOrigin(req);
      const params = ctx ? await ctx.params : ({} as P);
      agent = access;
      const out = await fn({ req, url, access, params, query: queryObject(url) });
      const res = out instanceof Response ? out : Response.json(out, { status: opts.status ?? 200, headers: NO_STORE });
      return opts.notice === false ? res : await withRequestNotice(res, access);
    } catch (err) {
      unstable_rethrow(err); // let Next see its own prerender/dynamic signals
      const res = errorResponse(err);
      return agent && opts.notice !== false ? await withRequestNotice(res, agent) : res;
    }
  };
}

/**
 * What every answer to a chat carries (docs/canvas/SPEC.md 15.5): the `X-Taskhub-Requests` header
 * with the number of canvas requests that wait for the chat's Spaces, left out when none do. The
 * same call records that a chat is connected to those Spaces. Both are hints: a failure here never
 * changes the answer. The owner's calls get no header and record nothing.
 */
async function withRequestNotice(res: Response, access: Access): Promise<Response> {
  if (access.spaces === "all" || access.owner === true || !access.spaces.length) return res;
  try {
    const now = new Date();
    // Side by side: each is at most one statement, and most calls of a burst find both in memory.
    const [waiting] = await Promise.all([waitingFor(access, now), touchPresenceQuietly(access, now)]);
    if (waiting > 0) res.headers.set(REQUESTS_HEADER, String(waiting));
  } catch {
    console.error("request notice: could not be added");
  }
  return res;
}

export function textResponse(text: string, contentType = "text/plain; charset=utf-8"): Response {
  return new Response(text, { headers: { "content-type": contentType, ...NO_STORE } });
}

/** JSON with a status the route picks at request time, such as 200 for a create that found the thing already there. */
export function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}
