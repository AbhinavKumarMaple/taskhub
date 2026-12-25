import * as svc from "@/server/service";
import { api } from "../../../_lib/http";
import { bodyOf } from "../../_lib/http";

type P = { ref: string };

/** GET /canvases/{ref}/versions: newest first, without the elements. */
export const GET = api<P>(async ({ access, params }) => svc.listVersions(access, params.ref));

/** POST {label}: a named version of the canvas as it is now. */
export const POST = api<P>(async ({ req, access, params }) => svc.saveVersion(access, params.ref, await bodyOf(req)), { status: 201 });
