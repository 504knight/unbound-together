#!/usr/bin/env bash
# Pipe-tests the Claude Code hook scripts with sample payloads. Run: scripts/hooks/test-hooks.sh
# Needs apps/web/node_modules (pnpm install). Leaves no files behind.
set -u
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
H="$ROOT/scripts/hooks"
LIB="$ROOT/apps/web/src/lib"
export TMPDIR="$(mktemp -d)"
made=()
cleanup() { rm -f "${made[@]}"; rm -rf "$TMPDIR"; }
trap cleanup EXIT
fails=0
pass() { echo "ok   $1"; }
fail() { echo "FAIL $1"; fails=$((fails + 1)); }
mk() { made+=("$1"); printf '%b' "$2" > "$1"; }
edit() { printf '{"session_id":"%s","tool_name":"Edit","tool_input":{"file_path":"%s"}}' "$1" "$2" | "$H/format-file.sh"; }
stop() { printf '{"session_id":"%s","stop_hook_active":%s}' "$1" "${2:-false}" | "$H/check-changed.sh" 2> "$TMPDIR/err"; }

# 1. A type error in a file the agent edited is reported with its file name.
mk "$LIB/zz-hooktest-type.ts" 'export const n: number = "str";\n'
edit s1 "$LIB/zz-hooktest-type.ts"
stop s1; code=$?
[ $code = 2 ] && grep -q 'zz-hooktest-type.ts' "$TMPDIR/err" && pass "type error names its file" || { fail "type error names its file (exit $code)"; cat "$TMPDIR/err"; }
rm -f "$LIB/zz-hooktest-type.ts"

# 2. The user's own uncommitted work, which the agent never edited, is left alone.
mk "$LIB/zz-hooktest-wip.ts" 'export async function f() {\n\treturn 1;\n}\n'
stop s2; code=$?
[ $code = 0 ] && pass "unedited work in progress is not checked" || fail "unedited work in progress is not checked (exit $code)"

# 3. An edited file whose name has a space is checked and named.
mk "$LIB/zz hooktest space.ts" 'export async function g() {\n\treturn 1;\n}\n'
edit s3 "$LIB/zz hooktest space.ts"
stop s3; code=$?
[ $code = 2 ] && grep -q 'zz hooktest space.ts' "$TMPDIR/err" && grep -q 'require-await' "$TMPDIR/err" && pass "path with a space" || { fail "path with a space (exit $code)"; cat "$TMPDIR/err"; }

# 4. The loop guard lets the second stop through.
stop s3 true; code=$?
[ $code = 0 ] && pass "stop_hook_active exits 0" || fail "stop_hook_active exits 0 (exit $code)"

# 5. A session that edited nothing finishes at once.
stop s5; code=$?
[ $code = 0 ] && pass "no edits exits 0" || fail "no edits exits 0 (exit $code)"

# 6. The edit hook formats the file and leaves generated code alone.
mk "$LIB/zz-hooktest-fmt.ts" 'export   const   x = ( 1 )\n'
edit s6 "$LIB/zz-hooktest-fmt.ts"
[ "$(cat "$LIB/zz-hooktest-fmt.ts")" = 'export const x = 1;' ] && pass "edit hook formats" || fail "edit hook formats"
gen="$(find "$LIB/net/gen" -name '*.ts' | head -1)"; before="$(shasum "$gen")"
edit s6 "$gen"
[ "$(shasum "$gen")" = "$before" ] && pass "generated file untouched" || fail "generated file untouched"

[ $fails = 0 ] && echo "all hook tests passed" || { echo "$fails hook test(s) failed"; exit 1; }
