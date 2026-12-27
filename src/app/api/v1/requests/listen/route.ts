import { REQUESTS_HEADER } from "@/lib/canvas/requests";
import { requestListText } from "@/server/request-text";
import * as svc from "@/server/service";
import { api, jsonResponse, oneParam, textResponse } from "../../_lib/http";

/**
 * GET /requests/listen: what `th listen` asks about every 30 seconds. It marks the chat as listening
 * in its Spaces and answers at once: 204 with no body when nothing waits, otherwise the requests
 * that wait, as plain text (`format=json` for JSON). The server holds no connection open.
 *
 * The route knows what waits, so it skips the count and the presence record every other route adds:
 * an idle ask is one `select exists`, plus one presence write at most every 40 seconds.
 */
export const GET = api(
  async ({ access, query }) => {
    const items = await svc.listenForRequests(access);
    if (!items.length) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    const res = oneParam(query.format) === "json" ? jsonResponse(items) : textResponse(requestListText(items));
    if (access.owner !== true && access.spaces !== "all") res.headers.set(REQUESTS_HEADER, String(items.length));
    return res;
  },
  { notice: false },
);
