# Phase 2C battle spike: evidence

Plan: `docs/superpowers/plans/2026-12-04-phase-2c-battle-spike.md`. ROM SHA-1 `b4776b82a4c7915d0fadeaa27e013523f99dfd94`, mGBA WASM with patches 0001–0004, desktop Chrome, stepped mode. Frame numbers count stepped frames after loading the state.

Fixtures (owner-made, not committed):

- `host-trainer.state`: the player stands one tile above Picnicker Kelly's line of sight (Vanillite Lv8, Smoochum Lv8). Party: Gible Lv12, Snorunt. The trace walks down for 24 frames (`?walk=down`), and Kelly spots the player.
- Synthetic guest: the valid structs of `gEnemyParty` in `trainer-battle.state`. That is one Snorunt Lv10, personality `0x000a8578`, distinct from the host's Snorunt (`0xbe225d42`).

## Start-of-battle trace (Task 2, unmodified single battle)

| Frame | Event                                                                                             |
| ----- | ------------------------------------------------------------------------------------------------- |
| 181   | `gBattleTypeFlags` gets TRAINER (0x8) while still in the overworld script (`callback2` 0x80565A9) |
| 270   | `callback2` leaves the overworld (0x800FD9D)                                                      |
| 282   | `callback2` 0x8010509; controllers 0–3 reset to 0x802E311                                         |
| 287   | IS_MASTER (0x4) added                                                                             |
| 288   | `SetControllerToPlayer` (0x802E315) in bank 0 → **anchor verified**                               |
| 308   | `callback2` = `BattleMainCB2`                                                                     |
| 309   | bank 0 idles in `PlayerBufferRunCommand` (0x802E3B5) → **anchor verified**                        |
| 315   | `gBattleMons` loaded                                                                              |

`gActiveBattler` reads 2 (= `gBattlersCount`) on **every** frame boundary. `BattleMainCB2` ends each frame by looping `gActiveBattler` over all battlers, so the value at a frame boundary says nothing about who is choosing. It is not usable for routing.

## E1: tag conversion by memory write — **pass**

`armTagConversion` clears stale flags. Then `tryConvertToTag` ORs `0x400001` (DOUBLE | INGAME_PARTNER) on frame 181, the first frame with TRAINER set, before the party is built.

- In the battle loop: flags `0x40000D`, `gBattlersCount` 4, banks `[Gible 496, Vanillite 635, partner, Smoochum 238]`. Both of Kelly's Pokémon are out at once.
- On screen: a partner trainer sprite next to the player, 4 balls on the player side and 2 on the enemy's. The partner is named "Rival B" with a red-haired back sprite: whatever `VAR_PARTNER` / `VAR_PARTNER_BACKSPRITE` hold in this save. The engine built that partner's team (species 246) into slots 3–5.
- No ROM patch, and no need to know Unbound's `FLAG_TAG_BATTLE` / `VAR_PARTNER` locations.

## E2: guest injection — **pass, after one timing fix**

- **First attempt, failed:** injecting every frame from conversion (frame 183) until the battle loop. On frame 285 the engine compacted the party (CFRU `ReducePartyToThree` path) and moved the guest from slot 3 into **slot 2, the host's half** (`gPlayerPartyCount` 3). Its backup of slots 3–5 also captured the guest, so after battle the guest struct stayed in host slot 3. That violates "host never keeps guest data".
- **Fix, passes:** inject **once on the first `BattleMainCB2` frame** (319). That is after the party build, compaction and backup, and before `gBattleMons` loads (frame ~330).
  - `checkGuestFighting`: bank 2 species 346 with the guest's personality → pass. Slot 2 stays empty.
  - At `gBattleOutcome != 0` the guest struct is still in slot 3.
  - On frame 4410, still in the battle loop, the engine restores the backed-up slots 3–5 (empty), and the host party leaves battle as `[Gible, Snorunt]`, count 2, slots 2–5 zero.
  - **Extraction must happen at the outcome frame.**

## E3: bank 2 to a human — **pass, with a sticky handover**

- The partner controller idles at **0x89FB8ED** (Unbound's own code, not in CFRU `BPRE.ld`). A transient 0x89FB095 also appears.
- Writing `PlayerBufferRunCommand` into `gBattlerControllerFuncs[2]` while it is idle (exec bit 2 clear) gives "What will Snorunt do?". Bank 2 runs the vanilla `HandleInputChooseAction` (0x802E439, the address CFRU's `battle_indicators.c` calls "Old HandleInputChooseAction").
- The game **puts bank 2 back on the partner controller** after many commands (28 times in a 3-turn battle), always at idle. Re-applying the handover on every idle frame kept the AI out:
  - The menus alternated bank 0 / bank 2 on all 3 turns (`020202`).
  - The battle ended with `gBattleOutcome` = 1 (won). That is runtime evidence for `gBattleOutcome` 0x2023E8A.
- Player-controller states seen in bank 0:
  - `HandleInputChooseAction` 0x802E439
  - 0x8032C4D (transition)
  - `HandleInputChooseMove` 0x802EA11
  - target choice 0x89F8DE1 (Unbound)
  - `HandleChooseActionAfterDma3` 0x8032B95 (matches `BPRE.ld`)
- **Routing signal:** `gBattleExecBuffer` (one pending bit per battler) is 0x1 or 0x9 while bank 0 chooses, 0x4 while bank 2 chooses, and 0x7 during shared animations. The rule: guest keys iff bit 2 is set and bit 0 is clear.

## E4: two-window lockstep — **pass (3/3 battles, 0 desyncs)**

Setup:

- `/dev/coop?role=host` in the main Chrome window and `?role=guest` in a popup, linked by `BroadcastChannel`.
- Popups, not tabs: Chrome pauses `requestAnimationFrame` in background tabs.
- The host sets up the tag battle locally (E1–E3), saves state on the first frame bank 2 is handed over, loads it itself, and sends it.
- Both windows set the clock after loading, then step one lockstep frame per animation frame with a 4-frame input delay. A memory hash is compared every 60 frames.

| Battle | Input                                                                        | Frames | Checkpoints matched | Desyncs | Speed          | Worst wait for partner |
| ------ | ---------------------------------------------------------------------------- | ------ | ------------------- | ------- | -------------- | ---------------------- |
| 1      | scripted (A every 0.5 s; the owner picked the switch-in after Gible fainted) | 5,962  | 99                  | 0       | 60 fps         | 0 ms                   |
| 2      | scripted, same as 1                                                          | 4,972  | 82                  | 0       | 60 fps         | 0 ms                   |
| 3      | owner played both windows by keyboard, including menus                       | 88,021 | 1,467               | 0       | 24 fps average | 0 ms (host)            |

- Both windows run on one machine, so "worst wait" measures pacing, not network latency. It is also a floor: a wait shorter than about one animation frame (16 ms) reads as 0.
- Battle 3's lower average speed is **not diagnosed**: the host never waited for the guest. The likely cause is Chrome throttling a covered or unfocused window. Plan B, with two devices, will measure it properly.
- Scripted battles from the same start state are near replays, which is itself evidence of determinism.

**Lab defects found and fixed while running E4:**

- The scripted player only pressed A, so it re-selected fainted Gible. It now idles outside the battle loop.
- A stale popup's `bye` ended a new battle. Each window now pins its partner by id at the first hello.

**Owner observations (battle 3):**

- **The guest is idle while the host chooses.** The engine collects choices one battler at a time (bank 0, then bank 2), and the keys follow. A "Your turn / Waiting for host…" banner, from the same rule as routing, is now in the lab.
- **Pokémon (party menu) from bank 2 opened nothing.** The synthetic guest has one Pokémon, so most likely there is nobody to switch to. **Untested** with a 2–3 Pokémon guest.
- **Cube (bag) from bank 2 opened a bag with 4 Poké Balls: the host's.** The battle runs entirely in the host's memory; only the guest's party structs are injected.

## E5: results and write-back — **pass**

- **End detection.** `gBattleOutcome` became 1 (won) in all three battles: runtime evidence for 0x2023E8A. The session reads slots 3–5 on that frame, before the engine's restore wipes them.
- **Extraction.** Host and guest extracted **byte-identical** slots 3–5 at the same end frame in all three battles.
- **Write-back.** The guest reloads its own stashed state and merges the post-battle structs into its own party by personality + OT ID, then reads them back.
  - Battles 2 and 3: written and read back. Battle 2 shows the guest's Snorunt at HP 31 → 28.
  - Battle 1 was correctly **refused**. The synthetic party's leftover junk slots share personality and OT ID 0:0, and write-back refused the ambiguous party.
  - Fix: ambiguity now only blocks a Pokémon that actually matches it (test added).
- **Host party.** After every battle, back in the overworld: `gPlayerPartyCount` 2 and **no guest personality anywhere in slots 0–5**.
- **EXP: guest Pokémon gain none.** Snorunt stayed at Lv10 with 1000 EXP across battles 2 and 3. 1000 is exactly the medium-fast total for level 10, which also confirms the plain-CFRU EXP offset +0x24. This matches CFRU `exp.c`, which loops over slots 0–2 only under `INGAME_PARTNER`.
- **Partner identity.** The partner shows as "Rival B" with a red-haired back sprite: whatever `VAR_PARTNER` / `VAR_PARTNER_BACKSPRITE` hold in the host's save.
- **Not observed:** a guest level-up or move-learn prompt, which can't happen without EXP.

## E6 (stretch): one-Pokémon trainers — **source evidence only**

CFRU `build_pokemon.c:435` clears `DOUBLE | INGAME_PARTNER | TWO_OPPONENTS` when the enemy has at most one usable Pokémon and the battle is not a raid or link battle ("Error prevention"). Our conversion happens before that point, so such a battle should fall back to a single battle. **Unconfirmed at runtime**: there was no `one-mon-trainer.state` fixture.

## Still open

- ~~A host with 4–6 Pokémon~~ and ~~a guest with 2–3 Pokémon~~: see E9.
- **Bag policy.** Items used by the guest come from the host's bag.

## Final-review fixes (2026-12-04)

- **Session.**
  - Stops are final: a `bye` or desync delivered during a step can no longer be overwritten by `ended`.
  - The end frame is hashed and compared.
  - Passing the partner's reported end frame without ending is a desync.
  - Inputs that arrive before `begin()` are kept.
  - The partner gets 30 s before its first input, then 5 s of silence at most.
- **Lab.**
  - Before sending `start`, the host requires that conversion and handover happened and that `checkGuestFighting` passes on the loaded battlers.
  - The guest writes back only if its end slots match the host's and at least one Pokémon came back. Otherwise it restores its own state.
  - "Restore my pre-battle state" is offered after a desync or a lost partner. Verified for the host: after the guest window closed, the restore returned to the overworld with party `[a6373e7b, be225d42]` and count 2.
  - `guest-mons` and the host setup now run once.
- **Battle 4 after the fixes:** a scripted, unattended run. The start was taken 11 frames later, so the random rolls differed and Gible did not faint.
  - 3,727 frames at 60 fps, with 63 matched checkpoints including the end-frame hash.
  - Identical end slots in both windows.
  - Write-back went through: HP 31 → 28, EXP unchanged at 1000.
  - The host's party was clean afterwards.

## E7: guest EXP by the guest's rules — **pass on 1 battle, memory writes only** (Phase 4 spike 1, 2026-12-05)

**What this covers (added after review):**

- Seen on 1 battle: Kelly, 1 guest Pokémon in slot 3, the host's 2-Pokémon party.
- **The guest's rules were the host's own.** With no `guest.state`, the guest Pokémon came from `trainer-battle.state`'s enemy party, and `readGuestRules` read the flags, vars and party of that same state (cap 20, Exp. Share on, game not cleared). Only the trade bonus differed. A guest with a different cap, Exp. Share setting or game-clear flag is untested.
- **The Exp. Share pass is the host's.** The engine runs pass 1 only if the _host's_ flag 0x9F2 is on. With the host's off and the guest's on, the guest's benched Pokémon would get nothing. With the host's on and the guest's off, the lab writes 0 and the message reads "gained 0 Exp. Points", where the guest's own game would show none. Neither was run. **Owner decision (2026-12-05): follow the host's setting.** `guestExpGain` no longer takes the guest's flag, so the "gained 0" case is gone.
- **Fresh amounts are spotted by `prevTracker`.** That was seen for slot 3 only. For slots 4–5, or after a level-up, the loop's states may pass within one frame, and the engine's amount (trade bonus included) would go through unreplaced. Rerun with `guestN=3`.

**Setup:**

- `/dev/coop?…&e7=1&e7lvl=1`; logic in `apps/web/src/lib/coop/{exp-loop,guest-exp}.ts`, lab glue in `routes/dev/coop/e7.ts`.
- Host: `host-trainer.state`, the Kelly battle (Vanillite Lv8 and Smoochum Lv8, base EXP 61).
- Guest: the synthetic guest from `trainer-battle.state`, a Snorunt Lv10. Its EXP is set 1 below Lv11 (1330), so it levels up.
- Guest rules read from the guest's state: cap 20, Exp. Share on, game not cleared.

**What the lab does each frame**, from the EXP state machine (`guest-exp.md`):

1. **Continue the loop.** When the engine stops after slot 2 (`End` with `expGetterMonId` = 3 under `INGAME_PARTNER`), set the tracker back to `CheckCurrentMonDeserving`.
2. **Replace the amount.** On the frame a guest slot's amount is calculated (`CheckCurrentMonDeserving` → `SetStats`), write `guestExpGain` into `gBattleMoveDamage`.
3. **Fix the message.** "gained N Exp. Points" was already prepared with the engine's N. Rewrite the number in three places:
   - `gBattleTextBuff3`;
   - the print command's copy in `gBattleBufferA` (bank 2);
   - the already expanded `gDisplayedStringBattle`. The number comes after "gained", so it isn't drawn yet.

**Results:**

| Check                                         | Result                                                                                                                                                                                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) The guest gets the guest's amount         | **Pass.** The engine computed 121 and 114, with the trade bonus (1.5×) because the OT isn't the host. The lab wrote 81 and 76, the formula without it. The guest's EXP rose by exactly those amounts, in both solo runs and the two-window run.                                                                                       |
| (b) The host's slots are untouched            | **Partly checked.** The host's Snorunt Lv9 got 86 per enemy in the solo run, exactly the formula with the host's rules. The host's Exp. Share gains in the two-window run weren't compared. A rerun without E7 that compares the ordered EXP changes of slots 0–2 (not frame numbers) is still to do.                                 |
| (c) Level-up and move prompts go to the guest | **Level-up: pass.** "Snorunt grew to Lv. 11" and the stats box run on bank 2's controller (`gBattleExecBuffer` = 0b100), so the turn-aware routing gives them to the guest's keys. `gLeveledUpInBattle` bit 3 was set (see spike 2). **Move-learn prompt: not seen.** Snorunt learns nothing at 11; this needs `guest-levelup.state`. |
| Message text                                  | Without the fix it shows "gained 121 Exp. P" while 81 is given. With the three rewrites it shows "Snorunt gained 81 Exp. Points!".                                                                                                                                                                                                    |
| (d) No battery save                           | **Pass.** `exportSave()` was byte-identical before and after the solo run.                                                                                                                                                                                                                                                            |
| (e) Lockstep with E7 on both sides            | **Pass.** 4,085 frames, 69 checkpoints matched, 0 desyncs, 60 fps. The last E7 log entries (the awards at f2749 and f3946 and the pass-1 continue at f4077) match in both windows. The guest's write-back shows EXP 1330 → 1487 and Lv10 → 11, and the host's party holds no guest Pokémon.                                           |

**Rerun on the shipped code (slice 1 Task 9, 2026-12-05).** Writes 1–3 now live in `lib/coop/battle-writes.ts`. Two windows, `guestN=3&e7=1&heal=0`: won, 4,202 frames on both sides, 71 checkpoints, 0 desyncs, host party clean. Slot 3 was awarded twice, 121 → 81 each time, and the guest's write-back shows its EXP 1000 → 1162 (81 + 81). **Gap seen:** on the Exp. Share pass (pass 1) the loop continued into slot 3, but no amount was written for slots 3–5, and the guest's benched slots 4–5 gained nothing. The host's benched slot 1 gained 41 on the same pass. This is the "E7 with a real guest" item in the backlog.

**Gate (plan Task 4, step 7):** no ROM patch needed so far. Still open:

- the move-learn prompt;
- `couldHaveEvolved` (spike 2);
- the Lucky Egg item ID 0xC5, which comes from CFRU's constants and isn't checked in Unbound.

## E8: evolution after a co-op battle — **a trigger works, with memory writes only** (Phase 4 spike 2, 2026-12-05)

### The host hazard (plan step 1)

`gLeveledUpInBattle` (0x3004FD4) has one bit per party slot. After a win, the host's game evolves every set slot that can evolve. The guest's Pokémon sit in slots 3–5 during the battle, and the host's own Pokémon come back to those slots at the end. So a guest level-up could evolve the host's Pokémon.

`host-six-trainer.state` doesn't exist yet. Instead the lab (`?e8host=1`) planted a copy of the host's Gible in slot 3, with its level byte set to 30 (Gabite comes at 24). It used the E7 guest primed to level up, and `?e8easy=1`, which drops the enemies to 1 HP so the battle is won.

| Frame        | What happened                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------------- |
| battle start | The engine backed up the planted Gible from slot 3; the guest went into slot 3                     |
| 2311         | The guest Snorunt levelled up: bit 3 set (`1000`)                                                  |
| 2775, 3035   | The host's Snorunts levelled up through Exp. Share: bits 1 and 2 (`1110`)                          |
| 11474        | Outcome won. The engine restored the host's slot 3 **and dropped bit 3 on the same frame** (`110`) |
| 11513        | `TryEvolvePokemon` cleared bits 1–2. Neither Snorunt can evolve at 10, so there was no scene       |
| 11528        | Back on the field. The planted Gible in slot 3 is still Gible (496)                                |

**Result:** in this battle Unbound already drops the partner slots' bits when it restores the host's party, so the host's slot-3 Pokémon didn't evolve.

The production host should still clear bits 3–5 once the outcome is set:

- It costs one write and changes nothing when the bits are already clear.
- This run covers one restore path only. CFRU has a second one, for `special 0x2F` battles, which remaps the bits.
- The lab has it as `?e8clear=1` (`clearGuestLevelUps`). It wasn't needed in this run.

### The guest trigger (plan steps 2–3)

**Candidates read from the source and the ROM:**

1. **The battle's own path:** `FreeResetData_ReturnToOvOrDoEvolutions` → `TryEvolvePokemon` → `EvolutionScene`.
   - It needs `gBattleMainFunc` and the battle callbacks, in a game that isn't in a battle any more. The guest's game is back in the field from its stash when the write-back happens.
   - **Not tried:** it would run battle code on freed battle memory.
2. **`BeginEvolutionScene`'s own setup, as memory writes.** It's what Rare Candy and evolution stones use. The ROM at 0x080CDDA8 shows it only:
   - creates `Task_BeginEvolutionScene` (0x080CDD29), priority 0, with data[2] = target species, data[3] = can cancel, data[10] = party slot;
   - sets callback2 to `CB2_BeginEvolutionScene` (0x080CDD19).

   The caller sets `gCB2_AfterEvolution` (0x300537C). **Tried, works.**

**The writes for candidate 2:**

- `apps/web/src/routes/dev/coop/e8.ts`, `triggerEvolution`;
- the task insert is `lib/coop/task-list.ts` (`insertTask`, CreateTask's list insert), with tests.

| What                   | Address               | Value                                                            |
| ---------------------- | --------------------- | ---------------------------------------------------------------- |
| A new task in `gTasks` | 0x3005090 + id × 0x28 | func 0x080CDD29, active, linked like `CreateTask`, data as above |
| `gCB2_AfterEvolution`  | 0x300537C             | `CB2_ReturnToField` 0x080567DD                                   |
| `gMain.callback2`      | 0x30030F4             | `CB2_BeginEvolutionScene` 0x080CDD19                             |

The target species comes from Unbound's evolution table, 0x099F3A7A (16 entries × 8 bytes per species; the first `EVO_LEVEL` entry).

**Runs** (`/dev/coop?role=evo`): `overworld.state`, standing in the field, as a stand-in for the guest's game after write-back. Slot 0 is Gible Lv12, triggered to Gabite.

| Check           | Result                                                                                                                                        |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| The scene plays | **Pass.** callback2 ran `CB2_BeginEvolutionScene` → `CB2_EvolutionSceneUpdate` (0x080CE711), and the screen showed "What? Gible is evolving!" |
| It finishes     | **Pass.** With A presses: `CB2_ReturnToField` → `CB2_ReturnToFieldLocal` → `CB2_Overworld` at frame 1657. Slot 0 is Gabite (497).             |
| B cancels       | **Pass.** With B pressed during the scene, it returned to the field at frame 626 and slot 0 stayed Gible (496).                               |
| Walk            | **Pass.** The player's coordinates (`gObjectEvents[gPlayerAvatar.objectEventId]`) moved 16 → 14 → 16 with Left then Right.                    |
| Save            | **Pass.** Start → Save Game → Yes: one battery write, then back on the field.                                                                 |
| Reload          | **Pass.** The battery save was re-imported and the core restarted. Continue opened Route 1 with Gabite in slot 0.                             |

**Not covered:**

- Evolutions that aren't plain level-ups: friendship, time of day, held item, move or map. `levelEvolution` only reads `EVO_LEVEL`. Production needs a port of `GetEvolutionTargetSpecies` (ROM 0x08042EC4 region, CFRU `src/evolution.c`) for the guest's Pokémon, run on the guest's side.
- A move learned on evolution, and Shedinja. Both happen inside the scene in the guest's own game, but neither was seen.
- Which slots to evolve. The guest knows from its own level-ups (E7 sees each one); the host's bit 3 is gone by the end, so it can't be read from the host.
- Lab side effect: the save test stored the lab's battery save in this browser's storage for `localhost:5173` under `unbound.gba`. Files on disk weren't touched.

## E9: party edge cases (Phase 4 spike 4, 2026-12-05)

None of this task's fixtures exist yet (`host-six-trainer.state`, `guest-three`, `loss-trainer.state`, `gym1-before.state`). Each step used a lab stand-in, named below. Lab code: `routes/dev/coop/e9.ts`.

| Step                                          | Stand-in                                                                                              | Result                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. A host with 4–6 Pokémon                    | `?hostSix=1`: copies of the host's two Pokémon fill slots 2–5 (count 6), on `host-trainer.state`      | **Pass** (two windows, 2,588 frames, 44 checkpoints, 0 desyncs, battle won). The host's 6 are back in their original order. Slots 3–5 are byte-identical to before the battle. No guest personality is left, and the party count is 6.                                                                                                                                                                                              |
| 2a. A guest with 3 Pokémon: write-back        | `?guestN=3`: the synthetic guest plus two copies with new personalities, in the guest's own party too | **Pass.** All 3 written back and read back. A first run had the copies only in what the guest sent; write-back refused them ("no matching party slot"), which is the intended refusal.                                                                                                                                                                                                                                              |
| 2b. Switching from bank 2's menu              | solo tag, `?guestN=3`                                                                                 | **Partly seen.** "Pokémon" on bank 2's menu swapped slot 3 → 4 ("Rival B withdrew Snorunt!"), but the party-menu screens weren't captured. Needs a recheck with `guest-three`.                                                                                                                                                                                                                                                      |
| 2c. **Replacing the guest's fainted Pokémon** | solo tag, `?guestN=3&weak=2` (bank 2 held at 1 HP)                                                    | **Fails with bank 2 handed to the human.** The replacement menu runs on bank 2's player controller (`gBattleExecBuffer` = 0b100), so the guest's keys get it. But choosing slot 4 or 5 says "You can't switch B's Pokémon with one of yours!", and B can't cancel: **a softlock.** With bank 2 left on Unbound's partner controller, the AI picked the replacement itself (`gBattlerPartyIndexes[2]` 3 → 5) and the battle went on. |
| 3. A loss                                     | `?e9lose=1`: the host's bench starts fainted, and banks 0 and 2 are held at 1 HP                      | **Pass** (two windows, 2,162 frames, 36 checkpoints, 0 desyncs). `gBattleOutcome` = **2**, and both windows extracted identical slots 3–5. The host whited out normally: back home, Gible healed to 36 HP, `CB2_Overworld`, no guest personality in slots 0–5. The guest's fainted Pokémon (HP 0) was accepted and written back.                                                                                                    |
| 4. Gym 1 leader                               | ROM only                                                                                              | **Static pass; runtime still to do.** Mirskle's four IDs (0x006, 0x2CF, 0x2D0, 0x2D1) are all marked double with 3, 2, 4 and 4 Pokémon. CFRU strips the tag bits only when the enemy has ≤1 viable Pokémon (`build_pokemon.c:443`), so gym 1 can be a two-on-two. Needs `gym1-before.state` for the runtime check, and to see the second `trainerbattle 0x0F` site.                                                                 |

**Decision for the owner (from 2c):** when the guest's active Pokémon faints and it has another, who picks the replacement?

- **(a) Unbound's partner AI picks.** Hand bank 2 back to the partner controller for the replacement only. Works now, with no new writes, but the guest has no say.
- **(b) The guest picks from their own screen.** The co-op layer writes the chosen slot as bank 2's answer. More memory writes, not yet tried.
- **(c) Patch the party menu's ownership check.** That's a ROM change, so it needs an ADR.

Until then, the lab's `giveBank2ToHuman` would softlock a guest with 2–3 Pokémon. **The owner chose (b) on 2026-12-05: see E9b.**

## E9b: the guest picks its replacement (2026-12-05)

**How:** CFRU's partner controller already takes a pre-chosen replacement. `PlayerPartnerHandleChoosePokemon` (`src/multi.c`) uses `gBattleStruct->switchoutIndex[side]` when it isn't `PARTY_SIZE` (6), then resets it to 6. The client does three things each frame (`lib/coop/replacement.ts`, lab glue `routes/dev/coop/e9b.ts`, `?pick=4,5`):

1. **Gives bank 2 back to the partner controller** once its Pokémon has fainted and the guest has another one able to fight (`bank2Owner`, `returnBank2ToPartner`). It waits until bank 2 is idle, like the hand-over. It has to be in place before the engine asks, because the request is handled in the frame it is sent.
2. **Writes the guest's pick** to `switchoutIndex[0]` (`replacementStep`). The engine clears `switchoutIndex` at every turn's end (`end_turn.c`), and that clear came between the faint and the request in every run. So the pick is written again whenever it reads 6, until bank 2's command buffer shows `CONTROLLER_CHOOSEPOKEMON` (0x16).
3. **Hands bank 2 back to the human** once the new Pokémon is in, through the usual `giveBank2ToHuman`.

`pickByte` refuses any slot that isn't the guest's own (3–5), present, healthy and not already in.

**Runs** (`trainer-battle.state`, Kelly; 3 cloned guest Snorunt; bank 2 held at 1 HP with `?weak=2`):

| Run | Setup                                                               | Result                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | solo, `pick=5`                                                      | Slot 3 → 5. Inconclusive on its own: the AI also picks 5 (E9 2c).                                                                                                                                                                                                                                                       |
| 2   | solo, `pick=4`                                                      | **Slot 3 → 4**, against the AI's 5, so the guest's pick was used. `monToSwitchIntoId[2]` = 4, and `switchoutIndex` was back to 6,6 afterwards. The pick was written at the faint, wiped by the end-of-turn clear, and written again. The next turn, bank 2 was back on the player controller ("What will Snorunt do?"). |
| 3   | solo, `pick=4,5`, two faints                                        | 3 → 4, then 4 → 5. Won (outcome 1). Slots 3–5 held all three guest Pokémon (HP 0, 0, 31).                                                                                                                                                                                                                               |
| 4   | **two windows**, `pick=4,5`, `heal=0` (host's lead kept at full HP) | 3 → 4 → 5 in lockstep. 4,507 frames, 76 checkpoints matched including the end hash, 0 desyncs, worst wait 0 ms. Won. The host's party held no guest Pokémon, with slots 3–5 unchanged. The guest wrote back all three, read back correctly.                                                                             |

**Not covered:**

- **Mid-turn switch requests for bank 2:** U-turn, Volt Switch, Baton Pass, Parting Shot, Eject Button, Red Card. They ask bank 2 for a Pokémon while it isn't fainted, so step 1 doesn't fire, and the player controller's menu would refuse the guest's Pokémon as in 2c. **Solved by E9c,** which also replaces steps 1–3.
- The voluntary switch from bank 2's action menu was seen working in E9 (3 → 4) but not rechecked here.
- When the guest picks, the lab takes the pick from the URL. In the product the guest chooses on its own screen, and the pick has to reach both phones before the engine asks (ADR 0006).
- `switchoutIndex` and `monToSwitchIntoId` are read from CFRU's struct layout, and these runs bear them out. A stale `CONTROLLER_CHOOSEPOKEMON` left in bank 2's buffer at the moment of a faint would make the pick count as already used, and the AI would pick. Not seen.

## E9c: every forced replacement, by routing bank 2's commands (2026-12-05)

**Problem.** E9b hands bank 2 to the partner controller when its Pokémon faints. A U-turn, Baton Pass or Eject Button asks bank 2 for a replacement while its Pokémon is still standing, so nothing predicts the request, and it is handled in the frame it is sent.

**How.** The client parks bank 2 between commands and looks at each command before any controller sees it (`lib/coop/bank2-router.ts`, lab glue `routes/dev/coop/e9c.ts`, `?route=4,5`):

1. **Park.** When bank 2's controller is idle (the player controller or the partner controller) and no command is waiting, set `gBattlerControllerFuncs[2]` to FireRed's `BattleControllerDummy` (a bare `bx lr`, the same function the game parks every battler on before a battle). A command sent to a parked bank 2 waits: its bit in `gBattleControllerExecFlags` stays set, and the battle waits with it.
2. **Route.** At the next frame boundary, look at the waiting command in `gBattleBufferA[2]`:
   - `CONTROLLER_CHOOSEPOKEMON` (0x16) with case `PARTY_MUST_CHOOSE_MON` (1) is a forced replacement. Write the guest's pick to `switchoutIndex[0]` and hand bank 2 to the partner controller, which sends that Pokémon in (E9b).
   - Anything else goes to the player controller, driven by the guest's keys. That includes a voluntary switch from the action menu (case 0, which allows Cancel).
3. **Start late and stop on time.**
   - The battle intro sends bank 0's and bank 2's Pokémon out together, and a parked bank 2 stalled it (first solo attempt). So routing starts at bank 2's first `CONTROLLER_CHOOSEACTION` (0x12), and the usual hand-over (`giveBank2ToHuman`) runs until then (`routingStarted`).
   - Routing stops at the outcome frame: bank 2 goes back to the player controller for good (run 4).

The pick is no longer a race. In E9b the pick had to be in place before the engine asked, and the end-of-turn clear kept wiping it. Here the engine asks first and then waits on bank 2 for as long as the pick takes. Both emulators park, wait and route on the same frames, so lockstep holds.

**Which requests take this path** (CFRU source, reference only; Unbound's scripts weren't read from the ROM):

- **Through `openpartyscreen BANK_SWITCHING`, so case 1:**
  - faints;
  - Baton Pass, U-turn, Volt Switch, Flip Turn and Parting Shot (all `BS_127_BatonPass`);
  - Eject Button;
  - Emergency Exit and Wimp Out.
- **Through `forcerandomswitch`, which asks no controller:** Red Card, Roar, Whirlwind, Dragon Tail and Circle Throw. They need no pick and no routing.

**Runs** (`trainer-battle.state`, Kelly; 3 cloned guest Snorunt; `?move1=` puts a move in each clone's first slot):

| Run | Setup                                                      | Result                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | solo, `route=4,5`, `weak=2`                                | One faint at f2686, case 0x1: **slot 3 → 4**, against the AI's 5. Won at f4699.                                                                                                                                                                                                                                                                                                     |
| 2   | solo, U-turn (`move1=0x1BA`), `route=5`                    | Forced replacement at f2224, case 0x1, while slot 3 was at full HP (31/31) and its U-turn PP had gone 20 → 19. **Bank 2 → slot 5.**                                                                                                                                                                                                                                                 |
| 3   | solo, Baton Pass (`move1=0xE2`), `route=4`                 | Forced replacement at f3071, case 0x1; slot 3 alive at 28 HP, PP 19. **Bank 2 → slot 4.**                                                                                                                                                                                                                                                                                           |
| 4   | two windows, U-turn, `route=5,4`, `heal=0`                 | 3 → 5 by U-turn at f1939 on both sides. 3,157 frames, 53 checkpoints matched, guest written back. **But the host never left the battle:** bank 2 was still parked with a `0x10` (print string) waiting after the outcome, because the session ends on the outcome frame and nothing routed after it. The game's party restore never ran, and the host's party kept 3 guest Pokémon. |
| 5   | run 4 again, after the fix (release bank 2 at the outcome) | Same frames and hashes. **Host party clean and in order, slots 3–5 unchanged**; guest written back and read back. Identical in a popup and in two tabs.                                                                                                                                                                                                                             |
| 6   | two windows, two faints, `route=4,5`, `weak=2`, `heal=0`   | 3 → 4 at f1843, 4 → 5 at f3881. 4,567 frames, 77 checkpoints matched, 0 desyncs. Won. Host party clean; guest HP 0, 0, 31 written back.                                                                                                                                                                                                                                             |

**Rerun on the shipped code (slice 1 Task 9, 2026-12-05).** Routing and the guest's pick now live in `lib/coop/battle-writes.ts`. The pick travels in the guest's key words (bits 16–18) and counts only on a frame the guest owns. Two windows each:

| Run                                    | Result                                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route=4,5&weak=2&heal=0`              | One faint (3 → 4); the battle was won at f3963 before a second. 67 checkpoints, 0 desyncs, host clean, guest HP 0, 31, 31 written back. Task 8's change of input timing made this battle play out differently from run 6. |
| `route=4,5&e9lose=1`                   | Two faints, two picks, lost (outcome 2) at f4104. 69 checkpoints, 0 desyncs, host clean, guest HP 0, 0, 0 written back.                                                                                                   |
| U-turn, `move1=0x1BA&route=5,4&heal=0` | 3 → 5 by U-turn (slot 4 untouched, HP after 28, 31, 28). Won at f4323, 73 checkpoints, 0 desyncs, host clean.                                                                                                             |

The router's per-frame reads are now one `readBytes` of EWRAM 0x2022BC4–0x2023FEC and one of `gBattlerControllerFuncs` (`battle-frame.ts`).

**Not covered:**

- **Requests that weren't run:** Volt Switch, Flip Turn, Parting Shot, Eject Button, Emergency Exit and Wimp Out. CFRU sends them through the same command as runs 2 and 3. Red Card and the other forced switches weren't run either.
- **The voluntary switch** goes to the player controller as before; it wasn't driven in these runs (E9 saw it work).
- **One frame per command.** Each bank 2 command runs one frame later than in the unmodified game. Both emulators do the same, so it costs only time.
- **Reads per frame.** The lab reads four scattered values each frame with `readBytes`. On a phone that may cost too much (ADR 0005). Slice 1 should read the EWRAM values in one block (`gBattleBufferA[2]` to `gBattleOutcome` is under 4 KB), plus `gBattlerControllerFuncs[2]` from IWRAM.
- **Lab procedure.**
  - A guest tab left over from an earlier run joins the next one and desyncs it. Close old guest windows and tabs between runs.
  - Separately, three early popup runs stalled within the first 45 frames (the guest stopped sending input). The cause wasn't found. Later popup runs with the same URL and two-tab runs all worked.

## E10: the guest's name and back sprite (Phase 4 spike 5, 2026-12-05)

**Where the partner's identity comes from: not known for Unbound.**

- In CFRU's source, the text code (`B_TXT_PARTNER_NAME`, `battle_strings.c:879`) reads `VAR_PARTNER` each time a message is built. The back sprite (`LoadPartnerBackspriteIndex`, `multi.c:619`) reads `VAR_PARTNER_BACKSPRITE`. CFRU's defaults for these are vars 0x5011 and 0x5012.
- **In Unbound, 0x5011 is the story var, not the partner** (`gExpandedVars` in `address-verification.md`: 18 on `host-trainer`). E10 first read it as the partner var. The value 0x12 it found is the story value, and that's why trainer 0x12's name never appeared.
- What the game printed was "Rival B", where "B" is the host's **rival name** (SaveBlock1 + 0x3A4C). Seen on 1 battle (Kelly, `trainer-battle.state`).
- Where Unbound keeps its partner's trainer and back sprite is still to be found, in the ROM's version of those two functions. Unbound's expanded vars are saved, so if it is a var, writing it is ruled out.

**Name: works with RAM writes only** (`?e10=<name>`, `routes/dev/coop/e10.ts`):

- Each frame, the partner's name is rewritten as a whole word inside `gDisplayedStringBattle`, after the game expands a message and before it's drawn. This is E7's technique.
- Name looked for: the host's rival name (the lab first also looked for `gTrainers[var 0x5011]`'s name, wrongly; see above).
- The send-out line showed **"Rival Mika sent out Snorunt!"**.
- The intro ("You are challenged by Picnicker Kelly!") and the end-of-battle texts don't name the partner.
- "Withdrew" lines go through the same buffer (E9 showed "Rival B withdrew Snorunt!") but weren't rechecked here.
- The class word "Rival" stays. It could be dropped the same way.
- **The host's vars 0x5000–0x51FF were byte-identical before and after the battle:** nothing was written there.

**Back sprite: no way found yet.**

- The partner's back pic is chosen when the sprite loads, from a source not yet found in Unbound (see above), so the guest sees the host's rival sprite. Once the source is known, a RAM-only way may exist; recheck then.
- Not tried: writing another back pic's decompressed tiles and palette into the partner sprite's VRAM after it loads. That's RAM, not the save, but it needs the pic table and an LZ77 decoder.
- Per the plan, slice 1 ships with the host's save's partner sprite and the guest's name patched in the text.

## E11: stepped-mode speed (Phase 4 spike 6, 2026-12-05)

**The bench:** `/dev/bench` (dev only).

- It loads `trainer-battle.state`, or a `.state` picked on the phone.
- It steps 1,800 frames, one per display frame, with A pressed every 30 frames.
- It reports `frameStats` (`lib/emulator/bench.ts`, nearest-rank percentiles) for the time each `stepFrames(1)` takes, and for the time between display frames.

| Device / browser | Per step: mean · p50 · p95 · over 16.7 ms    | Per display frame: mean · p50 · p95 |
| ---------------- | -------------------------------------------- | ----------------------------------- |
| Mac, Chrome 158  | 5.7 · 5.7 · 7.0 ms · 0                       | 16.7 · 16.7 · 18.6 ms               |
| Mac, Safari      | not run: the browser tools only drive Chrome |                                     |
| iPhone (owner)   | pending                                      |                                     |
| iPhone (partner) | pending                                      |                                     |

In the display column, "over 16.7 ms" (903 of 1,799) is vsync jitter around 16.67 ms, not dropped frames: the mean is 16.7.

**The lab's 24 fps (E4 run 3): it didn't come back.**

- Three two-window battles today ran at 60 fps with 0 ms worst wait: E7 (4,085 frames) and E9 (2,162 and 2,588 frames). They were scripted, with the host tab and the guest popup both visible.
- Run 3 was the only manual one: the owner played both windows by keyboard and moved focus between them.
- Likely cause (**not confirmed**): the browser slows a hidden or covered window's display callback, and the visible window waits for it in lockstep.
- Profiling a manual run is left for the owner's two-phone test, where each phone shows only its own window.

**Checkpoint (plan step 7):** waits for the phone numbers. If either phone's p95 per step is over 16.7 ms, the options are:

- accept a slower battle;
- a new core patch that runs the lockstep frames inside the emulator.

That choice is the owner's.

## E12: late conversion and the trainer ID (slice 1 Task 1, 2026-12-05)

**Why.** The app runs the emulator free, not stepped. Its host notices a trainer battle by peeking `gBattleTypeFlags` once per display frame, so it converts a frame or more after TRAINER is first set. E1 always converted on that first frame.

**How.** Lab `?role=solo-tag&walk=down&handover=0x089FB8ED&guestN=3&weak=1,3&convertLate=k` on `trainer-battle.state` (Picnicker Kelly). `convertLate=k` skips `tryConvertToTag` until k frames after the first TRAINER frame. Each run was played to the end with A presses, then stepped until `callback2` was back on `CB2_Overworld`.

| k   | TRAINER set | Converted | Opponent read | Mid-battle                                              | Outcome        | After the battle                          |
| --- | ----------- | --------- | ------------- | ------------------------------------------------------- | -------------- | ----------------------------------------- |
| 0   | f181        | f181      | 0x2           | flags 0x40000D, 4 battlers, guest species 346 in bank 2 | 1 (win), f2479 | overworld, party count 2, slots 2–5 empty |
| 5   | f181        | f186      | 0x2           | same                                                    | 1, f2479       | same                                      |
| 30  | f181        | f211      | 0x2           | same                                                    | 1, f2479       | same                                      |
| 80  | f181        | f261      | 0x2           | same                                                    | 1, f2479       | same                                      |

**Result.** Converting up to 80 frames late behaves exactly like converting on the first frame: same flags, same battlers, same end frame, host party clean. The battle loop starts at f319 in every run, so the window is at least 80 frames (1.3 s) for this trainer. No failing k was found; values past 80 weren't tried, since the engine builds the party around f285 and the app only needs a few frames. Slice 1's host detection (Task 12) may convert within 80 frames of TRAINER.

**Trainer ID.** `gTrainerBattleOpponent_A` read 0x2 at conversion in every run, which is `gTrainers` entry 2, "Kelly" (already verified; see `gym-leaders.md`). A gym leader's ID at runtime still needs `gym1-before.state`.

**Addendum: a setup in progress (Task 14, 2026-12-05).** The E12 runs cleared `gBattleTypeFlags` before walking, so they never met the flags a real save holds: TRAINER | IS_MASTER (0xC), left over from its last trainer battle (see `address-verification.md`). Slice 1's first desktop run offered a battle on the plain overworld because of them, and its "offered" latch never reset. Watched in the app, free-running, from `host-trainer.state` walking down into Kelly's sight (display-frame resolution):

| Frame | `gBattleTypeFlags` | `callback2`     | `gTrainerBattleOpponent_A` |
| ----- | ------------------ | --------------- | -------------------------- |
| 0     | 0xC (left over)    | `CB2_Overworld` | 4 (left over)              |
| 2     | 0xC                | `CB2_Overworld` | 2 (Kelly)                  |
| 154   | 0x8                | 0x080565A9      | 2                          |
| 243   | 0x8                | 0x0800FD9D      | 2                          |
| 260   | 0xC                | 0x08010509      | 2                          |
| 281   | 0xC                | `BattleMainCB2` | 2                          |

So the host detects a setup as TRAINER set and IS_MASTER clear: a window of about 106 frames here, longer than the 80 frames late conversion was proven for. The opponent is written about 150 frames earlier, so it is current by then.

## Slice 1 desktop run (Task 14, 2026-12-05)

**How.** The shipped app, not the lab: two tabs of the dev build (`localhost:5174?anyTrainer=1` as host Misty, `127.0.0.1:5174` as guest Ash) in one room, against the real Go server (`UT_DEV_ANY_TRAINER=1`, its own Postgres database). The host loads `host-trainer.state` and walks into Picnicker Kelly's sight; the guest loads `overworld.state` (two healthy Pokémon, so it picks one). Both press A every 160 ms through the app's keyboard path. Kelly is gym 0 here, so no campaign event is expected.

**Bugs the first runs found** (each fixed test-first on this branch):

1. **An offer on the plain overworld.** Every save keeps TRAINER | IS_MASTER (0xC) after a trainer battle, so TRAINER alone offered a battle at once, and the "offered" latch never reset. Detection now needs TRAINER without IS_MASTER (E12 addendum).
2. **Checksum mismatch at frame 660.** A key release went to the core between the session's `setKeys` and its frame, changing that phone's frame only. During a battle the keys now reach the game through key words alone.
3. **The guest stuck before the end.** The host sent its result before its last input batch; the server, already RESOLVING, refused the batch, and the guest never reached the end frame. The session now flushes first, and the server relays input while RESOLVING.

**Results after the fixes:**

| Run                                                                            | Server row                                     | Host                                                                                                        | Guest                                                                                                                             |
| ------------------------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Win                                                                            | COMPLETED, outcome 1, gym 0; no campaign event | "Won together!"; party slots 3–6 empty; back on `CB2_Overworld`                                             | "Won together!"; the picked Pokémon written back, EXP 1009 → 1151, HP 36 → 34; the one left home unchanged; back on the overworld |
| Disconnect past the grace (guest's socket closed, reconnects refused for 35 s) | DISCONNECTED, "guest disconnected"             | countdown from 25 s, then called off; rolled back to the setup, which goes on as a solo battle; party clean | on reconnecting, called off; party byte-identical to before; overworld                                                            |
| Reload within the grace (guest page reloaded mid-battle)                       | FAILED, "reloaded"                             | called off, rolled back                                                                                     | the reloaded page starts from its own save (correct), but shows no message                                                        |
| Forced mismatch (`?corruptChecksumAt=120` on the guest)                        | FAILED, "checksum mismatch at frame 120"       | called off, rolled back, party clean                                                                        | called off, party byte-identical to before                                                                                        |

After the final review, a reloaded page says "Your co-op battle was called off when this page reloaded.", and the partner sees "{name} left the battle."

**The instrumented win:** both sides ended on frame 2728 with outcome 1; each sent 46 checksums (every 60 frames and the end frame), all equal. The worst stall while running (no frame advanced between two display frames) was 37 ms on the host and 36 ms on the guest, on one desktop with a local server. Phone and remote numbers are the owner's run (Task 15).

**The battle clock.** Both phones run the battle on mGBA's fake-epoch clock, which reads `(epoch + frameCounter × frameCycles × 1000 / frequency) / 1000` seconds (thenick775/mgba `62cc191`, `src/core/interface.c:42`). `frameCounter` counts from power-on and is saved in the state (`src/gba/video.c:453`, `:468`), so both phones read the same counter after loading the start. The host therefore sends `epoch = now − frameCounter × 16.743 ms`: the game's clock reads the real time when the battle starts, and both sides still agree. An epoch of plain `now` would run the clock ahead by however long the game had been running. Source reading, not runtime-checked.

## First phone playtest findings (2026-12-07)

The owner and their brother fought Mirskle together on two laptops over the Cloudflare tunnel. Four reports; this section holds the evidence for each fix.

**1. The guest never chose its move: fixed.** After the guest picked Fight, the move was used at once, every turn. Lab trace (`/dev/coop?role=solo-tag&walk=down&route=auto&handover=0x089FB8ED&guestN=2`, `host-trainer.state`), bank 2 per frame:

| Frame | `gBattleExecBuffer` | `gBattlerControllerFuncs[2]`     | `gBattleBufferA[2][0]` |
| ----- | ------------------- | -------------------------------- | ---------------------- |
| 808   | 0x4                 | 0x802E439 `HandleInputChooseAction` | 0x12 CHOOSEACTION   |
| 841   | 0x0                 | 0x89FB095 (Unbound, transient)   | 0x12                   |
| 842   | 0x4                 | 0x89FB8ED partner idle           | 0x14 CHOOSEMOVE        |
| 844   | 0x0                 | 0x802E311 parked                 | 0x14 (answered)        |

As bank 2's action completes, Unbound puts it back on its partner controller, in the same frame the engine sends the move request; the router left a pending command on the partner controller alone (meant only for forced replacements it hands over itself), so the partner AI chose the move. The router now takes any ordinary command back from the partner controller. After the fix, same run: frame 842 → player controller, 848 `HandleInputChooseMove` 0x802EA11 waiting for input, 881 Unbound's target choice 0x89F8DE1. In the app, on the owner's `gym1-before` save against Mirskle (dev build, two tabs): the guest's move menu and target choice both waited for the guest's keys.

**2. Slow, jumpy battle and catching-up sound: cause found, not fixed.** Ownership follows `gBattleExecBuffer` alone, so the guest owns every frame where bank 2 has a pending command and bank 0 doesn't, including bank 2's animations. In the Mirskle run's guest trace (polled, so a lower bound), 14 hand-overs to the guest: 2 were input requests (0x12, 0x14), 12 were animations and data commands (0x02, 0x0A, 0x18, 0x1D, 0x23, 0x2B, 0x2D, 0x33). Each hand-over costs both players a network round trip, and the side that falls behind then runs up to `CATCH_UP_MAX` (4) frames per display frame, which speeds its sound up.

**3. Story not shared: as designed.** The gym 1 recipe isn't verified yet. The four exported saves from the playtest are before-only: each player's "before" and "after" files are byte-identical and none has badge flag 0x820.

**4. The guest's replacement picker is the app's, not the game's: as designed (E9b).** The owner now wants the in-game party menu; that is its own change.
