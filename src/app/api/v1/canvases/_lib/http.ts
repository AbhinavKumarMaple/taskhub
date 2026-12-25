/**
 * Plumbing shared by the canvas routes (docs/canvas/SPEC.md section 6). The routes check nothing
 * themselves: every body and query value goes to the service, which parses it.
 */
import type { CanvasShare } from "@/lib/types";
import { baseUrlFrom } from "@/server/curl-guide";
import type { OpsResponseOptions } from "@/server/service";
import { shareUrl } from "@/server/share-origin";
import { assertOpsBodyBytes, parseCanvas, seqNumber } from "@/server/validation";
import { boolParam, oneParam, readBody } from "../../_lib/http";

type QueryValue = string | string[] | undefined;

/** The JSON body, typed as the input of the service call that parses it. */
export async function bodyOf<T>(req: Request): Promise<T> {
  return (await readBody(req)) as T;
}

/** The body of a write to elements. One over `MAX_OPS_BODY_BYTES` is refused before it is read. */
export async function opsBodyOf<T>(req: Request): Promise<T> {
  return (await readBody(req, assertOpsBodyBytes)) as T;
}

/** `?outline=0` leaves the outline out of a write response, `?elements=1` adds the changed elements. */
export function opsOptions(query: Record<string, QueryValue>): OpsResponseOptions {
  return { outline: boolParam(query.outline), elements: boolParam(query.elements) };
}

/** `since` and `if_seq` from a query string: digits only, so "" and "1e3" are refused. */
export function seqParam(v: QueryValue, field: string): number {
  return parseCanvas(seqNumber, oneParam(v), field);
}

/** The service returns `token` and `path`. The absolute `url` depends on the request, or on `SHARE_ORIGIN`. */
export function withUrl(req: Request, share: CanvasShare): CanvasShare {
  return { ...share, url: shareUrl(baseUrlFrom(req), share.path) };
}
