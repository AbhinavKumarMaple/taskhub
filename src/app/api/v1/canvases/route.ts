import * as svc from "@/server/service";
import { api, boolParam, jsonResponse, listParam, oneParam } from "../_lib/http";
import { bodyOf } from "./_lib/http";

/** GET /canvases: filters space, q, task, folder (`none` = in no folder), include_archived, archived_only. */
export const GET = api(async ({ access, query }) =>
  svc.listCanvases(access, {
    spaces: listParam(query.spaces),
    q: oneParam(query.q),
    task: oneParam(query.task),
    folder: oneParam(query.folder),
    includeArchived: boolParam(query.includeArchived),
    archivedOnly: boolParam(query.archivedOnly),
  }),
);

/** POST /canvases {title, description?, folder?, space_id?}. 200 with `existing: true` when a chat names a title the Space already has. */
export const POST = api(async ({ req, access }) => {
  const canvas = await svc.createCanvas(access, await bodyOf(req));
  return jsonResponse(canvas, canvas.existing ? 200 : 201);
});
