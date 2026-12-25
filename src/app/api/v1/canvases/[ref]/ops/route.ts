import * as svc from "@/server/service";
import { api } from "../../../_lib/http";
import { opsBodyOf, opsOptions } from "../../_lib/http";

/** POST /canvases/{ref}/ops {ops, if_seq?, summary?}. `?outline=0` and `?elements=1` shape the response. */
export const POST = api<{ ref: string }>(async ({ req, access, params, query }) =>
  svc.applyOps(access, params.ref, await opsBodyOf(req), opsOptions(query)),
);
