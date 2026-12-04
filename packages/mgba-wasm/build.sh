#!/usr/bin/env bash
# Builds mgba-wasm from the pinned upstream submodule plus our patches.
# Output: dist/{mgba.js,mgba.wasm,mgba.d.ts,BUILD_INFO.json}. Needs Docker.
#   KEEP_SRC=1  keep the patched source tree (for writing new patches)
set -euo pipefail

PKG="$(cd "$(dirname "$0")" && pwd)"
VENDOR="$PKG/vendor/mgba"
UPSTREAM="https://github.com/thenick775/mgba.git"
COMMIT="$(git -C "$VENDOR" rev-parse HEAD)"
SRC="${SRC_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/mgba-src.XXXXXX")}"

cleanup() {
  local status=$?
  if [ "${KEEP_SRC:-0}" != 1 ]; then rm -rf "$SRC"; else echo "kept source: $SRC"; fi
  exit "$status"
}
trap cleanup EXIT

# Export a clean copy of the pin (no .git: a worktree's gitdir can't resolve inside the container).
git -C "$VENDOR" archive --format=tar "$COMMIT" | tar -x -C "$SRC"

patches_json="[]"
shopt -s nullglob
patches=("$PKG"/patches/*.patch)
count=${#patches[@]}
# "${patches[@]+...}" keeps bash 3.2 (macOS) happy with an empty array under set -u.
for p in ${patches[@]+"${patches[@]}"}; do
  echo "applying $(basename "$p")"
  (cd "$SRC" && git apply --whitespace=nowarn "$p")
done
if [ "$count" -gt 0 ]; then
  patches_json="$(for p in "${patches[@]}"; do
    printf '{"file":"%s","sha256":"%s"}\n' "$(basename "$p")" "$(shasum -a 256 "$p" | cut -d' ' -f1)"
  done | paste -sd, - | sed 's/^/[/; s/$/]/')"
fi

(cd "$SRC/src/platform/wasm/docker" && docker build -q -t local-mgba/wasm:2.0 .)
docker run --rm -t -v "$SRC":/home/mgba/src local-mgba/wasm:2.0

mkdir -p "$PKG/dist"
cp "$SRC"/build-wasm/wasm/{mgba.js,mgba.wasm,mgba.d.ts} "$PKG/dist/"
cat > "$PKG/dist/BUILD_INFO.json" <<JSON
{
  "upstream": "$UPSTREAM",
  "commit": "$COMMIT",
  "patches": $patches_json,
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
echo "built: $PKG/dist"
