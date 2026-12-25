import * as svc from "@/server/service";
import { api, intParam, oneParam, textResponse } from "../../../../_lib/http";
import { bodyOf } from "../../../_lib/http";

type P = { ref: string; id: string };

const idOf = (p: P) => intParam(p.id) ?? 0;

/** GET: the version with its title, description and elements. `?format=outline` gives the outline of that copy as text/plain. */
export const GET = api<P>(async ({ access, params, query }) =>
  oneParam(query.format) === "outline"
    ? textResponse(await svc.getVersionOutline(access, params.ref, idOf(params)))
    : svc.getCanvasVersion(access, params.ref, idOf(params)),
);

/** PATCH {label}: owner only. */
export const PATCH = api<P>(async ({ req, access, params }) => svc.renameVersion(access, params.ref, idOf(params), await bodyOf(req)));

/** DELETE: owner only. 409 while a live share link shows the version. */
export const DELETE = api<P>(async ({ access, params }) => svc.deleteVersion(access, params.ref, idOf(params)));
