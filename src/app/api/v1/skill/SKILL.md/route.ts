import { skillResponse } from "@/server/skill/respond";
import { buildSkillMd } from "@/server/skill/skill-md";

/** GET /api/v1/skill/SKILL.md — the skill's instructions, with this deployment's host filled in (no auth, no secrets). */
export async function GET(req: Request): Promise<Response> {
  return skillResponse(req, buildSkillMd, "text/markdown");
}
