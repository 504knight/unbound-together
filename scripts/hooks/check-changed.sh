#!/usr/bin/env bash
# Claude Code Stop hook: lints and type-checks only what changed since HEAD.
# Exit 2 sends the errors back to the agent so it fixes them before finishing.
# On the agent's second try (stop_hook_active) it reports nothing and lets the session end,
# so a problem the agent can't fix never traps it.
ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
cd "$ROOT" || exit 0
active="$(python3 -I -c 'import json,sys
try: print(str(json.load(sys.stdin).get("stop_hook_active", False)).lower())
except Exception: print("false")' 2>/dev/null)"
[ "$active" = "true" ] && exit 0

changed="$( { git diff --name-only --diff-filter=d HEAD 2>/dev/null; git ls-files --others --exclude-standard 2>/dev/null; } | sort -u \
  | grep -v -E '^(apps/web/src/lib/net/gen/|apps/server/internal/pb/unbound/v1/|packages/mgba-wasm/)' )"
[ -n "$changed" ] || exit 0

out=""
add() { out+="$1"$'\n'; }

web="$(printf '%s\n' "$changed" | grep -E '^apps/web/.*\.(ts|js|svelte)$' | sed 's#^apps/web/##')"
if [ -n "$web" ] && [ -x apps/web/node_modules/.bin/eslint ]; then
  # shellcheck disable=SC2086
  r="$(cd apps/web && ./node_modules/.bin/eslint --no-warn-ignored $web 2>&1)" || add "eslint:"$'\n'"$r"
fi
if printf '%s\n' "$web" | grep -q -E '\.(ts|svelte)$' && [ -x apps/web/node_modules/.bin/svelte-check ]; then
  r="$(cd apps/web && ./node_modules/.bin/svelte-kit sync >/dev/null 2>&1; ./node_modules/.bin/svelte-check --tsconfig ./tsconfig.json --output human 2>&1)" \
    || add "svelte-check:"$'\n'"$(printf '%s\n' "$r" | grep -E 'Error|error' -A3)"
fi

gofiles="$(printf '%s\n' "$changed" | grep -E '^apps/server/.*\.go$')"
if [ -n "$gofiles" ] && command -v go >/dev/null; then
  # shellcheck disable=SC2086
  r="$(gofmt -l $gofiles)"; [ -z "$r" ] || add "gofmt (run gofmt -w):"$'\n'"$r"
  pkgs="$(printf '%s\n' "$gofiles" | sed 's#^apps/server/#./#; s#/[^/]*$##' | sort -u)"
  # shellcheck disable=SC2086
  r="$(cd apps/server && go vet $pkgs 2>&1)" || add "go vet:"$'\n'"$r"
fi

[ -z "$out" ] && exit 0
{
  echo "Checks failed on the files you changed. Fix these before finishing (CI runs the same checks):"
  printf '%s' "$out" | head -60
} >&2
exit 2
