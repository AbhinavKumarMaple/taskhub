import * as svc from "@/server/service";
import { api, listParam, textResponse } from "../../../_lib/http";

/** GET /canvases/{ref}/outline as text/plain. `?frame=` takes keys, repeated or comma-separated, or `none` for loose elements. */
export const GET = api<{ ref: string }>(async ({ access, params, query }) =>
  textResponse(await svc.getOutline(access, params.ref, { frame: listParam(query.frame) })),
);
