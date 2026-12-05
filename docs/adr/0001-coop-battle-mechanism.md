# ADR 0001: Co-op battle mechanism

- **Status:** accepted pending owner review. Phase 2C spike, 2026-12-04.
- **Evidence:** [`docs/research/battle-spike.md`](../research/battle-spike.md) and [`docs/research/address-verification.md`](../research/address-verification.md).

## Decision: **Go**, with memory writes only

Co-op NPC trainer battles run as Unbound's own tag battle, on the host's emulator. Both players run that emulator in lockstep:

1. **Convert.** When the game sets TRAINER in `gBattleTypeFlags` (still in the overworld script), OR in `DOUBLE | INGAME_PARTNER` (0x400001). No ROM patch is needed, and neither are Unbound's tag-battle flag or partner var.
2. **Inject.** On the first `BattleMainCB2` frame, overwrite `gPlayerParty[3..5]` with the guest's 1–3 Pokémon.
   - This is after the engine has built, compacted and backed up the party.
   - Earlier injection let the engine move the guest into the host's half and keep it after battle.
3. **Hand over.** Whenever bank 2 is idle in Unbound's partner controller (0x89FB8ED), set it to `PlayerBufferRunCommand` (0x802E3B5). This is sticky: the game resets it about 9 times per turn.
4. **Lockstep.** Both players run identical memory from the host's start state.
   - Keys drive the single keypad by `gBattleExecBuffer`: guest keys iff bank 2 has a pending command and bank 0 does not.
   - A 4-frame input delay, and a memory hash every 60 frames; any mismatch stops both sides.
5. **Return.** On the first frame `gBattleOutcome` ≠ 0, read slots 3–5. The guest merges them into **its own** party by personality + OT ID. The host's engine then restores its own slots, and the host keeps no guest data.

## Criteria (from the plan)

| Criterion | Result |
|---|---|
| E1–E5 pass with memory writes only | **Yes**. E2 passed after one timing fix, E3 with a sticky handover. |
| 3 full battles, 0 desyncs | **3/3**: 98,955 frames and 1,648 matched checkpoints in total. |
| Identical extraction in both windows | **Yes**, in all 3 battles. |
| Host never keeps guest data | **Yes**: no guest personality in host slots 0–5 after any battle. |

**Not chosen:**
- **ROM-patch fallback.** No step needed a code patch.
- **Stop / hybrid.** Lockstep never desynced.

## Limits of this evidence

- **One machine, two windows.** There's no network latency yet; Plan B (rooms over WebSockets) carries the real-network test.
- **The manual battle averaged 24 fps**, cause undiagnosed. The scripted ones ran at 60.
- **One fixture pair.** The host has 2 Pokémon and the guest 1 (synthetic, borrowed from an enemy party). One trainer (Picnicker Kelly, 2 Pokémon).
- **Wins only.** All 3 battles ended with `gBattleOutcome` = 1.
  - A loss or whiteout is untested, and so is the engine's restore of slots 3–5 after one.
  - Other outcomes (2 and up) are also untested.
  - The host-restore behavior in step 5 is therefore shown for wins only.
- **Guest EXP and the ROM-patch criterion.** The plan named guest EXP as a possible reason for the ROM-patch fallback. Go still stands, because EXP can be computed and granted at write-back with memory writes only. That approach is unproven, and if Phase 4 cannot make it work, the EXP-loop patch is the fallback.
- **Unbound-specific pointers.** The partner-controller idle pointer and the 0x89F8DE1 target state were observed, not read from source. A different Unbound build would need them re-checked.
- **One-Pokémon trainers.** Per CFRU source they fall back to a single battle (`build_pokemon.c:435`), consistent with the owner's ruling that they stay single-player. Unconfirmed at runtime.

## What later phases inherit

**Phase 4 (co-op battles), product decisions to make:**
- **Guest EXP.** Guest Pokémon gain **no** EXP: the engine only awards slots 0–2 under `INGAME_PARTNER`. Options: compute and grant it on write-back, or patch the EXP loop (a ROM patch, so it needs a decision).
- **Bag.** The guest's bag is not in the battle; "Cube" from bank 2 opens the **host's** bag. Options: block the bag for the guest, or bring the guest's bag along.
- **Partner identity.** The partner appears as whoever `VAR_PARTNER` names in the host's save ("Rival B" here). The guest's name and back sprite need the partner trainer data, or a write to it.
- **Turn flow.** The engine collects choices one battler at a time, so the guest waits while the host picks.
  - Ship the "Your turn / Waiting for…" banner (already in the lab).
  - Later, parallel choosing: the guest picks in a web menu and the choice is fed in when bank 2 is asked.
- **Test before shipping:** party switching from bank 2 with a 2–3 Pokémon guest, and a host with 4–6 Pokémon.

**Plan B (rooms):**
- The lab messages (`lib/coop/messages.ts`) and session (`lib/coop/session.ts`) move onto the server relay.
- Partner pinning by id becomes room membership.
- Disconnect recovery: today a 5 s silence (30 s before the partner's first input) or a `bye` stops both sides. The lab then offers each player a "Restore my pre-battle state" action: the guest's stashed state, or the host's state from before conversion. Verified for the host by closing the guest mid-battle. The guest also restores automatically when the host's results disagree or none of its Pokémon come back; in that case nothing is written back.

## Addendum: Phase 4 research spikes (2026-12-05)

The Phase 4 spikes (E7–E11 in `docs/research/battle-spike.md`) answer several of the inherited questions above, each with memory writes only:

- **Guest EXP:** answered without a ROM patch, on 1 battle (E7). The client keeps the engine's own EXP loop going into slots 3–5 and gives each guest slot the guest's own amount. Granting EXP at write-back wasn't needed. The ROM-patch fallback stays unused.
- **Partner identity:** the name can be shown by rewriting it in the battle text, with no save write (E10, 1 battle). CFRU's `VAR_PARTNER` (0x5011) turned out to be Unbound's story var, so where Unbound keeps the partner is still unknown. The back sprite still follows the host's save.
- **Test before shipping:**
  - A host with 6 Pokémon and a guest with 3 pass on lab stand-ins (E9).
  - Faint replacement on bank 2 softlocks when bank 2 is on the player controller. Unbound's partner AI handles it. Who should pick is a Phase 4 product decision.
- **One-Pokémon trainers:** still unconfirmed at runtime. Gym 1's leaders all field 2–4 Pokémon (ROM), so the rule doesn't affect gym 1.

These writes go beyond this ADR's mechanism: the EXP loop and its amount, the message rewrite, the evolution trigger, and the partner-name rewrite. Phase 4 needs a new ADR, agreed by the owner, before they ship.
