#!/usr/bin/env bash
# Claude Code Stop hook: lints and type-checks the files this session edited (format-file.sh
# records them), whether or not they are committed. Files the agent never touched, such as
# the user's own work in progress, are left alone.
# Exit 2 sends the errors back to the agent so it fixes them before finishing. On the agent's
# second try (stop_hook_active) it lets the session end, so an unfixable problem never traps it.
ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$ROOT" || exit 0
{ IFS= read -r session; IFS= read -r active; } < <(python3 -I -c 'import json,re,sys
try: d=json.load(sys.stdin)
except Exception: d={}
print(re.sub(r"[^A-Za-z0-9_-]", "", str(d.get("session_id") or "")))
print(str(d.get("stop_hook_active", False)).lower())' 2>/dev/null)
[ -n "$session" ] || exit 0
list="${TMPDIR:-/tmp}/unbound-together-hooks/$session.edited"
[ -f "$list" ] || exit 0
# Giving up, or about to pass: either way the next turn starts from a clean list.
if [ "$active" = "true" ]; then rm -f "$list"; exit 0; fi

web=() gofiles=()
while IFS= read -r f; do
  [ -f "$f" ] || continue
  case "$f" in
    apps/web/*.ts | apps/web/*.js | apps/web/*.svelte) web+=("${f#apps/web/}") ;;
    apps/server/*.go) gofiles+=("$f") ;;
  esac
done < <(sort -u "$list")

out=""
add() { out+="$1"$'\n'; }
bin=apps/web/node_modules/.bin

if [ ${#web[@]} -gt 0 ] && [ -x "$bin/eslint" ]; then
  r="$(cd apps/web && ./node_modules/.bin/eslint --no-warn-ignored -- "${web[@]}" 2>&1)" || add "eslint:"$'\n'"$r"
fi
if [ ${#web[@]} -gt 0 ] && printf '%s\n' "${web[@]}" | grep -q -E '\.(ts|svelte)$' && [ -x "$bin/svelte-check" ]; then
  # Type errors are project-wide: an edit here can break a caller in a file the agent never opened.
  r="$(cd apps/web && ./node_modules/.bin/svelte-kit sync >/dev/null 2>&1; ./node_modules/.bin/svelte-check --tsconfig ./tsconfig.json --output machine 2>&1)" \
    || add "svelte-check (file line:column message):"$'\n'"$(printf '%s\n' "$r" | grep ' ERROR ' | sed 's/^[0-9]* ERROR //')"
fi

if [ ${#gofiles[@]} -gt 0 ] && command -v go >/dev/null; then
  r="$(gofmt -l -- "${gofiles[@]}")"; [ -z "$r" ] || add "gofmt (run gofmt -w):"$'\n'"$r"
  pkgs=()
  while IFS= read -r p; do pkgs+=("$p"); done < <(printf '%s\n' "${gofiles[@]}" | sed 's#^apps/server/#./#; s#/[^/]*$##' | sort -u)
  r="$(cd apps/server && go vet "${pkgs[@]}" 2>&1)" || add "go vet:"$'\n'"$r"
fi

if [ -z "$out" ]; then rm -f "$list"; exit 0; fi
{
  echo "Checks failed on files you edited this session. Fix these before finishing (CI runs the same checks):"
  printf '%s' "$out" | head -60
} >&2
exit 2
