import { buildSkillInstallSteps } from "@/server/skill/install-steps";
import { skillResponse } from "@/server/skill/respond";

/**
 * GET /api/v1/skill — how an AI installs or updates the Taskhub skill from this site (plain text, no auth,
 * no secrets): the three files to fetch, where each tool keeps them, how credentials are supplied, a check.
 */
export async function GET(req: Request): Promise<Response> {
  return skillResponse(req, buildSkillInstallSteps, "text/plain");
}
