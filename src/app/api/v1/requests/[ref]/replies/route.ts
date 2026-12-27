import * as svc from "@/server/service";
import type { ReplyRequestInput } from "@/server/validation";
import { api, readBody } from "../../../_lib/http";

/**
 * POST /requests/{ref}/replies {body, tasks?, elements?}: a reply in the thread. A chat replies on a
 * request it holds, or takes a free one by replying; its claim is renewed. The owner replies on any
 * open request. 201, the request with its thread.
 */
export const POST = api<{ ref: string }>(async ({ req, access, params }) => svc.replyToRequest(access, params.ref, (await readBody(req)) as ReplyRequestInput), {
  status: 201,
});
