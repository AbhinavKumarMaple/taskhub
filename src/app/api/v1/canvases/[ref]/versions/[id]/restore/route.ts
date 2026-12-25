import * as svc from "@/server/service";
import { api, intParam } from "../../../../../_lib/http";

/** POST /canvases/{ref}/versions/{id}/restore: owner only. `backup` in the answer is the copy taken first. */
export const POST = api<{ ref: string; id: string }>(async ({ access, params }) =>
  svc.restoreVersion(access, params.ref, intParam(params.id) ?? 0),
);
