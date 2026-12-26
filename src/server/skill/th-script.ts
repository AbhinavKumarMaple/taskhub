import { skillOrigin } from "./origin";
import { SKILL_VERSION } from "./version";

/**
 * The `th` script of the Taskhub skill, as served at `GET /api/v1/skill/th`: a bash helper that calls this
 * API. `origin` becomes its default site (`TASKHUB_URL` overrides it) and `version` its `TH_VERSION`.
 * Holds no secrets. Must stay runnable by bash 3.2 (macOS); tests/api/skill.test.ts runs `bash -n` on it.
 *
 * This is bash inside a template literal, so three things are escaped: a backslash is written twice,
 * a backtick as \` and bash's `${` as `\${`.
 */
export function buildThScript(origin: string, version: string = SKILL_VERSION): string {
  const base = skillOrigin(origin);
  return `#!/bin/bash
# th — call the Taskhub REST API. Token and Space key come from TASKHUB_TOKEN / TASKHUB_KEY, or the macOS Keychain.
#
#   th GET  /tasks?type=feature            (path is relative to /api/v1)
#   th POST /tasks '{"title":"…","type":"feature"}'
#   th PATCH /tasks/T-12 '{"status":"In Progress"}'
#   echo '{"body":"…"}' | th POST /tasks/T-12/comments -
#   th upload T-12 shot.png "caption"   attach a screenshot (only when a picture explains it better)
#   th GET /tasks/T-12/attachments/3 > shot.png              read one back
#   th upload CV-3 after.webp           add an image to a canvas (optional third argument: a file name)
#   th GET /canvases/CV-3/assets/92 > after.webp             read one back
#   th guide            print the API guide (rules + every endpoint)
#   th key              print this project's Space key (to share with another chat)
#   th --space <name> … use another project's Space instead of the current repo's
#   th create-space <name>   make a Space and print its key (for machines without a Keychain)
#   th version          print this copy's version and the site's, and say if an update exists
#   th update           download SKILL.md and th again from the site into this skill folder
#
# Project = the git repo folder name of the current directory (no repo → "personal").
# Keychain items: taskhub-agent-token, taskhub-space-<project>. A missing Space is created on first use.
# TASKHUB_URL points th at another Taskhub site. guide, version and update need no token.
# version and update read an https site only (http is fine for localhost).
set -euo pipefail

TH_VERSION="${version}"
BASE="\${TASKHUB_URL:-${base}}"
BASE="\${BASE%/}"
API="$BASE/api/v1"

project=""
if [[ "\${1:-}" == "--space" ]]; then project="\${2:?th: --space needs a name}"; shift 2; fi
if [[ -z "$project" ]]; then
  top=$(git rev-parse --show-toplevel 2>/dev/null || true)
  project=$(basename "\${top:-personal}" | tr '[:upper:]' '[:lower:]')
fi

# version and update fetch a script that later runs with the agent token, so they take it from an
# https site only. Plain http is accepted for this machine alone.
safe_site() {
  case "$BASE" in
    https://*) ;;
    http://localhost|http://localhost[:/]*|http://127.0.0.1|http://127.0.0.1[:/]*|http://\\[::1\\]|http://\\[::1\\][:/]*) ;;
    *) echo "th: $1 needs an https site, and $BASE is not one. Nothing was changed." >&2; exit 1 ;;
  esac
}

# The version of the th script the site serves, or nothing when it cannot be read.
site_version() {
  local v
  v=$(curl -fsS --proto '=https,http' "$API/skill/th" 2>/dev/null | sed -n 's/^TH_VERSION="\\([0-9A-Za-z._-]*\\)"$/\\1/p' || true)
  printf '%s' "\${v%%$'\\n'*}"
}

# Replace SKILL.md and th in this skill folder with the site's copies. Both are downloaded and checked
# first, then moved into place, so a failed download changes nothing.
tmp_th=""; tmp_md=""
update_skill() {
  local dir skill new
  safe_site update
  dir=$(cd "$(dirname "$0")" && pwd -P)
  case "$dir" in
    */skills/taskhub/scripts) ;;
    *)
      echo "th: this copy is in $dir, not in a skills/taskhub/scripts folder, so it was not replaced." >&2
      echo "Fetch the two files yourself (the steps: curl -s $API/skill):" >&2
      echo "  curl -fsS $API/skill/SKILL.md -o <skill folder>/SKILL.md" >&2
      echo "  curl -fsS $API/skill/th -o <skill folder>/scripts/th" >&2
      echo "  chmod +x <skill folder>/scripts/th" >&2
      exit 1 ;;
  esac
  skill=$(dirname "$dir")
  # The trap comes first, so a temp file that was made is removed even when the next step fails.
  trap 'rm -f "$tmp_th" "$tmp_md"' EXIT
  tmp_th=$(mktemp "$dir/.th.XXXXXX")
  tmp_md=$(mktemp "$skill/.SKILL.XXXXXX")
  curl -fsS --proto '=https,http' "$API/skill/th" -o "$tmp_th" || { echo "th: download failed: $API/skill/th" >&2; exit 1; }
  curl -fsS --proto '=https,http' "$API/skill/SKILL.md" -o "$tmp_md" || { echo "th: download failed: $API/skill/SKILL.md" >&2; exit 1; }
  if ! { head -n 1 "$tmp_th" | grep -q '^#!/bin/bash$' && grep -q '^TH_VERSION="' "$tmp_th" && bash -n "$tmp_th"; }; then
    echo "th: the script from $API/skill/th does not look right. Nothing was changed." >&2; exit 1
  fi
  if ! { head -n 1 "$tmp_md" | grep -q '^---$' && grep -q '^name: taskhub$' "$tmp_md"; }; then
    echo "th: the file from $API/skill/SKILL.md does not look right. Nothing was changed." >&2; exit 1
  fi
  chmod 755 "$tmp_th"; chmod 644 "$tmp_md"
  mv -f "$tmp_md" "$skill/SKILL.md"
  mv -f "$tmp_th" "$dir/th"
  new=$(sed -n 's/^TH_VERSION="\\(.*\\)"$/\\1/p' "$dir/th")
  echo "th: $skill now has version \${new%%$'\\n'*} (was $TH_VERSION)."
}

# The calls that need no token.
case "\${1:-}" in
  ""|-h|--help) awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"; exit 0 ;;
  guide) curl -sS "$API"; exit 0 ;;
  version)
    echo "th $TH_VERSION"
    safe_site version
    remote=$(site_version)
    if [[ -z "$remote" ]]; then echo "th: could not read the version at $API/skill/th" >&2; exit 1; fi
    echo "$BASE has $remote"
    if [[ "$remote" == "$TH_VERSION" ]]; then echo "Up to date."
    elif [[ "$remote" > "$TH_VERSION" ]]; then echo "An update exists. Install it with: th update"
    else echo "This copy is newer than the site's."
    fi
    exit 0 ;;
  update) update_skill; exit 0 ;;
esac

have_keychain() { command -v security >/dev/null 2>&1; }

# Token: $TASKHUB_TOKEN first, then the macOS Keychain.
token="\${TASKHUB_TOKEN:-}"
if [[ -z "$token" ]] && have_keychain; then
  token=$(security find-generic-password -s taskhub-agent-token -w 2>/dev/null || true)
fi
if [[ -z "$token" ]]; then
  echo "th: no agent token. Set TASKHUB_TOKEN in the environment, or on macOS add it to the Keychain:" >&2
  echo "  security add-generic-password -a \\"\\$USER\\" -s taskhub-agent-token -w '<AGENT_TOKEN>'" >&2
  exit 2
fi

# Space key: $TASKHUB_KEY first, then the Keychain item of this project. On macOS a missing Space is created
# and its key saved in the Keychain. Elsewhere, create one with "th create-space <name>" and export the key.
space_key() {
  if [[ -n "\${TASKHUB_KEY:-}" ]]; then echo "$TASKHUB_KEY"; return; fi
  if ! have_keychain; then
    echo "th: no Space key. Set TASKHUB_KEY, or make a Space with: th create-space $project" >&2
    exit 2
  fi
  local k
  if k=$(security find-generic-password -s "taskhub-space-$project" -w 2>/dev/null); then echo "$k"; return; fi
  k=$(create_space "$project")
  security add-generic-password -U -a "$USER" -s "taskhub-space-$project" -l "Taskhub Space key: $project" -w "$k"
  echo "th: created Space '$project' and saved its key in the Keychain." >&2
  echo "$k"
}

# A string as the inside of a JSON string: backslashes and double quotes escaped, line breaks and tabs as
# spaces, and the other control characters, which JSON does not take raw, left out.
json_escape() { printf '%s' "$1" | tr '\\n\\r\\t' '   ' | tr -d '\\000-\\037' | sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g'; }

create_space() {
  local name res k
  name=$(json_escape "$1")
  res=$(curl -sS -X POST "$API/spaces" -H "Authorization: Bearer $token" -H "Content-Type: application/json" \\
    -d "{\\"name\\":\\"$name\\",\\"description\\":\\"Work in the $name repo.\\"}")
  k=$(printf '%s' "$res" | sed -n 's/.*"key":"\\(sk_[a-z0-9]*\\)".*/\\1/p')
  if [[ -z "$k" ]]; then echo "th: could not create Space '$1': $res" >&2; exit 1; fi
  echo "$k"
}

case "\${1:-}" in
  key) space_key; exit 0 ;;
  create-space) create_space "\${2:-$project}"; exit 0 ;;
  upload)
    ref="\${2:?th upload: missing task or canvas ref}"; file="\${3:?th upload: missing image file}"; caption="\${4:-}"
    key=$(space_key)
    if [[ "$ref" =~ ^[Cc][Vv]-[0-9]+$ ]]; then
      form=(-F "file=@$file"); [[ -n "$caption" ]] && form+=(--form-string "filename=$caption")
      out=$(curl -sS -X POST "$API/canvases/$ref/assets" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" \\
        -H "X-Actor: \${TASKHUB_ACTOR:-claude:$project}" "\${form[@]}" -w '\\n%{http_code}')
    else
      out=$(curl -sS -X POST "$API/tasks/$ref/attachments" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" \\
        -H "X-Actor: \${TASKHUB_ACTOR:-claude:$project}" -F "file=@$file" -F "caption=$caption" -w '\\n%{http_code}')
    fi
    code="\${out##*$'\\n'}"; printf '%s\\n' "\${out%$'\\n'*}"
    [[ "$code" -lt 400 ]] || { echo "th: HTTP $code" >&2; exit 1; }
    exit 0 ;;
esac

method=$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]'); path="\${2:?th: missing path, e.g. /tasks}"; body="\${3:-}"
[[ "$body" == "-" ]] && body=$(cat)
[[ "$path" == /* ]] || path="/$path"
key=$(space_key)
actor="\${TASKHUB_ACTOR:-claude:$project}"

args=(-sS -X "$method" "$API$path" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" -H "X-Actor: $actor"
      -w '\\n%{http_code}')
[[ -n "$body" ]] && args+=(-H "Content-Type: application/json" --data-binary "$body")

if [[ "$method" == "GET" && "$path" =~ /(attachments|assets)/[0-9]+ ]]; then
  curl -sS -f "$API$path" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" || { echo "th: download failed" >&2; exit 1; }
  exit 0
fi
out=$(curl "\${args[@]}")
code="\${out##*$'\\n'}"; out="\${out%$'\\n'*}"
printf '%s\\n' "$out"
[[ "$code" -lt 400 ]] || { echo "th: HTTP $code" >&2; exit 1; }
`;
}
