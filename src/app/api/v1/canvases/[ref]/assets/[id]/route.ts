import * as svc from "@/server/service";
import { api, assetResponse, intParam } from "../../../../_lib/http";

type P = { ref: string; id: string };

/**
 * GET /canvases/{ref}/assets/{id}: the image bytes with an ETag, or 304 for a matching `If-None-Match`.
 * `?download=1` saves instead of showing.
 */
export const GET = api<P>(async ({ req, access, params }) =>
  assetResponse(
    req,
    await svc.getCanvasAssetFile(access, params.ref, intParam(params.id) ?? 0, { ifNoneMatch: req.headers.get("if-none-match") }),
  ),
);
