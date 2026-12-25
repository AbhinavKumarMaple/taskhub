import * as svc from "@/server/service";
import { api, boolParam } from "../../../../_lib/http";
import { opsBodyOf, opsOptions, seqParam } from "../../../_lib/http";

type P = { ref: string; key: string };

/** PUT {title?, layout?, direction?, task?, color?, elements, if_seq?, force?, summary?}: the frame holds exactly `elements` afterwards. */
export const PUT = api<P>(async ({ req, access, params, query }) =>
  svc.replaceFrame(access, params.ref, params.key, await opsBodyOf(req), opsOptions(query)),
);

/** DELETE ?force=true&if_seq=47: the frame with what is in it. */
export const DELETE = api<P>(async ({ access, params, query }) =>
  svc.removeFrame(
    access,
    params.ref,
    params.key,
    { force: boolParam(query.force), ifSeq: query.ifSeq === undefined ? undefined : seqParam(query.ifSeq, "if_seq") },
    opsOptions(query),
  ),
);
