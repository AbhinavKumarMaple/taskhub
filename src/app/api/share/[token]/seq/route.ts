import { heldShareSeq, shareSeq } from "@/server/service/canvas-shares";
import { shareApi } from "../../_lib/http";

type P = { token: string };

/**
 * GET /api/share/{token}/seq: what an open page polls. The answer this instance gave in the last two
 * seconds is given again without a query.
 */
export const GET = shareApi<P>("seq", async ({ token, resolve, now }) => heldShareSeq(token, now) ?? shareSeq(await resolve(), now));
