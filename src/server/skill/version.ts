/**
 * The version of the Taskhub skill this deployment serves: SKILL.md, the `th` script (`TH_VERSION`), the
 * stop hook (`TASKHUB_HOOK_VERSION`), the install steps at `GET /api/v1/skill` and the guide at
 * `GET /api/v1` all carry it. A date, so that a
 * later version sorts after an earlier one; `th version` compares them as text. Change it whenever
 * skill-md.ts, th-script.ts or stop-hook.ts changes. Letters, digits, dots and dashes only.
 */
export const SKILL_VERSION = "2026-12-27.2";
