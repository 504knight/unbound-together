#!/usr/bin/env bash
# Claude Code PostToolUse hook (Edit|Write|MultiEdit): formats the one file just edited and
# records it, so the Stop hook checks only what this session touched.
# Never fails the tool call: formatting is best-effort; the Stop hook and CI do the checking.
ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
{ IFS= read -r session; IFS= read -r file; } < <(python3 -I -c 'import json,re,sys
d=json.load(sys.stdin)
print(re.sub(r"[^A-Za-z0-9_-]", "", str(d.get("session_id") or "")))
print((d.get("tool_input") or {}).get("file_path") or (d.get("tool_response") or {}).get("filePath") or "")' 2>/dev/null)
[ -n "$file" ] && [ -f "$file" ] || exit 0
case "$file" in "$ROOT"/*) rel="${file#"$ROOT"/}" ;; *) exit 0 ;; esac
case "$rel" in
  apps/web/src/lib/net/gen/* | apps/server/internal/pb/unbound/v1/* | packages/mgba-wasm/* | */node_modules/*) exit 0 ;;
esac
if [ -n "$session" ]; then
  state="${TMPDIR:-/tmp}/unbound-together-hooks"
  mkdir -p "$state" && printf '%s\n' "$rel" >> "$state/$session.edited"
fi
case "$rel" in
  *.go)
    command -v gofmt >/dev/null && gofmt -w "$file" ;;
  apps/web/*.ts | apps/web/*.js | apps/web/*.svelte | apps/web/*.json | apps/web/*.css | apps/web/*.html | apps/web/*.md)
    p="$ROOT/apps/web/node_modules/.bin/prettier"
    [ -x "$p" ] && (cd "$ROOT/apps/web" && "$p" --write --log-level warn "$file") ;;
esac
exit 0
