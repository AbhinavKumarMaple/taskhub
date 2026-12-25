import { shareAssetFile } from "@/server/service/canvas-shares";
import { assetResponse, shareApi } from "../../../_lib/http";

type P = { token: string; id: string };

/**
 * GET /api/share/{token}/assets/{id}: the image, only when the canvas the link shows names it. Any
 * other id is the 404 of a dead link. 304 for a matching `If-None-Match`.
 */
export const GET = shareApi<P>("asset", async ({ req, params, resolve, now }) => {
  const id = /^\d{1,10}$/.test(params.id) ? Number(params.id) : 0;
  return assetResponse(req, await shareAssetFile(await resolve(), id, { ifNoneMatch: req.headers.get("if-none-match") }, now));
});
