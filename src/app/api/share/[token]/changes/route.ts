import { shareChanges } from "@/server/service/canvas-shares";
import { shareApi } from "../../_lib/http";

type P = { token: string };

/** GET /api/share/{token}/changes?since=42: what changed after that seq. 403 on a frozen link. */
export const GET = shareApi<P>("changes", async ({ url, resolve }) => {
  const since = url.searchParams.get("since")?.trim() ?? "";
  // Anything but digits is left for the service to refuse with its own message.
  return shareChanges(await resolve(), /^\d{1,16}$/.test(since) ? Number(since) : Number.NaN);
});
