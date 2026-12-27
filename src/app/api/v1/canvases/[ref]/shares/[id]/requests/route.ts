import * as svc from "@/server/service";
import { api } from "../../../../../_lib/http";

/**
 * DELETE /canvases/{ref}/shares/{id}/requests: owner only. Takes away what the link's guests asked
 * and no chat has taken: a request that waits for approval is deleted, one that waits for a chat is
 * cancelled. Works on a revoked link too. `{id, purgedRequests}`.
 */
export const DELETE = api<{ ref: string; id: string }>(async ({ access, params }) => svc.purgeShareRequests(access, params.ref, params.id));
