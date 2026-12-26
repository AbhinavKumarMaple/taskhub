import * as svc from "@/server/service";
import { api, oneParam } from "../../_lib/http";
import { bodyOf } from "../_lib/http";

type P = { ref: string };

/** GET /canvases/{ref}: the canvas with its frames index. `?include=elements` adds every live element. */
export const GET = api<P>(async ({ access, params, query }) =>
  svc.getCanvas(access, params.ref, { include: oneParam(query.include) as "elements" | undefined }),
);

/** PATCH {title?, description?, folder?}. `folder: ""` or null takes the canvas out of its folder. */
export const PATCH = api<P>(async ({ req, access, params }) => svc.updateCanvas(access, params.ref, await bodyOf(req)));

/** DELETE: owner only, archived canvases only. */
export const DELETE = api<P>(async ({ access, params }) => svc.deleteCanvas(access, params.ref));
