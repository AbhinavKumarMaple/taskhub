import * as svc from "@/server/service";
import { api } from "../../_lib/http";

/** GET /canvases/storage: the bytes that task screenshots and canvas images hold, and the cap they share. */
export const GET = api(async ({ access }) => svc.getImageStorage(access));
