# Address verification — Pokémon Unbound 2.1.1.1

Phase 2A, Tasks 6–8. A symbol is **verified** only when every runtime check passes **and** the ROM contains at least one static reference to it. Otherwise it is **unverified** (reason given) or **rejected** (runtime contradicts it).

## Inputs

| Item | Value |
|---|---|
| ROM | Pokémon Unbound 2.1.1.1, SHA-1 `b4776b82a4c7915d0fadeaa27e013523f99dfd94` |
| Candidate source | CFRU `BPRE.ld` (Skeli789/Complete-Fire-Red-Upgrade) |
| Emulator | `packages/mgba-wasm` (thenick775/mgba `c0d1964` + patches 0001–0003), Chrome, dev probe `/dev/probe` |
| `overworld.state` | SHA-1 `25c60b6d2466433dd9f86cf4e97c800911158a55`; owner notes: party Gible Lv12, Snorunt Lv9 |
| `trainer-battle.state` | SHA-1 `f54886a1d689543a57004d5e2ae14ecec6f91c8d`; trainer battle at the move menu |
| Date | 2026-12-04 |

Fixtures are kept outside the repository (`~/.unbound-fixtures/`) and are not distributed.

## Results

Species IDs are compared against CFRU `include/constants/species.h`: `SPECIES_GIBLE` 0x1F0 (496), `SPECIES_SNORUNT` 0x15A (346).

| Symbol | Address | Runtime evidence | Static evidence | Status |
|---|---|---|---|---|
| `gPlayerPartyCount` | 0x2024029 | 2 in both fixtures (owner: 2 Pokémon) | 61 aligned literal refs; REA/Ghidra byte search also finds exactly 61 | **verified** |
| `gPlayerParty` | 0x2024284 | Slot 0 species 496 Lv12 HP 36/36, slot 1 species 346 Lv9 HP 10/29, slots 2–5 empty, in both fixtures; matches owner notes (Gible Lv12, Snorunt Lv9) | 1050 refs | **verified** |
| `gEnemyParty` | 0x202402C | Trainer battle slot 0: species 346 Lv10, matches the on-screen opponent (Snorunt Lv10) | 494 refs | **verified** |
| `gSaveBlock1` (pointer) | 0x3005008 | Points to 0x202552C (EWRAM) | 560 refs | **verified** (pointer range only; target contents not yet checked) |
| `gSaveBlock2` (pointer) | 0x300500C | Points to 0x2024588 (EWRAM) | 336 refs | **verified** (pointer range only; target contents not yet checked) |
| `gMain` | 0x30030F0 | `vblankCounter2` (+0x24) advanced exactly 60 over 60 stepped frames; `heldKeysRaw` (+0x28) equals the mask we set (B = 0x2) | 740 refs | **verified** (fields +0x24, +0x28) |
| `gBattleTypeFlags` | 0x2022B4C | Trainer battle 0xC = TRAINER \| IS_MASTER, no LINK; overworld 0x4 (left over from the last battle, see below) | 786 refs | **verified** |
| `gBattleOutcome` | 0x2023E8A | No runtime check in this plan | 61 refs | **unverified**: needs a fixture taken after a battle ends |

**Pokémon storage layout: `plain-cfru`.** Every decoded party and enemy slot matched the unencrypted CFRU layout (species at +0x20, level +0x54, HP +0x56, max HP +0x58). None matched the vanilla encrypted, checksummed layout.

**`gBattleTypeFlags` outside battle.** CFRU `include/constants/battle.h:49` says `BATTLE_TYPE_IS_MASTER` (0x4) is "always set" in non-link battles. The game resets the flags when a battle starts (for example `src/wild_encounter.c:1233`), not when it ends. So the overworld value is the previous battle's. The outside-battle check only requires the link bit to be clear.

## Static evidence method

- `findLiteralRefs` (`apps/web/src/lib/game/literals.ts`) counts every 4-byte-aligned little-endian copy of the address. That is where Thumb code keeps 32-bit constants (literal pools).
  - A hit shows the address is used. On its own it does not prove the symbol's meaning; the runtime checks do that.
  - Reproduce with `UT_UNBOUND_ROM=<rom> npx vitest run src/lib/game/literals.spec.ts --silent=false`.
- **REA / Ghidra 12.2** (raw binary, `arm`, base 0x08000000) cross-checked one candidate.
  - Analysis needed about 8 minutes, so the startup deadline was raised to 23 minutes.
  - `search_bytes "29 40 02 02"` found 61 matches across all 32 MiB, the same as `findLiteralRefs`.
  - Ghidra could not attribute matches to functions (`resolve_containing_procedure` returned `not_in_procedure`). REA's raw-binary loader picks the ARM instruction set, while game code is mostly Thumb, and literal pools sit between functions anyway.
  - The other candidates use the `findLiteralRefs` counts. This is the plan's fallback.

## Determinism

Replay: load `trainer-battle.state`, set the fake-epoch clock to 2026-01-01T00:00Z **after** loading (a save state restores its own clock mode), then run 600 stepped frames with A pressed at frames 30 and 90. The final value is the SHA-1 of EWRAM + IWRAM. The battle visibly advances one turn.

| Browser | Runs | SHA-1 |
|---|---|---|
| Chrome (macOS) | 4 (two *Run replay* clicks) | `4ede9f0f9bd6e293ce5e1eec9ea695955f8ff27b` (all equal) |
| Safari (macOS) | 1 *Run replay* click (owner-run) | `4ede9f0f9bd6e293ce5e1eec9ea695955f8ff27b` |

**Pass:** Chrome and Safari give the same hash, so the same state, inputs and clock produce the same memory across two browser engines.

Found and fixed during this work: the emulator fork's `timestepSync` loop ran up to 4 frames between pause checks after idle time, so stepped runs overshot and replays diverged. Patch 0003 makes stepped mode run one frame per pause check.

## Battle symbols and code anchors (Phase 2C Task 1, 2026-12-04)

Same ROM and method as above. The runtime evidence comes from `trainer-battle.state`, a single trainer battle at the move menu.

| Symbol / anchor | Address | Runtime evidence | Static refs | Status |
|---|---|---|---|---|
| `BattleMainCB2` (code) | 0x08011101 | `gMain.callback2` equals it in battle | 18 | **verified** |
| `gBattlersCount` | 0x2023BCC | 2 in a single battle | 304 | **verified** |
| `gBattlerPartyIndexes` | 0x2023BCE | Banks 0 and 1 map to party slot 0 (u16 per battler), consistent with `gBattleMons` | 393 | **verified** |
| `gBattleMons` | 0x2023BE4 (stride 0x58) | Bank 0 species 496 = player slot 0 (Gible); bank 1 species 346 = enemy slot 0 (Snorunt) | 1087 | **verified** (species field) |
| `gActiveBattler` | 0x2023BC4 | Equals `gBattlersCount` on every frame boundary (2 in singles, 4 in tag battles); `BattleMainCB2`'s controller loop leaves it there | 1199 | plausible; **not usable at frame boundaries** |
| `gBattleExecBuffer` | 0x2023BC8 | One pending bit per battler: 0x1 while bank 0 chooses, 0x4 while bank 2 chooses, 0x7 during shared animations | 141 | **verified** (bit meaning observed across 3 battles) |
| `gBattleMainFunc` | 0x3004F84 | 0x8014041 in battle (ROM code) | 64 | unverified (plausible) |
| `gBattlerControllerFuncs` | 0x3004FE0 | Bank 0 = 0x802EA11 (vanilla player-controller range), bank 1 = 0x8035A99 (next to vanilla `SetControllerToOpponent` 0x8035A7D) | 272 | **verified** (array holds controller code pointers) |
| `gLeveledUpInBattle` | 0x3004FD4 | Not checked yet | 9 | unverified |
| `SetControllerToPlayer` (code) | 0x0802E315 | In bank 0 on the battle-setup frame | 8 | **verified** |
| `PlayerBufferRunCommand` (code) | 0x0802E3B5 | Bank 0 idles in it; writing it to bank 2 gives the human the partner's menus | 2 | **verified** |
| `gBattleOutcome` | 0x2023E8A | 0 during battle, 1 when the player won (3 co-op battles) | 61 | **verified** (supersedes the row above) |

## Overworld symbols (Phase 2B Task 5, 2026-12-04)

Probe *Run checks* in Chrome on `overworld.state`, stepped mode, 26/26 checks passed. Static refs come from `findLiteralRefs` as above.

| Symbol / field | Address | Runtime evidence | Static refs | Status |
|---|---|---|---|---|
| `gSaveBlock1->location` | ptr + 0x04 (`mapGroup`), + 0x05 (`mapNum`) | Map 3.67 in `overworld.state`, unchanged after a 3-tile walk | (via `gSaveBlock1`, 560) | **verified** (stable on one map; a warp not yet observed) |
| `gPlayerAvatar` | 0x2037078 (`flags` +0x00, `eventObjectId` +0x05) | `flags` = 0x1 (on foot); `eventObjectId` leads to the player's event object (the next row moves with input) | 287 | **verified** (fields +0x00, +0x05) |
| `gEventObjects` | 0x2036E38, stride 0x24 | Player's `currentCoords` (+0x10, s16 x, y) went (16, 17) → (19, 17) holding Right 20 frames then releasing 20; `facingDirection` (+0x18 low nibble) after 2-frame taps: Down 1, Up 2, Left 3, Right 4, matching CFRU's `DIR_*` enum | 432 | **verified** (fields +0x10, +0x18) |
| `gSpriteCoordOffsetX` / `Y` | 0x2021BC8 / 0x2021BCA | Not checked | 21 / 24 | unverified (not used by Plan B; the overlay anchors on the fixed player sprite) |

## Flags, vars and the safe point (Phase 3 Task 6, 2026-12-04)

Probe *Run checks* in Chrome (`/dev/probe?badges=0`), stepped mode, 30/30 checks passed. Extra observations were made from the probe page's console with the same core. No static-reference counts were taken for these rows.

| Symbol / field | Address | Runtime evidence | Status |
|---|---|---|---|
| `SaveBlock1.flags` | ptr + 0xEE0, 288 bytes, flag *n* at byte *n*>>3, bit *n*&7 | `FLAG_SYS_POKEMON_GET` (0x828) is set in `overworld.state` (party of 2). Setting flag 0x820 alone lights only badge 1 on the trainer card's League Badges side; setting 0x827 alone lights only badge 8. Without a write, no badge flag is set, matching a save with no badges. | **verified** |
| `FLAG_BADGE01_GET`…`08` | 0x820…0x827 | As above: both ends of the range map to the first and last badge slot | **verified** |
| `SaveBlock1.vars` | ptr + 0x1000, u16 × 256 from 0x4000 | Not checked at runtime | candidate: writes refused without the DEV override |
| `sScriptContext2Enabled` | 0x3000F9C (u8) | 0 on every frame for 120 idle frames and while walking 21 frames in each direction (`overworld.state`; `host-trainer.state` walking right). 1 thirty frames after Start (menu open). In `host-trainer.state`, a Down tap moves the player one tile (y 29 → 30) into the trainer's sight: it is 1 from the next frame on, the game leaves the overworld callback at frame 181, and the battle flags become 0xC (TRAINER). | **verified** |
| `CB2_Overworld` (code) | 0x080565B5 | `gMain.callback2` equals it while idle, walking, in the Start menu and during the trainer's approach | **verified** |

`isSafePoint` is these two together: `callback2 == CB2_Overworld` and no script holding the player.
