import * as svc from "@/server/service";
import { api } from "../../../_lib/http";
import { opsBodyOf, opsOptions } from "../../_lib/http";

/**
 * POST /canvases/{ref}/compare {task?, frame?, id?, title?, before, after, note?, mode?, if_seq?}.
 * `before` and `after` name an asset or a task screenshot, never bytes.
 */
export const POST = api<{ ref: string }>(async ({ req, access, params, query }) =>
  svc.setCompare(access, params.ref, await opsBodyOf(req), opsOptions(query)),
);
