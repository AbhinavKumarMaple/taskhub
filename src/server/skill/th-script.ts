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
#   th update           download SKILL.md, th and stop-hook again from the site into this skill folder
#   th hook             print where the stop hook is and the one-time settings.json entry for it
#
# Canvas requests (what the owner asks from a canvas, with the elements they selected):
#   th requests         list the requests that wait for this Space
#   th request RQ-7     print one in full; its snapshot is saved to a temp file whose path is printed
#   th claim RQ-7       take it for 15 minutes and print it in full (each update renews the claim).
#                       HTTP 409 means a chat already has it, also when the name it prints is your own
#                       (another chat in this repo): take another request
#   th working RQ-7     say that you started; the claim then lasts an hour
#   th reply RQ-7 "text"        progress, or a question for the person who asked
#   th done RQ-7 "summary" ["changed element ids, comma-separated"] ["task refs, comma-separated"]
#   th decline RQ-7 "reason"    you will not do it
#   th release RQ-7     give it back so another chat can take it
#   th listen [--timeout seconds] [--interval seconds]
#                       wait for a request: asks every 30 seconds, prints the requests and exits 0 as
#                       soon as one waits. After the timeout (default 3000 seconds) it exits 0 with a
#                       line that says to start it again. Run it in the background.
# When th says the owner replied on a request you hold: th request RQ-7 prints the thread and marks
# it read. Answer with th reply, then carry on.
# When a request is closed, run th requests for what else waits, and if you were listening start
# th listen again in the background.
# The GET, POST, PATCH and DELETE calls and the request commands print one line to stderr when
# requests wait ("2 canvas requests waiting: th requests"). TASKHUB_QUIET=1 turns that line off.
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

# Replace SKILL.md, th and stop-hook in this skill folder with the site's copies. All three are downloaded
# and checked first, then moved into place, so a failed download changes nothing.
tmp_th=""; tmp_md=""; tmp_hook=""
update_skill() {
  local dir skill new
  safe_site update
  dir=$(cd "$(dirname "$0")" && pwd -P)
  case "$dir" in
    */skills/taskhub/scripts) ;;
    *)
      echo "th: this copy is in $dir, not in a skills/taskhub/scripts folder, so it was not replaced." >&2
      echo "Fetch the three files yourself (the steps: curl -s $API/skill):" >&2
      echo "  curl -fsS $API/skill/SKILL.md -o <skill folder>/SKILL.md" >&2
      echo "  curl -fsS $API/skill/th -o <skill folder>/scripts/th" >&2
      echo "  curl -fsS $API/skill/stop-hook -o <skill folder>/scripts/stop-hook" >&2
      echo "  chmod +x <skill folder>/scripts/th <skill folder>/scripts/stop-hook" >&2
      exit 1 ;;
  esac
  skill=$(dirname "$dir")
  # The trap comes first, so a temp file that was made is removed even when the next step fails.
  trap 'rm -f "$tmp_th" "$tmp_md" "$tmp_hook"' EXIT
  tmp_th=$(mktemp "$dir/.th.XXXXXX")
  tmp_md=$(mktemp "$skill/.SKILL.XXXXXX")
  tmp_hook=$(mktemp "$dir/.stop-hook.XXXXXX")
  curl -fsS --proto '=https,http' "$API/skill/th" -o "$tmp_th" || { echo "th: download failed: $API/skill/th" >&2; exit 1; }
  curl -fsS --proto '=https,http' "$API/skill/SKILL.md" -o "$tmp_md" || { echo "th: download failed: $API/skill/SKILL.md" >&2; exit 1; }
  curl -fsS --proto '=https,http' "$API/skill/stop-hook" -o "$tmp_hook" || { echo "th: download failed: $API/skill/stop-hook" >&2; exit 1; }
  if ! { head -n 1 "$tmp_th" | grep -q '^#!/bin/bash$' && grep -q '^TH_VERSION="' "$tmp_th" && bash -n "$tmp_th"; }; then
    echo "th: the script from $API/skill/th does not look right. Nothing was changed." >&2; exit 1
  fi
  if ! { head -n 1 "$tmp_md" | grep -q '^---$' && grep -q '^name: taskhub$' "$tmp_md"; }; then
    echo "th: the file from $API/skill/SKILL.md does not look right. Nothing was changed." >&2; exit 1
  fi
  if ! { head -n 1 "$tmp_hook" | grep -q '^#!/bin/bash$' && grep -q '^TASKHUB_HOOK_VERSION="' "$tmp_hook" && bash -n "$tmp_hook"; }; then
    echo "th: the script from $API/skill/stop-hook does not look right. Nothing was changed." >&2; exit 1
  fi
  chmod 755 "$tmp_th" "$tmp_hook"; chmod 644 "$tmp_md"
  mv -f "$tmp_md" "$skill/SKILL.md"
  mv -f "$tmp_hook" "$dir/stop-hook"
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
  hook)
    dir=$(cd "$(dirname "$0")" && pwd -P)
    if [[ ! -f "$dir/stop-hook" ]]; then echo "th: $dir/stop-hook is not there. Fetch it with: th update" >&2; exit 1; fi
    echo "$dir/stop-hook"
    echo "To have a chat handle canvas requests before it stops, add this once to ~/.claude/settings.json (merge it with what is there):"
    echo "{\\"hooks\\":{\\"Stop\\":[{\\"hooks\\":[{\\"type\\":\\"command\\",\\"command\\":\\"$dir/stop-hook\\",\\"timeout\\":5}]}]}}"
    exit 0 ;;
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

# ── Canvas requests ──────────────────────────────────────────────────────────

# A string as the inside of a JSON string, with its line breaks kept as \\n. Carriage returns and the
# other control characters are left out: JSON does not take them raw.
json_text() {
  printf '%s' "$1" | tr -d '\\000-\\010\\013-\\037' | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g' -e 's/	/\\\\t/g' \\
    | awk 'BEGIN { ORS = "" } NR > 1 { print "\\\\n" } { print }'
}

# "a, b" as the inside of a JSON list: "a","b".
json_list() {
  local IFS=, item out=""
  set -f
  for item in $1; do
    item=$(printf '%s' "$item" | sed 's/^ *//; s/ *$//')
    [[ -z "$item" ]] || out="$out\${out:+,}\\"$(json_text "$item")\\""
  done
  set +f
  printf '%s' "$out"
}

# The line about waiting requests, from the response headers in the file $1.
hdr=""
notice() {
  local n
  [[ -z "\${TASKHUB_QUIET:-}" && -s "$1" ]] || return 0
  n=$(tr -d '\\r' < "$1" | awk 'tolower($1) == "x-taskhub-requests:" { n = $2 } END { print n }')
  case "$n" in ''|*[!0-9]*|0) return 0 ;; esac
  if [[ "$n" == "1" ]]; then echo "th: 1 canvas request waiting: th requests" >&2
  else echo "th: $n canvas requests waiting: th requests" >&2
  fi
}

actor="\${TASKHUB_ACTOR:-claude:$project}"

# No call waits for ever: 10 seconds to connect, 60 for the whole answer.
limits=(--connect-timeout 10 --max-time 60)

# One call: request <METHOD> <path> [json body]. Prints the answer, then the line about waiting
# requests unless show_waiting is 0. A status of 400 or more ends th.
show_waiting=1
request() {
  local out code
  local a=(-sS "\${limits[@]}" -X "$1" "$API$2" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" -H "X-Actor: $actor" -w '\\n%{http_code}')
  [[ -z "\${3:-}" ]] || a+=(-H "Content-Type: application/json" --data-binary "$3")
  if [[ "$show_waiting" == "1" ]]; then
    hdr=$(mktemp "\${TMPDIR:-/tmp}/th-headers.XXXXXX" 2>/dev/null || true)
    trap 'rm -f "$hdr"' EXIT
    [[ -z "$hdr" ]] || a+=(-D "$hdr")
  fi
  out=$(curl "\${a[@]}") || { echo "th: the site could not be reached, or did not answer in 60 seconds. The call may or may not have been applied: read the request again before you repeat it." >&2; exit 1; }
  code="\${out##*$'\\n'}"; out="\${out%$'\\n'*}"
  # A text answer ends in a line break of its own.
  out="\${out%$'\\n'}"
  [[ -z "$out" ]] || printf '%s\\n' "$out"
  [[ "$code" -lt 400 ]] || { echo "th: HTTP $code" >&2; exit 1; }
}

# A request ref from the command line, in upper case. Anything that is not RQ-<number> ends th.
request_ref() {
  local r
  r=$(printf '%s' "\${1:-}" | tr '[:lower:]' '[:upper:]')
  if ! [[ "$r" =~ ^RQ-[0-9]+$ ]]; then echo "th: expected a request ref like RQ-7" >&2; exit 1; fi
  printf '%s' "$r"
}

# Saves the snapshot of a request to a new temp folder and prints its path. Says nothing when it has none.
save_snapshot() {
  local d f type ext
  d=$(mktemp -d "\${TMPDIR:-/tmp}/taskhub-request.XXXXXX" 2>/dev/null) || return 0
  f="$d/$1"
  if type=$(curl -sS -f "$API/requests/$1/snapshot" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" -o "$f" -w '%{content_type}' 2>/dev/null); then
    case "$type" in image/png*) ext=png ;; image/jpeg*) ext=jpg ;; image/webp*) ext=webp ;; *) ext=img ;; esac
    mv "$f" "$f.$ext"
    echo "Snapshot saved: $f.$ext"
  else
    rm -rf "$d"
  fi
}

case "\${1:-}" in
  requests)
    key=$(space_key); show_waiting=0
    request GET "/requests?format=text"
    exit 0 ;;
  request|claim)
    ref=$(request_ref "\${2:-}"); key=$(space_key)
    if [[ "$1" == "claim" ]]; then request POST "/requests/$ref/claim?format=text"; else request GET "/requests/$ref?format=text"; fi
    save_snapshot "$ref"
    [[ -z "$hdr" ]] || notice "$hdr"
    exit 0 ;;
  working|release)
    ref=$(request_ref "\${2:-}"); key=$(space_key)
    if [[ "$1" == "working" ]]; then request POST "/requests/$ref/status" '{"status":"working"}' >/dev/null; echo "$ref: working. Your claim now lasts an hour."
    else request POST "/requests/$ref/release" >/dev/null; echo "$ref: released."
    fi
    [[ -z "$hdr" ]] || notice "$hdr"
    exit 0 ;;
  reply)
    ref=$(request_ref "\${2:-}"); text="\${3:?th reply: missing the text}"; key=$(space_key)
    [[ "$text" == "-" ]] && text=$(cat)
    request POST "/requests/$ref/replies" "{\\"body\\":\\"$(json_text "$text")\\"}" >/dev/null
    echo "$ref: reply sent."
    [[ -z "$hdr" ]] || notice "$hdr"
    exit 0 ;;
  done)
    ref=$(request_ref "\${2:-}"); text="\${3:?th done: missing the summary of what changed}"; key=$(space_key)
    request POST "/requests/$ref/status" "{\\"status\\":\\"done\\",\\"summary\\":\\"$(json_text "$text")\\",\\"elements\\":[$(json_list "\${4:-}")],\\"tasks\\":[$(json_list "\${5:-}")]}" >/dev/null
    echo "$ref: done. See what else waits: th requests. If you were listening, start th listen again in the background."
    [[ -z "$hdr" ]] || notice "$hdr"
    exit 0 ;;
  decline)
    ref=$(request_ref "\${2:-}"); text="\${3:?th decline: missing the reason}"; key=$(space_key)
    request POST "/requests/$ref/status" "{\\"status\\":\\"declined\\",\\"reason\\":\\"$(json_text "$text")\\"}" >/dev/null
    echo "$ref: declined. See what else waits: th requests. If you were listening, start th listen again in the background."
    [[ -z "$hdr" ]] || notice "$hdr"
    exit 0 ;;
  listen)
    shift
    timeout=3000; interval=30
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --timeout|--interval)
          if [[ $# -lt 2 ]]; then echo "th listen: $1 needs a number of seconds." >&2; exit 1; fi
          if [[ "$1" == "--timeout" ]]; then timeout="$2"; else interval="$2"; fi
          shift 2 ;;
        *) echo "th listen: unknown option $1. Use --timeout <seconds> and --interval <seconds>." >&2; exit 1 ;;
      esac
    done
    case "$timeout" in ''|*[!0-9]*) echo "th listen: --timeout takes whole seconds." >&2; exit 1 ;; esac
    case "$interval" in ''|*[!0-9]*) echo "th listen: --interval takes whole seconds." >&2; exit 1 ;; esac
    # Base 10 by name: a leading zero ("08") would otherwise be read as octal and end th.
    timeout=$((10#$timeout)); interval=$((10#$interval))
    [[ "$interval" -ge 5 ]] || interval=5
    key=$(space_key)
    echo "th listen: waiting for canvas requests in '$project' for up to $timeout seconds." >&2
    start=$(date +%s); pause=$interval
    while :; do
      code=000; out=""
      if out=$(curl -sS --connect-timeout 10 --max-time 30 "$API/requests/listen" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" -H "X-Actor: $actor" -w '\\n%{http_code}' 2>/dev/null); then
        code="\${out##*$'\\n'}"; out="\${out%$'\\n'*}"
      fi
      case "$code" in
        200) printf '%s\\n' "\${out%$'\\n'}"; exit 0 ;;
        204) pause=$interval ;;
        401|403|404) echo "th listen: HTTP $code. Check the token, the Space key and the site. Not listening." >&2; exit 1 ;;
        # Anything else is an error: wait twice as long each time, up to five minutes, and never spin.
        *) pause=$(( pause * 2 )); [[ "$pause" -le 300 ]] || pause=300 ;;
      esac
      left=$(( timeout - ( $(date +%s) - start ) ))
      if [[ "$left" -le 0 ]]; then
        echo "th listen: no canvas request in $timeout seconds. Start it again in the background to keep listening: th listen"
        exit 0
      fi
      if [[ "$pause" -gt "$left" ]]; then sleep "$left"; else sleep "$pause"; fi
    done ;;
esac

method=$(printf '%s' "$1" | tr '[:lower:]' '[:upper:]'); path="\${2:?th: missing path, e.g. /tasks}"; body="\${3:-}"
[[ "$body" == "-" ]] && body=$(cat)
[[ "$path" == /* ]] || path="/$path"
key=$(space_key)
# The response headers go to a temp file, for the line about waiting requests. Without one, th works as before.
hdr=$(mktemp "\${TMPDIR:-/tmp}/th-headers.XXXXXX" 2>/dev/null || true)
trap 'rm -f "$hdr"' EXIT

args=(-sS "\${limits[@]}" -X "$method" "$API$path" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" -H "X-Actor: $actor"
      -w '\\n%{http_code}')
[[ -z "$hdr" ]] || args+=(-D "$hdr")
[[ -n "$body" ]] && args+=(-H "Content-Type: application/json" --data-binary "$body")

if [[ "$method" == "GET" && "$path" =~ /(attachments|assets)/[0-9]+ ]]; then
  curl -sS -f "$API$path" -H "Authorization: Bearer $token" -H "X-Space-Key: $key" || { echo "th: download failed" >&2; exit 1; }
  exit 0
fi
out=$(curl "\${args[@]}") || { echo "th: the site could not be reached, or did not answer in 60 seconds" >&2; exit 1; }
code="\${out##*$'\\n'}"; out="\${out%$'\\n'*}"
printf '%s\\n' "$out"
[[ -z "$hdr" ]] || notice "$hdr"
[[ "$code" -lt 400 ]] || { echo "th: HTTP $code" >&2; exit 1; }
`;
}
