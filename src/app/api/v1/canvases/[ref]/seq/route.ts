import * as svc from "@/server/service";
import { api } from "../../../_lib/http";

/**
 * GET /canvases/{ref}/seq: `{seq, archivedAt}` from one single-row read. Open tabs poll it. The owner
 * also gets `requests`, the marker and counts of the canvas's requests (15.6).
 */
export const GET = api<{ ref: string }>(async ({ access, params }) => svc.getCanvasSeq(access, params.ref));
