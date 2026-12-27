import { GUEST_KEY_HEADER } from "@/lib/canvas/requests";
import { shareRequestSnapshot } from "@/server/service/canvas-requests";
import { assetResponse, shareApi } from "../../../../_lib/http";

type P = { token: string; id: string };

/**
 * GET /api/share/{token}/requests/{id}/snapshot: the picture the guest sent with their own request.
 * It needs the `X-Guest-Key` header, so the page fetches it and shows it from a blob URL.
 */
export const GET = shareApi<P>("asset", async ({ req, params, resolve, now }) =>
  assetResponse(
    req,
    await shareRequestSnapshot(await resolve(), params.id, req.headers.get(GUEST_KEY_HEADER), { ifNoneMatch: req.headers.get("if-none-match") }, now),
  ),
);
