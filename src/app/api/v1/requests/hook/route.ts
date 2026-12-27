import { OFFER_HEADER } from "@/lib/canvas/requests";
import * as svc from "@/server/service";
import { api, jsonResponse, oneParam } from "../../_lib/http";

const NOTHING = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

/**
 * POST /requests/hook: what the skill's stop hook asks when a chat is about to stop. 200 with
 * `{"decision":"block","reason":"..."}`, the JSON a Claude Code Stop hook prints, when a request
 * waits that no hook was handed in the last 10 minutes; the `X-Taskhub-Offer` header names it.
 * 204 with no body otherwise. This reads only.
 *
 * POST /requests/hook?ack=RQ-7: the hook printed that decision. The request is then not offered
 * again for 10 minutes. 204.
 *
 * Neither records presence or adds the waiting header: the chat that asks is stopping.
 */
export const POST = api(
  async ({ access, query }) => {
    const ack = oneParam(query.ack);
    if (ack !== undefined) {
      await svc.ackHookOffer(access, ack);
      return NOTHING();
    }
    const offer = await svc.offerRequestToHook(access);
    if (!offer) return NOTHING();
    const res = jsonResponse({ decision: offer.decision, reason: offer.reason });
    res.headers.set(OFFER_HEADER, offer.ref);
    return res;
  },
  { notice: false },
);
