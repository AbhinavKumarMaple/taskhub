import { GUEST_KEY_HEADER } from "@/lib/canvas/requests";
import { Invalid } from "@/server/errors";
import { shareEditRequest } from "@/server/service/canvas-requests";
import { assertRequestJsonBytes, shareApi } from "../../../_lib/http";

type P = { token: string; id: string };

/**
 * POST /api/share/{token}/requests/{id} {body}: the author changes the text of their own request,
 * while it waits for approval, or while no chat has taken one that went straight to the chat.
 */
export const POST = shareApi<P>(
  "post",
  async ({ req, params, resolve, body, now }) => {
    const resolved = await resolve();
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(await body()) || "{}");
    } catch {
      throw new Invalid("Body must be valid JSON");
    }
    return shareEditRequest(resolved, params.id, req.headers.get(GUEST_KEY_HEADER), parsed as { body: string }, now);
  },
  { bodyLimit: assertRequestJsonBytes },
);
