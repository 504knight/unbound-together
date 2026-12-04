# @unbound-together/mgba-wasm

mGBA compiled to WebAssembly, built from [thenick775/mgba](https://github.com/thenick775/mgba) (the source of npm `@thenick775/mgba-wasm@2.6.0`) plus our patches.

- `vendor/mgba`: git submodule pinned to upstream commit `c0d196432c4437ff06827dccd1a785de2afab5b8`. Never edit it directly.
- `patches/*.patch`: our changes, applied in name order at build time.
- `dist/`: committed build output. `BUILD_INFO.json` records the upstream commit and the SHA-256 of every patch used.

## Rebuild

Needs Docker. From the repo root:

```sh
git submodule update --init packages/mgba-wasm/vendor/mgba
packages/mgba-wasm/build.sh
```

To write a new patch, run with `KEEP_SRC=1`, edit the printed source tree, then `git diff --no-index` (or `diff -ru`) the changed files against the submodule into `patches/NNNN-name.patch`.

## License

mGBA is licensed under the [Mozilla Public License 2.0](https://mozilla.org/MPL/2.0/). Our patches modify MPL-covered files and are distributed under MPL-2.0 too. Anyone who receives the built emulator from us can get the corresponding source (this package: submodule pin + patches).
