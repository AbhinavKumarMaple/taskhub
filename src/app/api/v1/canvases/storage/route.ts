import * as svc from "@/server/service";
import { api } from "../../_lib/http";

/**
 * GET /canvases/storage: the bytes that task screenshots and canvas images hold, and the cap they share.
 * With the owner's cookie while "Hide other Spaces" is on, the access is narrowed to the locked Space
 * (see `getApiAccess`), and the top-level figures then cover that Space only: the locked browser
 * reads no total that includes a hidden Space, here as on the Canvases page.
 */
export const GET = api(async ({ access }) => svc.getImageStorage(access, { hideOthers: access.owner === true && access.spaces !== "all" }));
