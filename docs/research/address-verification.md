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
| `gSpriteCoordOffsetX` / `Y` | 0x2021BC8 / 0x2021BCA | See "Movement speed, animation and camera" below | 21 / 24 | **verified** (smooth partner Task 1) |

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

## Overworld sprite and palette (partner sprite Task 1, 2026-12-04)

Chrome `/dev/probe` on `overworld.state`, read from the page console with the probe's core in stepped mode. Inputs were set with `setKeys`, and the time of day with `setRtcFakeEpoch`. Static refs are aligned 32-bit literals in the ROM, as above. Screenshots were not kept.

| Symbol / field | Address | Runtime evidence | Static refs | Status |
|---|---|---|---|---|
| `EventObject.spriteId` | event object + 0x04 | 0 for the player, and `gSprites[0]` is the player's sprite (the rows below move with input) | (via `gEventObjects`) | **verified** |
| `gSprites` | 0x202063C, stride 0x44 | `gSprites[0]`: `inUse` set, `callback` 0x805B3B9 (ROM), `oam` shape 0 / size 2 (**32×32**), `tileNum` 0, `paletteNum` 0, `centerToCornerVec` (−16, −16) | 1461 | **verified** |
| `Sprite.anims` / `images` / `animNum` / `animCmdIndex` | +0x08 / +0x0C / +0x2A / +0x2B | `anims` 0x83A3470 and `images` 0x8EC0FF0 point into ROM. `anims[animNum][animCmdIndex]` is an `AnimFrameCmd`: `imageValue` = low 16 bits, `hFlip` = bit 22. Facing east gave frame 2 with `hFlip` 1, facing west frame 2 with `hFlip` 0. | — | **verified** |
| Frame tiles = `images[imageValue]` (`{u32 data, u16 size}`, 8-byte stride) | ROM | Walking and running in all 4 directions and walking into a wall, sampled every frame: the 512 bytes at `data` (uncompressed 4bpp, 32×32) equal OBJ VRAM at `0x06010000 + tileNum*32`. When `imageValue` has just changed, VRAM still holds the previous frame for exactly 1 frame. Walking uses frames 0–11 (8 frames per step); running uses 12–17. | — | **verified** |
| `Sprite.template` | +0x14 | 0x3007DB4, IWRAM stack: stale after `CreateSprite`, so **not usable** | — | not usable |
| Object-event palette table | 0x8EB9E9C, 255 × `{u32 data, u16 tag, u16 pad}`, zero entry after | Tags 0x1100–0x11FE. Tag 0x1100 → 0x8EF66C8: 32 uncompressed bytes equal OBJ palette RAM slot 0 (`0x05000200`) at 09:00 and 13:00 | 3 | **verified** |
| Object-event graphics info (layout) | `paletteTag` +0x02, `anims` +0x18, `images` +0x1C | 0x83A3BB0 (entry 0 of FireRed's pointer table 0x839FDB0) has the live sprite's `anims` and `images` and tag 0x1100. Eight more structs share those images with tags 0x1100 and 0x117B–0x1181 (looks that differ only by palette). | 0 refs to 0x839FDB0 as data: Unbound selects tables in code | **verified** (layout); the table route is **not used** |
| Overworld palette tint | OBJ palette RAM | At 18:00, 21:00, 01:00 and 05:00 slot 0 no longer equals any ROM palette, so Unbound tints overworld sprites by time of day. A per-channel linear fit (`live = a·rom + b` over colours 1–15) of every table palette to the live slot picks tag 0x1100 every time: error 0–3.7 versus at least 392 for the next palette with different colours. | — | **verified** (one save, default look) |

No RAM array maps OBJ palette slots to tags: neither IWRAM nor EWRAM has a 16-entry run of tags and 0xFFFF.

**Customised looks and `gPlttBufferUnfaded` (2026-12-04, owner's save with a customised boy).** The customised player uses the default sprite sheet (`images` 0x8EC0FF0, frame 0x8EF3EC8, VRAM equal), but colours 1–10 of OBJ palette slot 0 differ from every ROM palette: Unbound builds them in RAM. The only copies are 0x20373F8 and 0x20377F8, which are FireRed's `gPlttBufferUnfaded` (0x20371F8) and `gPlttBufferFaded` (0x20375F8) plus 0x200 (the OBJ half).

| What | Address | Evidence | Status |
|---|---|---|---|
| `gPlttBufferUnfaded` | 0x20371F8, 0x400 bytes | Default look (fixture): OBJ slot 0 equals the ROM palette 0x8EF66C8 at 13:00 and at 21:00, while hardware slot 0 is tinted at 21:00. Customised look: slot 0 holds the custom colours. | **verified** (two looks) |

ADR 0003 therefore sends these unfaded colours, and no longer fits palettes.

## Movement speed, animation and camera (smooth partner Task 1, 2026-12-04)

Runtime, stepped mode, `overworld` fixture at 13:00, one frame per read. On this save running is the default (B walks).

| What | Address / rule | Evidence | Status |
|---|---|---|---|
| Frames per tile | walk 16, run 8 | Tile changes every 16 frames holding B (1 px/frame), every 8 without (2 px/frame), across 3–5 steps per direction | **verified** (walk, run); bikes and surf **unobserved** (not reachable on the fixture) |
| `gEventObjects[id].movementActionId` | +0x1C | Walk: 17 up, 18 left, 19 right (16 down by FireRed's layout). Run: 61 down, 62 up, 63 left, 64 right. Bump into a wall: 33–35 (no tile change). Turn on the spot: 41–44 for 8 frames | **verified** (ids listed) |
| `gPlayerAvatar.flags` DASH | +0x00 bit 0x80 | Set while running (0x81), clear while walking (0x01) | **verified** |
| `gPlayerAvatar.tileTransitionState` | +0x03 | 0 at rest, 2 on the frame a step starts, 1 during it | **verified** |
| Player animation table | `gSprites[].anims`, here 0x83A3470 | 0–3 face S/N/W/E (one frame). 4–7 walk: 4 cmds × 8 frames (one loop = 2 steps). 8–11 fast (4 × 4; used when turning). 12–19 faster and fastest. 20–23 run: 3+5+3+5 frames (one loop = 2 steps). East is west flipped (bit 22). While walking `animNum` is 4 + direction; while running, 20 + direction. The first step after standing starts at cmd 2 (the loop's second half); back-to-back steps then alternate cmd 0, cmd 2 (walk and run, left and right, and a second start after stopping) | **verified** (walk, run) |
| `gSpriteCoordOffsetX` / `Y` | 0x2021BC8 / 0x2021BCA | `gSprites[player].pos1 + offset` = (120, 72), the fixed player sprite position. At rest, `K = offset + 16 × tile` stayed (528, −392) after running right and walking down. Mid-step, `(K − offset) / 16` glides 1/8 tile per frame running and 1/16 walking, while `currentCoords` is already the destination | **verified** (one map) |

The move from "unverified" to "verified" for `gSpriteCoordOffsetX/Y` replaces the row in the Plan B section above.
