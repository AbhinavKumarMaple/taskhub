import * as svc from "@/server/service";
import { api, jsonResponse } from "../../../_lib/http";
import { bodyOf, withUrl } from "../../_lib/http";

type P = { ref: string };

/** GET /canvases/{ref}/shares: owner only. */
export const GET = api<P>(async ({ req, access, params }) => (await svc.listShares(access, params.ref)).map((s) => withUrl(req, s)));

/**
 * POST {mode?, label?, expires_in?, expires_at?, freeze?, version_id?}. The owner, or a chat for a view
 * link of at most 24 hours. 200 with `existing: true` when a chat's link is still usable.
 */
export const POST = api<P>(async ({ req, access, params }) => {
  const share = await svc.createShare(access, params.ref, await bodyOf(req));
  return jsonResponse(withUrl(req, share), share.existing ? 200 : 201);
});
