#!/usr/bin/env bash
# Regenerates the protobuf code and fails if the committed copy differs.
set -euo pipefail
cd "$(dirname "$0")/../.."
pnpm --filter @unbound/protocol gen >/dev/null
dirs=(apps/web/src/lib/net/gen apps/server/internal/pb/unbound/v1)
if [ -n "$(git status --porcelain -- "${dirs[@]}")" ]; then
  echo "Generated protobuf code is out of date. Run: pnpm --filter @unbound/protocol gen"
  git status --porcelain -- "${dirs[@]}"
  git diff --stat -- "${dirs[@]}"
  exit 1
fi
echo "generated protobuf code is up to date"
