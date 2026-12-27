import { requestListText } from "@/server/request-text";
import * as svc from "@/server/service";
import { api, intParam, listParam, oneParam, textResponse } from "../_lib/http";

/**
 * GET /requests: the canvas requests of the caller's Spaces, oldest first. `status` defaults to
 * `waiting` (the ones a chat can take now); also `open`, `all`, or statuses, comma-separated.
 * Filters `canvas` (a ref), `since` (an ISO time: changed after it), `space`, `limit`.
 * `format=text` answers the list as plain text, which is what `th requests` prints.
 */
export const GET = api(async ({ access, query }) => {
  const items = await svc.listRequests(access, {
    status: listParam(query.status),
    canvas: oneParam(query.canvas),
    since: oneParam(query.since),
    spaces: listParam(query.spaces),
    limit: intParam(query.limit),
  });
  return oneParam(query.format) === "text" ? textResponse(requestListText(items)) : items;
});
