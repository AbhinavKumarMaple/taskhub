import * as svc from "@/server/service";
import { NotFound } from "@/server/errors";
import { api } from "../../../_lib/http";

/** POST /canvases/{ref}/archive|restore */
export const POST = api<{ ref: string; action: string }>(async ({ access, params }) => {
  if (params.action === "archive") return svc.archiveCanvas(access, params.ref);
  if (params.action === "restore") return svc.restoreCanvas(access, params.ref);
  throw new NotFound(`Unknown action "${params.action}"`);
});
