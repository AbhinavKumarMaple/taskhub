import { skillOrigin } from "./origin";
import { SKILL_VERSION } from "./version";

/**
 * The stop hook of the Taskhub skill, as served at `GET /api/v1/skill/stop-hook`: a bash script that
 * Claude Code runs when a chat is about to stop (docs/canvas/SPEC.md 15.5). When a canvas request
 * waits for the Space of the current repo it prints the decision that makes the chat handle it, and
 * in every other case it prints nothing and exits 0. Holds no secrets. Must stay runnable by bash 3.2.
 *
 * Nothing installs it: `th hook` prints the one settings.json entry the owner adds by hand.
 *
 * This is bash inside a template literal, so three things are escaped: a backslash is written twice,
 * a backtick as \` and bash's `${` as `\${`.
 */
export function buildStopHook(origin: string, version: string = SKILL_VERSION): string {
  const base = skillOrigin(origin);
  return `#!/bin/bash
# Taskhub stop hook for Claude Code. It runs when a chat is about to stop. If a canvas request waits
# for the Space of the current repo, it prints {"decision":"block","reason":"..."} so the chat reads
# the request and handles it before it stops. Otherwise it prints nothing. It always exits 0.
#
# It is quiet on every error, asks the site once with a 2 second limit, and never asks twice in a
# row: when Claude Code says the chat is already going on because of a stop hook, it does nothing.
# After it printed a request it tells the site so, in the background, and the site then keeps that
# request out of the hook for 10 minutes. An answer that came too late was never printed, so it is
# offered again at the next stop.
#
# Install once, by hand, in ~/.claude/settings.json (th hook prints this with the real path):
#   {"hooks":{"Stop":[{"hooks":[{"type":"command","command":"<absolute path to this file>","timeout":5}]}]}}
#
# Token and Space key come from TASKHUB_TOKEN / TASKHUB_KEY, or the macOS Keychain items
# taskhub-agent-token and taskhub-space-<project>, as for th. It never creates a Space.

TASKHUB_HOOK_VERSION="${version}"
BASE="\${TASKHUB_URL:-${base}}"
BASE="\${BASE%/}"

# The hook's input from Claude Code, as JSON on stdin.
input=$(cat 2>/dev/null || true)
flat=$(printf '%s' "$input" | tr -d ' \\t\\r\\n')
case "$flat" in *'"stop_hook_active":true'*) exit 0 ;; esac

# The token goes to an https site only. Plain http is accepted for this machine alone.
case "$BASE" in
  https://*) ;;
  http://localhost|http://localhost[:/]*|http://127.0.0.1|http://127.0.0.1[:/]*|http://\\[::1\\]|http://\\[::1\\][:/]*) ;;
  *) exit 0 ;;
esac

command -v curl >/dev/null 2>&1 || exit 0

# The project is the git repo folder of the chat's working directory, as for th.
cwd=$(printf '%s' "$input" | sed -n 's/.*"cwd"[[:space:]]*:[[:space:]]*"\\([^"\\\\]*\\)".*/\\1/p' | head -n 1)
if [[ -n "$cwd" && -d "$cwd" ]]; then cd "$cwd" 2>/dev/null || exit 0; fi
top=$(git rev-parse --show-toplevel 2>/dev/null || true)
project=$(basename "\${top:-personal}" | tr '[:upper:]' '[:lower:]')

have_keychain() { command -v security >/dev/null 2>&1; }

token="\${TASKHUB_TOKEN:-}"
if [[ -z "$token" ]] && have_keychain; then
  token=$(security find-generic-password -s taskhub-agent-token -w 2>/dev/null || true)
fi
[[ -n "$token" ]] || exit 0

key="\${TASKHUB_KEY:-}"
if [[ -z "$key" ]] && have_keychain; then
  key=$(security find-generic-password -s "taskhub-space-$project" -w 2>/dev/null || true)
fi
[[ -n "$key" ]] || exit 0

actor="\${TASKHUB_ACTOR:-claude:$project}"
out=$(curl -sS --max-time 2 -X POST "$BASE/api/v1/requests/hook" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" \\
  -H "X-Actor: $actor" -H "Content-Length: 0" -w '\\n%{http_code}' 2>/dev/null) || exit 0
code="\${out##*$'\\n'}"
body="\${out%$'\\n'*}"
[[ "$code" == "200" ]] || exit 0

# Only the one shape the site sends is passed on.
case "$body" in
  '{"decision":"block","reason":"'*'"}') printf '%s\\n' "$body" ;;
  *) exit 0 ;;
esac

# The decision is printed. Tell the site, so that it does not offer this request again for a while.
# The ref is in the head of the reason, which the site writes before any text of a person. This runs
# in the background with nothing attached to it, so the hook ends now whatever becomes of it.
ref=$(printf '%s' "$body" | sed -n 's/^{"decision":"block","reason":"Taskhub request \\(RQ-[0-9][0-9]*\\): .*/\\1/p' | head -n 1)
if [[ -n "$ref" ]]; then
  ( curl -sS --max-time 2 -X POST "$BASE/api/v1/requests/hook?ack=$ref" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" \\
      -H "X-Actor: $actor" -H "Content-Length: 0" >/dev/null 2>&1 </dev/null & ) >/dev/null 2>&1
fi
exit 0
`;
}
