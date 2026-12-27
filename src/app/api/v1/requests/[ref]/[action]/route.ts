import { NotFound } from "@/server/errors";
import { requestText } from "@/server/request-text";
import * as svc from "@/server/service";
import type { AgentStatusInput } from "@/server/validation";
import { api, oneParam, readBody, textResponse } from "../../../_lib/http";

type P = { ref: string; action: string };

/**
 * POST /requests/{ref}/{action}.
 * A chat: `claim` (takes it and answers the whole request), `release`, and `status`
 * `{status: working|done|declined|released, summary?, reason?, elements?, tasks?}`.
 * The owner: `approve` `{seen, body?}` (`seen` is the request's `updatedAt` as the page read it: 409
 * `stale` when the request changed since), `decline` `{reason?}` and `cancel` `{reason?}`.
 * `format=text` answers a chat's actions as plain text, which is what `th claim` prints.
 */
export const POST = api<P>(async ({ req, access, params, query }) => {
  const { ref, action } = params;
  const body = await readBody(req);
  if (action === "approve") return svc.approveRequest(access, ref, body as { body?: string; seen: string });
  if (action === "decline") return svc.declineRequest(access, ref, body as { reason?: string });
  if (action === "cancel") return svc.cancelRequest(access, ref, body as { reason?: string });
  let request;
  if (action === "claim") request = await svc.claimRequest(access, ref);
  else if (action === "release") request = await svc.setRequestStatus(access, ref, { status: "released" });
  else if (action === "status") request = await svc.setRequestStatus(access, ref, body as AgentStatusInput);
  else throw new NotFound(`Unknown action "${action}"`);
  return oneParam(query.format) === "text" ? textResponse(requestText(request)) : request;
});
