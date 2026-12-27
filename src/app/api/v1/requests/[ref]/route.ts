import { requestText } from "@/server/request-text";
import * as svc from "@/server/service";
import { api, oneParam, readBody, textResponse } from "../../_lib/http";

type P = { ref: string };

/**
 * GET /requests/{ref}: one request with the canvas as it is now: the frozen selection, the selected
 * elements, the ids that are gone, the outline of their frames, the thread. `format=text` answers it
 * as plain text. Reading does not claim it.
 */
export const GET = api<P>(async ({ access, params, query }) => {
  const request = await svc.getRequest(access, params.ref);
  return oneParam(query.format) === "text" ? textResponse(requestText(request)) : request;
});

/** PATCH /requests/{ref} {body}: owner only. Changes the text of a request no chat has read. */
export const PATCH = api<P>(async ({ req, access, params }) => svc.editRequest(access, params.ref, (await readBody(req)) as { body: string }));
