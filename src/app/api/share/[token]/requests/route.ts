import { GUEST_KEY_HEADER } from "@/lib/canvas/requests";
import { parseRequestForm } from "@/server/request-form";
import { shareCreateRequest, shareListRequests } from "@/server/service/canvas-requests";
import { assertRequestFormBytes, shareApi } from "../../_lib/http";

type P = { token: string };

/**
 * GET /api/share/{token}/requests: the requests this browser sent through the link, with the chat's
 * replies. The browser names itself with the `X-Guest-Key` header, a secret it made and keeps.
 * `{version, approval, requests}`. Links with `ask` or `edit` only.
 */
export const GET = shareApi<P>("changes", async ({ req, resolve, now }) => shareListRequests(await resolve(), req.headers.get(GUEST_KEY_HEADER), now));

/**
 * POST /api/share/{token}/requests: a guest asks the chat. `multipart/form-data` with `body`,
 * `elements` (a JSON list of element ids), `idempotency_key` and an optional file `snapshot`, or
 * JSON with the same keys. Headers `X-Guest-Name` (percent-encoded) and `X-Guest-Key`. 201, the
 * request, which waits for the owner unless the link delivers straight to the chat.
 */
export const POST = shareApi<P>(
  "post",
  async ({ req, resolve, body, now }) => {
    const resolved = await resolve();
    const form = await parseRequestForm(req.headers.get("content-type"), await body());
    const request = await shareCreateRequest(resolved, req.headers.get("x-guest-name"), req.headers.get(GUEST_KEY_HEADER), form.input, form.snapshot, now);
    return Response.json(request, { status: request.existing ? 200 : 201, headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" } });
  },
  { bodyLimit: assertRequestFormBytes },
);
