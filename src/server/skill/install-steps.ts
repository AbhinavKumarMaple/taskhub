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
  curl -fsS ${skill}/stop-hook -o ${dir}/scripts/stop-hook
  chmod +x ${dir}/scripts/th ${dir}/scripts/stop-hook`;
  return `Taskhub skill: install steps for an AI
Skill version: ${version}
Site: ${base}

Taskhub is the owner's task tracker. Its skill is a folder named taskhub with three files:

  SKILL.md            the instructions: when to track work, and how
  scripts/th          a bash script that calls the Taskhub API at ${base}/api/v1 (needs bash and curl)
  scripts/stop-hook   a bash script for Claude Code's Stop hook (optional, see step 5)

Fetch them from this site. No token is needed to fetch them:

  ${skill}/SKILL.md
  ${skill}/th
  ${skill}/stop-hook

1. Save the three files

Claude Code:

${install("~/.claude/skills/taskhub")}

Codex:

${install("~/.codex/skills/taskhub")}

  Codex reads skills from $CODEX_HOME/skills (default ~/.codex/skills). If your version keeps skills
  somewhere else (some use ~/.agents/skills), save the same three files in a taskhub folder there.

Another tool with a skills folder: save the same files as <skills folder>/taskhub/SKILL.md,
<skills folder>/taskhub/scripts/th and <skills folder>/taskhub/scripts/stop-hook, and make the two scripts executable.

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
  th update    downloads the three files again into the skill folder th runs from

Coming from a version before 2026-12-27, run th update twice: the first run brings the new th, and the
second brings scripts/stop-hook, which the old th did not fetch.

5. Canvas requests (optional)

The owner can send a request from a canvas, with the elements they selected. th tells you when one waits
(a line on stderr), th listen waits for one, and SKILL.md says how to handle one. A chat that runs th listen
asks the site every 30 seconds, which keeps its database awake: the stop hook alone costs nothing while idle.

scripts/stop-hook makes a Claude Code chat handle a waiting request before it stops. Do NOT add it to any
settings file yourself. Give the owner this line to add once to ~/.claude/settings.json, with the real path:

  th hook      prints the path and the entry:
  {"hooks":{"Stop":[{"hooks":[{"type":"command","command":"<absolute path>/skills/taskhub/scripts/stop-hook","timeout":5}]}]}}

The guide at ${base}/api/v1 also names the current skill version. You are reading the steps for version ${version}.
`;
}
