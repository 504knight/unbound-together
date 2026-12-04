#!/usr/bin/env bash
# Fails unless packages/mgba-wasm/dist/BUILD_INFO.json lists exactly the patches in
# packages/mgba-wasm/patches/, in order, each with its current sha256. CI can't rebuild
# the emulator (Docker + emsdk), so this is how it notices a patch changed without a rebuild.
set -euo pipefail
PKG_DIR="${PKG_DIR:-$(cd "$(dirname "$0")/../../packages/mgba-wasm" && pwd)}"
python3 -I - "$PKG_DIR" <<'PY'
import hashlib, json, pathlib, sys
pkg = pathlib.Path(sys.argv[1])
want = [{"file": p.name, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
        for p in sorted((pkg / "patches").glob("*.patch"))]
got = json.loads((pkg / "dist" / "BUILD_INFO.json").read_text())["patches"]
if got != want:
    print("packages/mgba-wasm/dist is stale: rebuild with `pnpm --filter @unbound-together/mgba-wasm build`.")
    print("BUILD_INFO patches:", [p["file"] for p in got])
    print("patches/ now:      ", [p["file"] for p in want])
    for g, w in zip(got, want):
        if g != w:
            print("first difference:", g, "!=", w)
            break
    sys.exit(1)
print(f"mgba-wasm dist matches {len(want)} patches")
PY
