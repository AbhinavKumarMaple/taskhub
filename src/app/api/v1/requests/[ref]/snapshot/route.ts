import * as svc from "@/server/service";
import { api, assetResponse } from "../../../_lib/http";

/**
 * GET /requests/{ref}/snapshot: the picture of the selection that came with the request, for the
 * owner or a chat of its Space. 404 when the request has none. An ETag, and 304 for a match.
 */
export const GET = api<{ ref: string }>(async ({ req, access, params }) =>
  assetResponse(req, await svc.getRequestSnapshot(access, params.ref, { ifNoneMatch: req.headers.get("if-none-match") })),
);
