#!/usr/bin/env bash
# Claude Code PostToolUse hook (Edit|Write|MultiEdit): formats the one file just edited.
# Never fails the tool call: formatting is best-effort, CI and the Stop hook do the checking.
ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
file="$(python3 -I -c 'import json,sys
d=json.load(sys.stdin)
print((d.get("tool_input") or {}).get("file_path") or (d.get("tool_response") or {}).get("filePath") or "")' 2>/dev/null)"
[ -n "$file" ] && [ -f "$file" ] || exit 0
case "$file" in "$ROOT"/*) rel="${file#"$ROOT"/}" ;; *) exit 0 ;; esac
case "$rel" in
  apps/web/src/lib/net/gen/* | apps/server/internal/pb/unbound/v1/* | packages/mgba-wasm/* | */node_modules/*) exit 0 ;;
esac
case "$rel" in
  *.go)
    command -v gofmt >/dev/null && gofmt -w "$file" ;;
  apps/web/*.ts | apps/web/*.js | apps/web/*.svelte | apps/web/*.json | apps/web/*.css | apps/web/*.html | apps/web/*.md)
    p="$ROOT/apps/web/node_modules/.bin/prettier"
    [ -x "$p" ] && (cd "$ROOT/apps/web" && "$p" --write --log-level warn "$file") ;;
esac
exit 0
