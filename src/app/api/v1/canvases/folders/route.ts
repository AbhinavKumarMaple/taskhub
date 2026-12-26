import * as svc from "@/server/service";
import { api, listParam } from "../../_lib/http";
import { bodyOf } from "../_lib/http";

/** GET /canvases/folders: the folders of the caller's Spaces, each with its Space and its number of canvases. Filter: space. */
export const GET = api(async ({ access, query }) => svc.listCanvasFolders(access, { spaces: listParam(query.spaces) }));

/** PATCH /canvases/folders {from, to, space_id?}: renames a folder on every canvas in it. `to: ""` removes the folder and keeps the canvases. */
export const PATCH = api(async ({ req, access }) => svc.renameCanvasFolder(access, await bodyOf(req)));
