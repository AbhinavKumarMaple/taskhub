import type { ElementKind } from "@/lib/types";
import * as svc from "@/server/service";
import { api, listParam, oneParam } from "../../../_lib/http";

/** GET /canvases/{ref}/elements: `{seq, elements}`, with `missing` for an asked frame or id that is not there. Filters frame, ids, kind. */
export const GET = api<{ ref: string }>(async ({ access, params, query }) =>
  svc.getElements(access, params.ref, {
    frame: listParam(query.frame),
    ids: listParam(query.ids),
    kind: oneParam(query.kind) as ElementKind | undefined,
  }),
);
