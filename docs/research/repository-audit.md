# Repository Audit (Phase 0)

Status: complete for Phase 0. Last updated 2026-12-03.

Every conclusion below cites a file at a pinned commit. Local clones are in
`~/Projects/unbound-research/` (outside this repo, never committed).

| Repo | Commit audited | Date | License |
|---|---|---|---|
| [AdishAZ/Unbound](https://github.com/AdishAZ/Unbound) | `b1e16c2` | 2026-07-29 | **None** (no LICENSE file; GitHub API `license: null`) |
| [mgba-emu/mgba](https://github.com/mgba-emu/mgba) | `134f589` | 2026-11-30 | MPL-2.0 |
| [thenick775/mgba `feature/wasm`](https://github.com/thenick775/mgba/tree/feature/wasm) | `62cc191` | 2026-11-22 | MPL-2.0 (npm `@thenick775/mgba-wasm` 2.6.0) |
| [Skeli789/Complete-Fire-Red-Upgrade](https://github.com/Skeli789/Complete-Fire-Red-Upgrade) (CFRU) | `b637a27` | 2025-01-24 | **None** (README forbids monetization of any kind) |
| [Skeli789/Dynamic-Pokemon-Expansion `Unbound`](https://github.com/Skeli789/Dynamic-Pokemon-Expansion/tree/Unbound) (DPE) | `fe058e0` | 2022-11-08 | WTFPL |
| [morluto/rea](https://github.com/morluto/rea) | `6ab5539` | 2026-12-04 | see repo |

Link prefixes used below:

- `A/` = `https://github.com/AdishAZ/Unbound/blob/b1e16c20d7057d70c1f5dc02c51fd9c497e5ce0c/`
- `C/` = `https://github.com/Skeli789/Complete-Fire-Red-Upgrade/blob/b637a27898b14e25dd24d0f69a3e302f0069deb8/`
- `W/` = `https://github.com/thenick775/mgba/blob/62cc191e62ad78e7c85bb6ade368092bfdc1db28/`
- `M/` = `https://github.com/mgba-emu/mgba/blob/134f58970928c8459f628e931f8ce00e70c4912f/`

---

## 0. Working directory and target ROM

- `~/Projects/unbound-together` was an empty git repo (no commits). No existing project.
- The user's files in `~/Downloads`:

| File | SHA-1 | CRC32 | Notes |
|---|---|---|---|
| `1636 - Pokemon Fire Red (U)(Squirrels).gba` | `41cb23d8dccc8ebd7c649cd8fbb58eeace6e2fdc` | `dd88761c` | FireRed USA v1.0, header `BPRE`, version byte 0 |
| `Pokemon Unbound Official.ups` (folder "Patch 2.1.1+") | n/a | n/a | UPS footer: source CRC `dd88761c`, target CRC `4b3d4957` |
| `Pokemon Unbound.gba` | `b4776b82a4c7915d0fadeaa27e013523f99dfd94` | `4b3d4957` | **= patch target → Unbound 2.1.1.1** (changelog top entry) |
| `1636 - … (patched).gba` (2023) | `3432b97b…` | `4a8b3b82` | Some other, older patch. Not supported. |

**Confirmed:** the UPS patch's own source and target checksums match the FireRed v1.0 ROM and `Pokemon Unbound.gba`.
**Confirmed:** AdishAZ's ROM (which they committed, see §1.7) has the same SHA-1 `b4776b82…`, so their address work targets our exact ROM.
**Confirmed (by their docs):** Link Cable requires "Unbound 2.1.1.1, patched onto a clean FireRed USA 1.0 ROM (the "Squirrels" one)" ([guide/unbound](https://linkcable.app/guide/unbound)).
**Supporting:** the DPE `Unbound` branch's last commit (2022-11-08) has the same date as the patch's changelog files.

**Supported target for this project: Pokémon Unbound 2.1.1.1 (English), SHA-1 `b4776b82a4c7915d0fadeaa27e013523f99dfd94`.**

---

## 1. AdishAZ/Unbound

### 1.1 What it is

It is a desktop C++ (SDL2) client with an embedded libmgba, a Go TCP server, a *second* C++ server backed by PostgreSQL,
and an Android/JNI shell. It is a single commit ("Describe what you changed") created 2026-07-28, with 0 stars.
The repo also contains about 120 one-off `fix_*.py`/`patch_*.py` scripts, build output (`cpp/build/`), logs, a 20 MB `cpp.zip`,
and save files. It reads like an AI-assisted prototype rather than a maintained project.

### 1.2 Status by area: exists vs partial vs planned

| Area | Status | Evidence |
|---|---|---|
| Protobuf wire schema (`Envelope`, hello/auth, ping, presence, follower, link session) | **Exists** | `A/proto/packets.proto` |
| Go server: TCP accept, 4-byte BE length-prefix framing, 64 KiB max frame | **Exists**, builds (`go build ./...` OK) | `A/server/internal/protocol/framing.go`, `A/server/internal/config/constants.go` |
| Go server: heartbeat (5 s ping, 15 s timeout) | **Exists** | `A/server/internal/network/heartbeat.go` |
| Go server: username-only auth, no password/token | **Exists (minimal)** | `A/server/internal/auth/auth.go` |
| Go server: rooms | **Missing.** Presence is broadcast to *every* connected player | `A/server/internal/network/router.go#L245-L261`, `broadcastExcept` at L404 |
| Go server: link-session (trade/battle) byte relay | **Exists**, with an authorization bug: `handleLinkSessionResponse` never checks that the sender is the session's target, so any player can accept or reject anyone's pending session | `A/server/internal/network/router.go#L313`, `A/server/internal/network/linksession.go` |
| Go server: session resume / reconnect tokens | **Missing** (a disconnect tears everything down) | `router.go` `handleConnDisconnect` |
| Go server: rate limiting | **Missing** (an error code exists, nothing enforces it) | `packets.proto` `ERROR_CODE_RATE_LIMITED` |
| Go server: tests | **None** (no `_test.go` files) | — |
| C++ client ↔ server wiring | **Inconsistent.** The README describes the Go/protobuf server on :7777, but `client/main.cpp` connects to `127.0.0.1:4000`, the C++ server, which speaks a *different* hand-rolled `PacketType` protocol (accounts, characters, inventory, Pokémon sync) | `A/cpp/client/main.cpp#L95`, `A/cpp/server/main.cpp#L606`, `A/cpp/include/network/packet.h#L10` |
| `IEmulatorCore` + `MgbaEmulatorCore` (libmgba `mCoreThread`, save states, pause/reset) | **Exists** (desktop, threaded) | `A/cpp/include/emulator/emulator_core.h`, `A/cpp/src/emulator/mgba_emulator_core.cpp` |
| `AddressTable` (text config `name = 0xADDR, u8/u16/u32[, signed]`) | **Exists** | `A/cpp/src/memory/address_table.cpp` |
| Hard-coded fallback addresses | **Exists, unverified by them** | `A/cpp/client/main.cpp#L126-L145` |
| Readers: map, position, facing, movement, party (raw 100-byte slots, no decryption), story (flags, badges, quests) | **Exist (thin)** | `A/cpp/include/memory/*.h` |
| Remote-player rendering in game screen | **Partial/planned** (overlay renderer stubs, `render/` math only) | README "Not yet implemented" |
| Trading / battling | **Stubs only.** `BattleManager` just flips an enum. `LinkSessionManager::OnSessionData` has the comment `// Data forwarding would happen here`. Nothing connects mGBA's SIO (link cable) to the network | `A/cpp/src/gameplay/battle_manager.cpp`, `A/cpp/src/gameplay/link_session_manager.cpp#L28` |
| Save management (FNV-1a hashing, rotating tagged backups, conflict detection) | **Exists** (desktop filesystem) | `A/cpp/include/save/save_manager.h`, `A/cpp/src/save/*.cpp` |
| Shared campaign / progression | **Out of scope by design** ("shared story/NPCs" excluded) | `A/README.md` |
| Browser / iOS | **None** | — |

### 1.3 Their address table, cross-checked

Their fallback addresses match CFRU's linker symbol file `C/BPRE.ld`, which is the FireRed RAM symbol map the CFRU engine links against:

| Symbol | AdishAZ | CFRU `BPRE.ld` | Status |
|---|---|---|---|
| `gPlayerPartyCount` | `0x02024029` | `0x2024029` (L43) | Agree; **not yet runtime-verified on Unbound** |
| `gPlayerParty` | `0x02024284` | `0x2024284` (L45) | Agree; not runtime-verified |
| `gMapHeader` | `0x02036DFC` | `0x2036DFC` (L248) | Agree; not runtime-verified |
| `gEventObjects` (player = slot 0) | `0x02036E38` (+0x10 = x) | `0x2036E38` (L181) | Agree; their `probe.txt` dump shows plausible coords |
| `gSaveBlock1` pointer | `0x03005008` | `0x3005008` (L229) | Agree; not runtime-verified |
| map bank/number `0x02031DBC/BD` | given | not in `BPRE.ld` | **Unknown** (vanilla FR SaveBlock1 is relocated at runtime, so treat a fixed address with suspicion) |

These are good *candidates*. None count as confirmed until our own probe reads them on the 2.1.1.1 ROM (see technical-feasibility §4).

### 1.4 Architecture conflicts with our requirements

1. **Transport:** raw TCP. Browsers can't open TCP sockets, so we need WebSockets. Their framing layer has no use under WebSocket, which already frames messages.
2. **No rooms**, so presence leaks to everyone. We need private 2-player rooms.
3. **Trade/battle model:** "relay link-cable bytes". This cannot produce a co-op battle against an NPC trainer. A GBA link battle is player vs player, and the GBA multi battle needs 4 linked units of humans. Network-relayed SIO is also latency-fragile. See technical-feasibility §3.
4. **Shared campaign explicitly out of scope**, while it is core for us.
5. **Desktop C++/SDL client.** Our client is a browser. None of the C++ runs in our client unless compiled to WASM, and there's no reason to do that: the logic is small, and TypeScript is a better fit next to the emulator bridge.

### 1.5 Verdict

**Not a suitable foundation, and we may not copy its code.** It has no license, so all rights are reserved by default.
Use it as a **design reference and as evidence** (address candidates, a reader decomposition that confirms our approach, protobuf message shapes, heartbeat constants).
Everything we take from it must be re-implemented independently in our own code.

### 1.6 What is worth learning from (re-implement, don't copy)

- Protocol shape: `Envelope{protocol_version, sequence, timestamp_ms, oneof payload}` and the hello→auth handshake with version rejection.
- Server-side identity stamping: "never trust the client's own claimed ID" (`router.go#L247`).
- Address table loaded from data, not code, with width/signedness metadata, which is the idea behind our ROM profiles.
- Save backup tagging around risky operations (`pre_battle`, `post_battle_completed`).
- Their `probe.txt` approach: dump `gEventObjects` to verify layout. We will build the same thing as a test harness.

### 1.7 Red flags (do not repeat)

- **Committed a full Unbound ROM** (`cpp/client/Pokemon Unbound.gba`, 32 MiB) plus `.sav`/`.ss*` files. This is ROM redistribution. It is also why we must not fork the repo.
- Committed downloaded Pokémon sprites (`assets/pokemon/*.bmp`, `assets/unbound_pokemon/`) and a `download_sprites.py`. These are copyrighted assets.
- Committed a DB password (`server.conf`), build output, and logs.

---

## 2. mGBA (upstream)

- Mature C core with a frontend-agnostic `mCore` API (`M/include/mgba/core/core.h`): load ROM/save via `VFile`, `runFrame`, `setKeys`, `rawRead8/16/32` and `rawWrite*`, save states (`M/include/mgba/core/serialize.h`), a scripting API (`M/include/mgba/core/scripting.h`), and lockstep link (`M/include/mgba/core/lockstep.h`, `M/src/gba/sio/lockstep.c`).
- **Upstream has no WASM/Emscripten platform** at the audited commit. `src/platform/` contains 3ds, libretro, opengl, posix, psp2, python, qt, sdl, switch, test, wii, windows. `grep EMSCRIPTEN` hits only third-party code.
- Version line: 0.10.5 released 2025-03-08, with 0.11.0 in development (`M/CHANGES`).
- Docker Hub has an `mgba/wasm` autobuild toolchain image (tag 20260130). This suggests upstream CI work toward WASM, but **it was not verified** and is not something we can depend on.
- **Lockstep SIO** emulates link-cable timing between cores *in one process* with shared sync. It is not designed for 50–150 ms internet RTT. Not suitable for our battles (see feasibility §3).

## 3. thenick775/mgba `feature/wasm` (the practical browser build)

- Real Emscripten port at `W/src/platform/wasm/` (`main.c`, `CMakeLists.txt`, `mgba.d.ts`, `pre.js`), published as `@thenick775/mgba-wasm` (MPL-2.0; latest 2.6.0, 2026-10-22; 2.7.0-beta.1 2026-11-21). It powers [gbajs3](https://github.com/thenick775/gbajs3).
- Build: `-pthread`, `PTHREAD_POOL_SIZE=5`, SDL2, WebGL2, `INITIAL_MEMORY=256mb`, ES6 module (`W/src/platform/wasm/CMakeLists.txt`). **Requires cross-origin isolation** (COOP `same-origin` + COEP `require-corp`) for `SharedArrayBuffer`. A prebuilt Docker toolchain is provided (`W/src/platform/wasm/docker`).
- JS API (`W/src/platform/wasm/mgba.d.ts`): `loadGame`, `uploadRom`, `uploadSaveOrSaveState`, `uploadPatch` (in-browser UPS/IPS/BPS patching), `getSave`, save/load state slots, `buttonPress/Unpress`, `pauseGame/resumeGame`, `setMainLoopTiming`, `addCoreCallbacks({videoFrameEnded, keysRead, saveDataUpdated, …})`, and `linkLocal*` (two cores linked *within one page*).
- **Missing for us:** no exported **memory read/write**, no **deterministic per-frame step with explicit key mask** (needed for lockstep battles), no **save-state to/from `Uint8Array`** without going through the virtual FS. These are small additions in `main.c` with `EMSCRIPTEN_KEEPALIVE` wrappers over `core->rawRead*`/`rawWrite*`, `core->setKeys`, `core->runFrame`, `mCoreSaveStateNamed`. They mean **we will carry a small patch set on top of this fork.** MPL-2.0 requires publishing the modified files, which we will.

## 4. CFRU (engine underneath Unbound)

The engine source is public. **Unbound's own scripts, maps, and config are not.** CFRU `master` is *not* guaranteed to be the exact build inside Unbound 2.1.1.1 (no `Unbound` branch exists; `git ls-remote` shows only `master`).

Key findings for co-op battles:

| Finding | Evidence |
|---|---|
| Tag battles (player + partner vs 2 trainers) exist: `BATTLE_TYPE_INGAME_PARTNER = 0x400000`, `TWO_OPPONENTS = 0x200000`, `MOCK_BATTLE = 0x1000000` | `C/include/constants/battle.h#L68-L71` |
| Unbound uses them in-game (Vega/Marlon/Mom partner battles) | Link Cable [unbound-coop](https://linkcable.app/guide/unbound-coop) ("tag-partner battles (Vega, Marlon or Mom)") |
| The partner's Pokémon occupy **`gPlayerParty[3..5]`**. The player's team is reduced to 3, and the other mons are backed up to heap and restored after the battle | `C/src/build_pokemon.c#L343-L395`, `C/src/end_battle.c#L853` |
| The partner's first battler uses party index 3 | `C/src/multi.c#L82-L97` |
| Bank 2's controller is chosen here. With `INGAME_PARTNER` it is the AI partner controller; **otherwise bank 2 gets the regular player controller** | `C/src/multi.c#L622-L649` |
| The AI partner chooses moves via `BattleAI_ChooseMoveOrAction` | `C/src/multi.c#L685` (`PlayerPartnerHandleChooseMove`), L757, L801 |
| **Partner mons get no EXP**: the EXP loop stops at slot 3 for `INGAME_PARTNER` | `C/src/exp.c#L436-L440` |
| An optional `FLAG_USE_HALF_PARTNER_TEAM` mode ("partner's team still replaces second half of team but you have control") | `C/src/build_pokemon.c#L337-L341`. **Not defined in default `config.h`, so whether Unbound compiles it in is unknown** |
| RAM symbols: `gBattleTypeFlags 0x2022B4C`, `gBattleBufferA/B`, `gActiveBattler 0x2023BC4`, `gBattleMons 0x2023BE4`, `gChosenActionByBank 0x2023D7C`, `gBattleOutcome 0x2023E8A`, `gBattlerControllerFuncs 0x3004FE0`, `gLeveledUpInBattle 0x3004FD4`, `gNewBS 0x203E038`, `gMain 0x30030F0` | `C/BPRE.ld`. All are **candidates**; `gNewBS` is CFRU-config-dependent |
| Badge flags: `FLAG_BADGE01_GET = SYS_FLAGS + 0x20` | `C/include/constants/flags.h#L1337`. Unbound's own story flags are **unknown** |
| `struct Pokemon` declared as a flat struct (growth/attacks/condition/misc) | `C/include/pokemon.h#L302`. Whether Unbound stores substructures encrypted/shuffled like vanilla is **unknown**. Raw copy of whole structs doesn't need decryption |

## 5. DPE (Unbound branch)

Species data tables only (base stats, learnsets, evolutions, dex, sprites/cries) under `src/*.c`. Useful later for **display**: names, types, learnsets in our UI. It is not needed for memory layout. Its graphics are copyrighted Pokémon assets, so we use only data and read graphics from the user's ROM at runtime if ever needed.

## 6. REA

It is a skill plus an MCP server (`reverse-engineer-anything`, `~/Projects/unbound-research/morluto_rea`). **Not installed in this environment**: no REA MCP server registered, and no Ghidra/IDA on PATH. Its SKILL.md says to skip it for ordinary source analysis, which is all of Phase 0 except the questions listed in technical-feasibility §6. Nothing in Phase 0 was blocked by its absence.

---

## 7. Reuse matrix

| Component we need | Source | Decision | Why |
|---|---|---|---|
| Browser GBA emulator | thenick775/mgba `feature/wasm` (MPL-2.0) | **Reuse + small patch set** (memory R/W, deterministic step, state buffers) | Only maintained mGBA WASM port; already ships threads, WebGL2, in-browser patching |
| Emulator core semantics | upstream mGBA `mCore` | **Reference** (the API we wrap) | — |
| mGBA lockstep SIO | upstream mGBA | **Don't use** for co-op | Same-process timing; NPC co-op isn't a link-cable feature |
| Go server | AdishAZ `server/` | **Reference only, re-implement** | No license; TCP not WebSocket; no rooms; auth bug; no tests |
| Wire schema | AdishAZ `proto/packets.proto` | **Reference only** (shape ideas) | No license; needs rooms/campaign/battle messages anyway |
| Memory readers / address table | AdishAZ `cpp/include/memory` | **Reference only**; addresses become *candidates* in our ROM profile | No license; must verify on our ROM anyway |
| Save backup/hashing | AdishAZ `cpp/src/save` | **Reference only** | Desktop FS; we use IndexedDB/OPFS |
| Battle/trade | AdishAZ | **Nothing to reuse** | Stubs |
| Engine layout, battle flow | CFRU (no license) | **Reference only** (facts, symbol addresses, behavior). Never copy code or ship CFRU-derived binaries without permission | No license + explicit author terms |
| Species data | DPE (WTFPL) | **Optional reuse of data** (no graphics) | Permissive |
| Behavioral reference | Link Cable | **Reproduce concepts only** | Proprietary; see `link-cable-reference.md` |

---

## Knowledge graph of the reference repos (2026-12-04)

A graphify graph (the `graphifyy` Python package) of CFRU and the mGBA WASM fork lives beside the clones, at `~/Projects/unbound-research/graphify-out/graph.json`, outside this repo. It is code structure only: built from the source with no LLM, then with communities named. `CLAUDE.md` tells agents to query it.

To rebuild it, clone the two repos into `~/Projects/unbound-research/` at the commits in the table above, then run:

```bash
cd ~/Projects/unbound-research
for repo in Skeli789_Complete-Fire-Red-Upgrade thenick775_mgba-wasm; do
  (cd "$repo/src" && graphify update .)
  (cd "$repo/include" && graphify update .)
  graphify merge-graphs "$repo/src/graphify-out/graph.json" "$repo/include/graphify-out/graph.json" \
    --out "$repo/graphify-out/graph.json"
  graphify label "$repo" --backend=claude-cli   # optional: names the communities
done
graphify merge-graphs \
  Skeli789_Complete-Fire-Red-Upgrade/graphify-out/graph.json \
  thenick775_mgba-wasm/graphify-out/graph.json \
  --out graphify-out/graph.json
```

Only `src/` and `include/` are graphed: the rest is images, test movies and tooling. The other reference repos are left out on purpose:
- `mgba-emu/mgba` has the same core as the WASM fork;
- DPE is mostly data tables;
- AdishAZ/Unbound has no license and contains a ROM;
- REA is unrelated tooling.
