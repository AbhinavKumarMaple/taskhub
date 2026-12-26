import { skillResponse } from "@/server/skill/respond";
import { buildThScript } from "@/server/skill/th-script";

/** GET /api/v1/skill/th — the skill's bash helper, with this deployment as its default site (no auth, no secrets). */
export async function GET(req: Request): Promise<Response> {
  return skillResponse(req, buildThScript, "text/x-shellscript", { "content-disposition": 'inline; filename="th"' });
}
