import * as svc from "@/server/service";
import { api } from "../../../../_lib/http";

/**
 * GET /canvases/{ref}/requests/pulse: owner only, one query. `{version, pendingApproval, open,
 * presence}`: the page asks for the list again when `version` moves. `GET /canvases/{ref}/seq`
 * carries the same under `requests`.
 */
export const GET = api<{ ref: string }>(async ({ access, params }) => svc.getRequestPulse(access, params.ref));
