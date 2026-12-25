import { shareSnapshot } from "@/server/service/canvas-shares";
import { shareApi } from "../_lib/http";

type P = { token: string };

/** GET /api/share/{token}: the canvas as the link shows it. A frozen link answers from its pinned version. */
export const GET = shareApi<P>("snapshot", async ({ resolve, now }) => shareSnapshot(await resolve(), now));
