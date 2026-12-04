# Phase 2A: Emulator Hooks + Address Verification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the app memory read/write, exact per-frame input, deterministic frame stepping, and save-state bytes on the real Unbound ROM. Then use them to verify, with evidence, the memory addresses the battle spike (Plan C) needs.

**Architecture:**
- **Build:** pin thenick775/mgba at the commit behind npm `@thenick775/mgba-wasm@2.6.0` as a git submodule. Apply our own `.patch` files and build with upstream's Docker image. The result is committed as a workspace package that replaces the npm dependency.
- **Verification:** candidate addresses come from CFRU's `BPRE.ld`. Each becomes `verified` only after runtime checks on the user's own save-state fixtures, plus a static reference check in the ROM.
- **Determinism:** the run ends with a replay test, because the Plan C lockstep depends on it.

**Tech Stack:** mGBA C (MPL-2.0) + Emscripten via the `local-mgba/wasm:2.0` Docker image, TypeScript/SvelteKit 3, Vitest, REA + Ghidra 12.2.

**Spec:** `docs/architecture/implementation-roadmap.md` (Phase 2 items 1, 2, and the determinism groundwork for item 5); `docs/research/technical-feasibility.md`.

## Global Constraints

- Never commit ROMs, BIOS, saves, or save states. Fixtures live in `~/.unbound-fixtures/` (outside the repo) and are served only by the loopback dev middleware.
- "Do not claim a memory address, battle mechanic, or protocol behavior is confirmed unless you have evidence." A symbol is `verified` only when it has at least one runtime check **and** one static check recorded in `docs/research/address-verification.md`.
- Upstream pin: `https://github.com/thenick775/mgba.git` @ `c0d196432c4437ff06827dccd1a785de2afab5b8` (`npm view @thenick775/mgba-wasm@2.6.0 gitHead`).
- Patch files carry the MPL-2.0 header; the built artifacts and patches stay in this repo.
- Exported C functions use the `ut` prefix. TS imports use `#lib/...ts`.
- Stepped mode is **off** by default and is forced off by `start()`. Normal play must behave exactly as in Phase 1.
- Ask the owner before any change that alters product requirements.

## Review Focus

1. **Reads while the core thread runs:** every read or write must interrupt the core thread. A torn read must never become "evidence". Owned by Task 2 (the read is wrapped in interrupt/continue; verified by repeated-read equality).
2. **`stepFrames` called again while stepping, or outside stepped mode:** this should reject with a clear error, never deadlock or silently run free. Owned by Task 3.
3. **Pokémon storage layout is unknown.** CFRU's `struct Pokemon` (`include/pokemon.h:302`) shows species unencrypted at a fixed offset, where vanilla FireRed encrypts and checksums. The decoder must report *which* layout matched, and fail when neither does. Owned by Task 5.
4. **Save blocks can move.** Follow `gSaveBlock1/2` pointers on every read and never cache the target. Owned by Task 6 (the check re-reads the pointer after a warp in the fixture).
5. **Phase 1 regression:** with the new build, autosave callbacks, touch input, and iPhone speed must be unchanged. Owned by Task 1 (boot and save check) and Task 9 (iPhone pass).

---

## File Structure

| Path | Responsibility |
|---|---|
| `packages/mgba-wasm/vendor/mgba` | git submodule, pinned upstream (never edited directly) |
| `packages/mgba-wasm/patches/*.patch` | our C/JS changes, applied at build time |
| `packages/mgba-wasm/build.sh` | apply patches to a temp worktree, build in Docker, copy `dist/`, write `BUILD_INFO.json` |
| `packages/mgba-wasm/dist/` | committed build output: `mgba.js`, `mgba.wasm`, `mgba.d.ts`, `BUILD_INFO.json` |
| `apps/web/src/lib/emulator/types.ts` | add `EmulatorDebug` |
| `apps/web/src/lib/emulator/keys.ts` | `keysToMask` |
| `apps/web/src/lib/emulator/mgba.ts` | implement `EmulatorDebug` |
| `apps/web/src/lib/game/pokemon.ts` | party mon decoding (two layouts) |
| `apps/web/src/lib/game/main-struct.ts` | `gMain` decoding |
| `apps/web/src/lib/game/symbols.ts` | candidate registry + verification status |
| `apps/web/src/lib/game/checks.ts` | pure runtime checks over memory snapshots |
| `apps/web/src/lib/game/literals.ts` | ROM literal-pool reference scan (static fallback) |
| `apps/web/src/lib/game/replay.ts` | input scripts + memory hashing |
| `apps/web/src/routes/dev/probe/+page.svelte` | dev-only probe UI: load fixture, run checks, export states, run replay |
| `docs/research/address-verification.md` | evidence table (committed) |

## Prerequisites (owner)

- Quit Claude Code and relaunch it from a new terminal, so the REA server starts with Ghidra configured.
- Docker Desktop running.
- Task 4 needs two save states from your own play (see Task 4).

---

### Task 1: Reproducible unpatched build replaces the npm package

**Files:**
- Create: `packages/mgba-wasm/package.json` (`"name": "@unbound-together/mgba-wasm"`, `"main": "./dist/mgba.js"`, `"types": "./dist/mgba.d.ts"`), `packages/mgba-wasm/build.sh`, `packages/mgba-wasm/README.md` (provenance + MPL note), `.gitmodules`
- Modify: `apps/web/package.json` (drop `@thenick775/mgba-wasm`, add `"@unbound-together/mgba-wasm": "workspace:*"`), `apps/web/src/lib/emulator/mgba.ts` (import path), `apps/web/vite.config.ts` (`optimizeDeps.exclude`)

**Interfaces:**
- Produces: `packages/mgba-wasm/dist/BUILD_INFO.json` = `{ "upstream": "https://github.com/thenick775/mgba.git", "commit": "c0d196432c4437ff06827dccd1a785de2afab5b8", "patches": [{ "file": string, "sha256": string }], "builtAt": string }`

- [ ] **Step 1:** `git submodule add https://github.com/thenick775/mgba.git packages/mgba-wasm/vendor/mgba`, then check out `c0d19643` in it and commit the pin.
- [ ] **Step 2:** Write `build.sh` (bash, `set -euo pipefail`). It should:
  1. Create a temp `git worktree` of the submodule at the pin and `git apply` each `patches/*.patch` in name order. Zero patches is allowed.
  2. Run `npm run build:image` and `npm run build` from `src/platform/wasm` in the worktree.
  3. Copy `build-wasm/wasm/{mgba.js,mgba.wasm,mgba.d.ts}` to `dist/` and write `BUILD_INFO.json`.
  4. Remove the worktree. The submodule working tree is never modified.
- [ ] **Step 3:** Run `PATH="/Applications/Docker.app/Contents/Resources/bin:$PATH" packages/mgba-wasm/build.sh`. Expected: `dist/` holds the 3 files and `BUILD_INFO.json` with `"patches": []`.
- [ ] **Step 4:** Run `diff packages/mgba-wasm/dist/mgba.d.ts apps/web/node_modules/@thenick775/mgba-wasm/dist/mgba.d.ts`. Expected: no output, meaning the same API as npm 2.6.0.
- [ ] **Step 5:** Switch the app to the workspace package, `pnpm install`, then `pnpm test && pnpm check`. Expected: 20 passed, 0 errors.
- [ ] **Step 6:** Run `UT_ROM_PATH=… pnpm dev` in Chrome, then `await __utDevBoot()`. Expected: title screen, `crossOriginIsolated === true`, no console errors.
- [ ] **Step 7:** Commit: `build(mgba): build mgba-wasm from pinned upstream source`.

### Task 2: Memory read/write (patch 0001)

**Files:**
- Create: `packages/mgba-wasm/patches/0001-ut-memory-access.patch` (touches `src/platform/wasm/main.c`, `pre.js`, `mgba.d.ts`, and `CMakeLists.txt` if `_malloc`/`_free` need exporting)
- Modify: `apps/web/src/lib/emulator/types.ts`, `apps/web/src/lib/emulator/mgba.ts`

**Interfaces:**
- C: `EMSCRIPTEN_KEEPALIVE uint32_t utReadBlock(uint32_t address, uint32_t length, uint8_t* out)` and `EMSCRIPTEN_KEEPALIVE uint32_t utWriteBlock(uint32_t address, uint32_t length, const uint8_t* in)`. Both wrap the copy in `mCoreThreadInterrupt`/`mCoreThreadContinue` on `renderer->thread`, use `core->busRead8`/`core->busWrite8`, and return bytes copied (0 if no game is loaded).
- JS (`pre.js`): `Module.utReadBytes(address: number, length: number): Uint8Array` and `Module.utWriteBytes(address: number, data: Uint8Array): void`, via a `_malloc`'d scratch buffer and `HEAPU8`.
- TS produces, in `types.ts`:
  ```ts
  export interface EmulatorDebug {
    readBytes(address: number, length: number): Uint8Array;
    writeBytes(address: number, data: Uint8Array): void;
    setStepped(on: boolean): void;          // Task 3
    stepFrames(n: number): Promise<void>;    // Task 3
    frameCount(): number;                    // Task 3
    setKeys(mask: number): void;             // Task 3
    setRtcFakeEpoch(epochMs: number): void;  // Task 3
    saveStateBytes(): Promise<Uint8Array>;   // Task 4
    loadStateBytes(state: Uint8Array): Promise<void>; // Task 4
  }
  ```
  `MgbaCore implements EmulatorCore, EmulatorDebug`. Methods not built yet throw `new Error('not implemented')` until their task lands.

- [ ] **Step 1:** Write the C and JS changes in the worktree that `build.sh` creates (temporarily keep it with a `KEEP_WORKTREE=1` env flag), then `git diff > patches/0001-ut-memory-access.patch`.
- [ ] **Step 2:** Rebuild and check that `BUILD_INFO.json` lists 0001 with its sha256.
- [ ] **Step 3:** Implement `readBytes`/`writeBytes` in `MgbaCore`. Throw if `address`/`length` aren't non-negative integers, or if `length > 0x40000`.
- [ ] **Step 4 (browser check, ROM-independent):** after boot, `__utCore().readBytes(0x08000000, 0xC0)` must equal the first `0xC0` bytes of the ROM file. Compare in the console against `fetch('/__dev/rom')`. Expected: every byte equal.
- [ ] **Step 5 (browser check):** at `0x0203FFF0`, read 4 bytes, write `[1,2,3,4]`, read again (expect `[1,2,3,4]`), then restore the original. Also, while free-running, read `0x08000000` 1000 times; every result must be identical.
- [ ] **Step 6:** `pnpm test && pnpm check`, then commit: `feat(mgba): add utReadBlock/utWriteBlock memory access`.

### Task 3: Stepped frames, exact keys, deterministic RTC (patch 0002)

**Files:**
- Create: `packages/mgba-wasm/patches/0002-ut-stepping-keys-rtc.patch`, `apps/web/src/lib/emulator/keys.ts`, `apps/web/src/lib/emulator/keys.spec.ts`
- Modify: `apps/web/src/lib/emulator/mgba.ts`

**Interfaces:**
- C:
  - `void utSetStepped(bool on)`: installs a `frameCallback` on `renderer->thread`. When stepped and the frame budget reaches 0, it calls `mCoreThreadPauseFromThread`. Turning it off clears the budget and unpauses.
  - `void utStepFrames(uint32_t n)`: sets the budget to `n` and unpauses.
  - `bool utIsStepping(void)`: true while the budget is above 0.
  - `uint32_t utFrameCount(void)`: `core->frameCounter(core)`.
  - `void utSetKeys(uint32_t mask)`: `core->setKeys(core, mask)`.
  - `void utSetRtcFakeEpoch(double epochMs)`: `core->rtc.override = RTC_FAKE_EPOCH; core->rtc.value = (int64_t)epochMs`.
- TS produces: `export function keysToMask(buttons: readonly GbaButton[]): number` in `keys.ts`. The bit index is the button's index in `GBA_BUTTONS`, which already matches GBA KEYINPUT order (A=0 … L=9).

- [ ] **Step 1: failing tests** in `keys.spec.ts`:
  ```ts
  expect(keysToMask([])).toBe(0);
  expect(keysToMask(['A'])).toBe(0x001);
  expect(keysToMask(['Start', 'Up'])).toBe(0x048);
  expect(keysToMask(['L', 'R', 'A', 'A'])).toBe(0x301);
  ```
- [ ] **Step 2:** `npx vitest run src/lib/emulator/keys.spec.ts`. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement `keysToMask`, then run again. Expected: PASS.
- [ ] **Step 4:** Write the C/JS changes, export patch 0002, and rebuild.
- [ ] **Step 5:** Implement the TS methods:
  - `stepFrames(n)` rejects if stepped mode is off, if a step is already running, or if `n` isn't a positive integer.
  - It resolves when `utIsStepping()` goes false. Poll with `setTimeout(0)`, and reject after `n * 50 ms + 1000 ms`.
  - `start()` calls `utSetStepped(false)`.
- [ ] **Step 6 (browser check):** `setStepped(true)`, record `frameCount()`, `await stepFrames(60)`. Expected: `frameCount()` increased by exactly 60. A second `stepFrames` started before the first resolves rejects with an error. `setStepped(false)` resumes normal play.
- [ ] **Step 7:** `pnpm test && pnpm check`, then commit: `feat(mgba): add stepped frames, exact key mask, fake-epoch RTC`.

### Task 4: Save-state bytes + fixture plumbing + probe page shell

**Files:**
- Modify: `apps/web/src/lib/emulator/mgba.ts`, `apps/web/vite.config.ts` (devFiles: `/__dev/fixture/<name>` reads `UT_FIXTURE_DIR/<name>`; reject names not matching `^[a-z0-9-]+\.state$`)
- Create: `apps/web/src/routes/dev/probe/+page.svelte`

**Interfaces:**
- Produces:
  - `saveStateBytes()`: `saveStateSlot(9, flags)`, then read and delete the slot file from `FS`. The exact path comes from upstream `saveStateSlot`; confirm it before coding.
  - `loadStateBytes(state)`: write the bytes to the slot path, then `loadStateSlot(9, flags)`.
  - Probe page: renders nothing unless `import.meta.env.DEV`. Its buttons: *Boot dev ROM*, *Load fixture* (name input), *Export state* (downloads `<name>.state`), *Run checks* (Task 6), *Run replay* (Task 8).
- Fixture names used later: `overworld.state` and `trainer-battle.state`.

- [ ] **Step 1:** Implement `saveStateBytes`/`loadStateBytes`. Browser check: save, step 120 frames, load. Hashing EWRAM (Task 8's `hashMemory`, or a temporary inline sha1) must give the same result before stepping and after loading.
- [ ] **Step 2:** Add the fixture route and the probe page shell. `pnpm check` clean.
- [ ] **Step 3 (owner action):** On desktop with `pnpm dev`, import your phone's exported `.sav` (or play), then use *Export state* twice and put both files in `~/.unbound-fixtures/`:
  - `overworld.state`: standing in the overworld with **at least 2** Pokémon in your party. Note each one's species and level from the Summary screen.
  - `trainer-battle.state`: inside a normal single trainer battle at the "What will … do?" menu.
- [ ] **Step 4:** Commit: `feat(probe): add save-state bytes, fixture route, and probe page`.

### Task 5: Decoders for party Pokémon and `gMain`

**Files:**
- Create: `apps/web/src/lib/game/pokemon.ts`, `pokemon.spec.ts`, `main-struct.ts`, `main-struct.spec.ts`

**Interfaces:**
- Produces:
  ```ts
  export type MonLayout = 'plain-cfru' | 'encrypted-vanilla';
  export interface PartyMon { layout: MonLayout; personality: number; otId: number; species: number; level: number; hp: number; maxHp: number }
  export function decodePartyMon(bytes: Uint8Array): PartyMon | null; // 100 bytes; null if neither layout validates or slot empty
  export interface MainState { callback1: number; callback2: number; vblankCounter2: number; heldKeysRaw: number }
  export function decodeMain(bytes: Uint8Array): MainState; // offsets 0x0, 0x4, 0x24, 0x28 per CFRU include/main.h
  ```
- Layout rules:
  - **`plain-cfru`**: Growth/Attacks/EVs/Misc in fixed order from `0x20`, per CFRU's `struct Pokemon`. `species` is the u16 at `0x20`. It is valid when `species != 0`, `level` (u8 at `0x54`) is in 1..100, and `hp <= maxHp` (u16 at `0x56` and `0x58`).
  - **`encrypted-vanilla`**: 48 bytes at `0x20`, XOR-decrypted per u32 with `personality ^ otId`. Substruct order is `personality % 24` (Gen 3 order table; the test gives the expectations). It is valid when the u16 sum of the decrypted bytes equals the checksum u16 at `0x1C`, plus the same level/hp rules.
  - Try `plain-cfru` first, then `encrypted-vanilla`.
  - Test helpers `makePlainMon(fields)` and `makeEncryptedMon(fields)` live in the spec file.

- [ ] **Step 1: failing tests:**
  - `decodePartyMon(makePlainMon({species: 25, level: 12, hp: 30, maxHp: 34}))` → `{layout: 'plain-cfru', species: 25, level: 12, ...}`.
  - The same through `makeEncryptedMon` with personality `0x00000017` (order index 23) → `layout: 'encrypted-vanilla'`, species 25.
  - Flip one encrypted byte → `null`.
  - All zero → `null`.
  - `level: 0` → `null`.
  - `decodeMain` over a buffer with known u32/u16 values at the 4 offsets → those values.
- [ ] **Step 2:** Run. Expected: FAIL (module not found).
- [ ] **Step 3:** Implement both modules.
- [ ] **Step 4:** Run. Expected: PASS. Then commit: `feat(game): decode party Pokémon (two layouts) and gMain`.

### Task 6: Candidate registry + runtime checks on fixtures

**Files:**
- Create: `apps/web/src/lib/game/symbols.ts`, `checks.ts`, `checks.spec.ts`
- Modify: `apps/web/src/routes/dev/probe/+page.svelte` (*Run checks*), `docs/research/address-verification.md` (create)

**Interfaces:**
- `symbols.ts` exports `CANDIDATES: readonly Candidate[]`, where `Candidate = { name: string; address: number; size: number; source: 'CFRU BPRE.ld' }`. All values come from CFRU `BPRE.ld`: `gPlayerPartyCount` 0x2024029 (1), `gPlayerParty` 0x2024284 (600), `gEnemyParty` 0x202402C (600), `gSaveBlock1` 0x3005008 (4, pointer), `gSaveBlock2` 0x300500C (4, pointer), `gMain` 0x30030F0 (0x40), `gBattleTypeFlags` 0x2022B4C (4), `gBattleOutcome` 0x2023E8A (1).
- `checks.ts`:
  ```ts
  export type Read = (address: number, length: number) => Uint8Array;
  export interface CheckResult { symbol: string; check: string; fixture: string; observed: string; pass: boolean }
  export function checkParty(read: Read, fixture: string): CheckResult[];          // count in 1..6; slots < count decode; slots >= count are null
  export function checkSaveBlockPointers(read: Read, fixture: string): CheckResult[]; // both in 0x02000000..0x0203FFFF
  export function checkEnemyLead(read: Read, fixture: string): CheckResult;         // gEnemyParty slot 0 decodes (trainer battle only)
  export function checkBattleFlags(read: Read, fixture: string, inTrainerBattle: boolean): CheckResult; // 0 vs has 0x8
  export function checkMainCounter(before: MainState, after: MainState, frames: number, fixture: string): CheckResult; // vblankCounter2 delta == frames
  export function checkHeldKeys(main: MainState, expectedMask: number, fixture: string): CheckResult; // heldKeysRaw == mask
  ```

- [ ] **Step 1: failing tests.** Use a fake `Read` over a `Map<number, Uint8Array>` snapshot:
  - Party count 2 with 2 valid plain mons → all pass.
  - Count 7 → a `pass: false` result.
  - Pointer `0x08000000` → fail.
  - Battle flags `0x8` with `inTrainerBattle` → pass; `0` with `inTrainerBattle` → fail.
  - Counter delta 59 for 60 frames → fail.
  - Enemy slot 0 all zero → `checkEnemyLead` fails.
- [ ] **Step 2:** Run → FAIL. Implement → PASS.
- [ ] **Step 3:** Wire up *Run checks*:
  - On `overworld.state`: party, save blocks, battle flags (expect 0). Then `setStepped(true)`, step 60, and run the counter check. Then `setKeys(keysToMask(['A']))`, step 2, and run the held-keys check.
  - On `trainer-battle.state`: battle flags (expect 0x8 set) and `checkEnemyLead`.
  - Show the results as a table, plus a "Copy JSON" button.
- [ ] **Step 4 (owner + browser):** Run both fixtures. Compare the decoded party species and levels against what you noted in Task 4.
- [ ] **Step 5:** Record every result row in `docs/research/address-verification.md` with:
  - ROM SHA-1, fixture name, date, observed value, and pass/fail.
  - The `MonLayout` that matched.
  - Columns *Runtime evidence*, *Static evidence* (filled in Task 7), *Status*.
- [ ] **Step 6:** Commit: `feat(probe): verify candidate symbols on fixtures at runtime`.

### Task 7: Static reference check in the ROM

**Files:**
- Create: `apps/web/src/lib/game/literals.ts`, `literals.spec.ts`
- Modify: `docs/research/address-verification.md`

**Interfaces:**
- `export function findLiteralRefs(rom: Uint8Array, address: number): number[]` returns the ROM addresses (`0x08000000 + offset`) of every 4-byte-aligned little-endian occurrence of `address`. In Thumb code these are literal-pool entries.

- [ ] **Step 1: failing test.** A 16-byte buffer with `0x02024029` LE at offset 4 and at offset 9 (unaligned) → `[0x08000004]`.
- [ ] **Step 2:** FAIL → implement → PASS, then commit.
- [ ] **Step 3 (REA):** Open the ROM with REA `open_binary`: `format: "raw-binary"`, `architecture: "arm"`, `entry_point: "0x08000000"`, provider Ghidra. For each candidate, use `search_bytes` or `xrefs` for the literal, then `resolve_containing_procedure` for 3 hits. Record the hit count and containing function addresses.
  - **Fallback:** if REA refuses the target, or analysis exceeds 30 minutes, record that, and use `findLiteralRefs` counts (run in a Vitest real-file test gated on `UT_UNBOUND_ROM`) as the static evidence.
- [ ] **Step 4:** Fill the *Static evidence* column.
  - A symbol becomes `verified` only if its runtime checks all pass **and** it has ≥1 static reference.
  - Otherwise it is `unverified` (with the reason) or `rejected` (runtime contradicts it).
- [ ] **Step 5:** Commit: `docs(research): record static evidence and final symbol status`.

### Task 8: Replay determinism

**Files:**
- Create: `apps/web/src/lib/game/replay.ts`, `replay.spec.ts`
- Modify: probe page (*Run replay*), `docs/research/address-verification.md` (Determinism section)

**Interfaces:**
- Produces:
  ```ts
  export interface InputEvent { frame: number; mask: number } // mask holds from `frame` until the next event
  export function maskAt(script: readonly InputEvent[], frame: number): number; // 0 before first event
  export async function hashMemory(read: Read): Promise<string>; // sha1 hex of EWRAM 0x02000000+0x40000 then IWRAM 0x03000000+0x8000
  ```

- [ ] **Step 1: failing tests:**
  - `maskAt([], 5) === 0`.
  - `maskAt([{frame: 0, mask: 1}, {frame: 10, mask: 0x40}], 9) === 1`.
  - Same script at frame 10 → `0x40`.
  - The same `hashMemory` with a fake `Read` gives a stable hex. Flipping one EWRAM byte changes it.
- [ ] **Step 2:** FAIL → implement → PASS, then commit.
- [ ] **Step 3:** Wire up *Run replay*:
  1. `setRtcFakeEpoch(Date.UTC(2026, 0, 1))`, then `loadStateBytes(trainer-battle.state)` and `setStepped(true)`.
  2. For frames 0..599: `setKeys(maskAt(script, f))`, then `stepFrames(1)`.
  3. Take `hashMemory`.
  4. Run the whole thing twice and show both hashes.
  - The script selects FIGHT and the first move (A at frames 30 and 90, otherwise 0).
- [ ] **Step 4 (browser):** Record the hashes from Chrome ×2 and desktop Safari ×1. **Pass = all 3 equal.**
- [ ] **Step 5:** Commit: `feat(probe): add deterministic replay check`.

### Task 9: Wrap-up

- [ ] **Step 1:** iPhone regression: build, serve over HTTPS (`docs/testing/iphone.md` Option A), Continue. Check that it still plays smoothly and saves survive a force-quit.
- [ ] **Step 2:** Update `docs/architecture/implementation-roadmap.md` Phase 2 with the Plan A outcome and the go/no-go for Plan C:
  - **Go:** replay hashes equal, and `gPlayerParty`, `gPlayerPartyCount`, `gEnemyParty`, `gBattleTypeFlags`, `gMain` are `verified`.
  - **Otherwise:** stop and bring the evidence to the owner.
- [ ] **Step 3:** `pnpm test && pnpm check`, then push the branch and open a PR summarizing the verified, unverified, and rejected symbols.
