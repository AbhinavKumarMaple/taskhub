import * as svc from "@/server/service";
import { api } from "../../../_lib/http";
import { seqParam } from "../../_lib/http";

/** GET /canvases/{ref}/changes?since=42: `{seq, reset, canvas, elements, removed}`. */
export const GET = api<{ ref: string }>(async ({ access, params, query }) =>
  svc.getChanges(access, params.ref, seqParam(query.since, "since")),
);
