import { skillOrigin } from "./origin";
import { SKILL_VERSION } from "./version";

/**
 * The install steps served at `GET /api/v1/skill`: plain text an AI reads and follows to install or
 * update the Taskhub skill from this site. Holds no secrets.
 */
export function buildSkillInstallSteps(origin: string, version: string = SKILL_VERSION): string {
  const base = skillOrigin(origin);
  const skill = `${base}/api/v1/skill`;
  const install = (dir: string) => `  mkdir -p ${dir}/scripts
  curl -fsS ${skill}/SKILL.md -o ${dir}/SKILL.md
  curl -fsS ${skill}/th -o ${dir}/scripts/th
  chmod +x ${dir}/scripts/th`;
  return `Taskhub skill: install steps for an AI
Skill version: ${version}
Site: ${base}

Taskhub is the owner's task tracker. Its skill is a folder named taskhub with two files:

  SKILL.md     the instructions: when to track work, and how
  scripts/th   a bash script that calls the Taskhub API at ${base}/api/v1 (needs bash and curl)

Fetch both from this site. No token is needed to fetch them:

  ${skill}/SKILL.md
  ${skill}/th

1. Save the two files

Claude Code:

${install("~/.claude/skills/taskhub")}

Codex:

${install("~/.codex/skills/taskhub")}

  Codex reads skills from $CODEX_HOME/skills (default ~/.codex/skills). If your version keeps skills
  somewhere else (some use ~/.agents/skills), save the same two files in a taskhub folder there.

Another tool with a skills folder: save the same two files as <skills folder>/taskhub/SKILL.md and
<skills folder>/taskhub/scripts/th, and make th executable.

An AI with no skill system: read ${skill}/SKILL.md and follow it as instructions for this chat. Save th
anywhere you can run it, make it executable (chmod +x th), and call it by its path.

Read each file after you download it, as you would read any script before you run it.

2. Credentials

th needs the agent token and a Space key. It looks for each in the environment first, then in the macOS Keychain:

  Agent token   TASKHUB_TOKEN   or the Keychain item taskhub-agent-token
  Space key     TASKHUB_KEY     or the Keychain item taskhub-space-<project>

<project> is the name of the git repo folder you are in, or personal outside a repo. The owner gives you the
values. If one is missing, ask the owner once. With a token and no Space key, make a Space with
th create-space <name> and tell the owner the key it prints.

Never write the token or a key into a file: not into SKILL.md, th, a shell profile, a project file or a commit.
Never print them either. Keep them in the environment of the session, or in the Keychain.

3. Check

  th GET /canvases

A JSON list, even an empty one, means the skill works. An error names what is missing. From then on, use the
skill for all tracking, as SKILL.md says.

4. Updates

  th version   prints the installed version and this site's, and says if an update exists
  th update    downloads both files again into the skill folder th runs from

The guide at ${base}/api/v1 also names the current skill version. You are reading the steps for version ${version}.
`;
}
