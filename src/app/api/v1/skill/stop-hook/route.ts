import { skillResponse } from "@/server/skill/respond";
import { buildStopHook } from "@/server/skill/stop-hook";

/**
 * GET /api/v1/skill/stop-hook — the skill's stop hook for Claude Code, with this deployment as its
 * default site (no auth, no secrets). Nothing installs it: `th hook` prints the settings entry.
 */
export async function GET(req: Request): Promise<Response> {
  return skillResponse(req, buildStopHook, "text/x-shellscript", { "content-disposition": 'inline; filename="stop-hook"' });
}
