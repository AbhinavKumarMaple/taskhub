import * as svc from "@/server/service";
import { api, boolParam } from "../../../../_lib/http";
import { bodyOf, withUrl } from "../../../_lib/http";

type P = { ref: string; id: string };

/** PATCH {label?, expires_in?, expires_at?, direct_requests?}: owner only. `expires_at: null` makes the link permanent. */
export const PATCH = api<P>(async ({ req, access, params }) =>
  withUrl(req, await svc.updateShare(access, params.ref, params.id, await bodyOf(req))),
);

/** DELETE ?remove_images=true&purge_requests=true: owner only. Revokes the link, for good. */
export const DELETE = api<P>(async ({ access, params, query }) =>
  svc.revokeShare(access, params.ref, params.id, { removeImages: boolParam(query.removeImages), purgeRequests: boolParam(query.purgeRequests) }),
);
