import { GUEST_KEY_HEADER } from "@/lib/canvas/requests";
import { shareCancelRequest } from "@/server/service/canvas-requests";
import { assertRequestJsonBytes, shareApi } from "../../../../_lib/http";

type P = { token: string; id: string };

/** POST /api/share/{token}/requests/{id}/cancel: the author takes their own request back. */
export const POST = shareApi<P>(
  "post",
  async ({ req, params, resolve, now }) => shareCancelRequest(await resolve(), params.id, req.headers.get(GUEST_KEY_HEADER), now),
  { bodyLimit: assertRequestJsonBytes },
);
