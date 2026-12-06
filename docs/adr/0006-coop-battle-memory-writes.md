# ADR 0006: Memory writes for co-op gym battles (Phase 4, slice 1)

- **Status:** accepted, 2026-12-05. The owner agreed to it as written (CLAUDE.md: anything that writes to emulator memory or alters gameplay needs an ADR and the owner's agreement). [Amendment 1](#amendment-1-write-4-becomes-bank-2-routing-accepted-2026-12-05), which replaces write 4, was **accepted** by the owner on 2026-12-05.
- **Builds on:** [ADR 0001](0001-coop-battle-mechanism.md), the tag conversion, guest injection and bank 2 hand-over. Those writes are unchanged.
- **Evidence:** `docs/research/battle-spike.md` E7–E10 and E9b; addresses in `docs/research/address-verification.md`.

## Problem

ADR 0001's writes make a two-player tag battle. Slice 1 also needs the guest's Pokémon to earn EXP and evolve by the guest's rules. The owner decided these (design, "Decided by the owner"):

- the guest picks its own replacement after a faint (option b, 2026-12-05);
- the guest's Pokémon follow the host's Exp. Share setting (2026-12-05).

None of this works in the unmodified game. The spikes found a way to do each with RAM writes only, with no ROM patch and no save-block write.

## Decision

Slice 1 makes the writes below and no others. Each is a RAM write. None touches the save block (SaveBlock1/2, flags, vars) or the battery save.

**During the battle.** Both phones make these on the same frame, from emulator state and lockstep inputs only, so the two emulators stay identical:

| # | Write | Where | When | Spike |
| --- | --- | --- | --- | --- |
| 1 | Keep CFRU's EXP loop going into slots 3–5 | `gBattleScripting.expStateTracker` ← `CheckCurrentMonDeserving` | The award reaches `End` with the getter at slot 3 in a partner battle | E7 |
| 2 | The guest's own EXP amount for slots 3–5 | `gBattleMoveDamage` ← `guestExpGain` | Each award to a guest slot | E7 |
| 3 | The "gained N Exp. Points" number to match | Number buffers in `gBattleTextBuff3` and `gBattleBufferA`, and the expanded `gDisplayedStringBattle` | Same frame as 2 | E7 |
| 4 | The guest picks its replacement | `gBattlerControllerFuncs[2]` ← the partner controller; `gBattleStruct->switchoutIndex[0]` ← the pick | Bank 2's Pokémon has fainted and the guest has another | E9b |
| 5 | The guest's name for the partner (optional) | Whole-word rewrite in `gDisplayedStringBattle` | Each frame a message names the partner | E10 |

**After the battle**, on one phone only:

| # | Write | Where | Who, when | Spike |
| --- | --- | --- | --- | --- |
| 6 | No guest level-up evolves a host Pokémon | Clear bits 3–5 of `gLeveledUpInBattle` | The host, after the outcome frame, once the guest has stopped | E8 |
| 7 | The guest's Pokémon evolve in the guest's game | Insert `Task_BeginEvolutionScene` in `gTasks`; `gCB2_AfterEvolution` ← `CB2_ReturnToField`; `gMain.callback2` ← `CB2_BeginEvolutionScene` | The guest, in its own restored game after write-back, for each Pokémon that levelled up and can evolve | E8 |

**Rules for all of them:**

- **Validate what a partner sends.** The guest's EXP rules (level cap, game-clear flag) arrive in `BattlePrepare`. The host checks they're in range and recomputes what it can from the guest's Pokémon. Otherwise a guest could inflate its own EXP. A replacement pick must be a guest slot (3–5) that is present, healthy and not already in (`pickByte`).
- **The pick is an input.** When bank 2 faints, the guest's phone shows its picker and holds its next lockstep input until the guest chooses. The pick travels in that input, and both phones make write 4 on that frame. If the guest disconnects instead, the grace period applies as for any input. If the battle continues without the guest, the partner AI's own choice stands: write 4 isn't made, as in E9 2c (a).
- **Writes 1–5 run only in a co-op battle,** after the tag conversion and before the outcome frame. Writes 6–7 run once per battle.
- **Reading:** everything that decides a write uses `readBytes` (ADR 0005).

## Alternatives

- **A ROM patch** (EXP loop, party-menu ownership check). Rejected: it changes every player's ROM, and the memory-only route works.
- **Granting EXP at write-back** instead of in the battle (ADR 0001's first idea). Rejected: no in-battle messages, level-ups or move prompts, and the evolution check would need the level-ups anyway.
- **Replacement by Unbound's partner AI** (E9 option a). It needs no new writes, but the owner chose that the guest picks. It stays as the fallback when the guest is gone.
- **Writing `VAR_PARTNER`** for the partner's identity. Rejected: vars are in the save, and 0x5011 is Unbound's story var anyway (E10).

## Consequences

- The host's own Pokémon get exactly what a tag battle gives them. The guest's get what their own game would give, except that Exp. Share follows the host (owner's call).
- A new failure mode: a guest replacement request that isn't a faint (U-turn, Baton Pass, Eject Button) would hit the party menu's refusal, as in E9 2c. Amendment 1 handles these (E9c). Red Card and Roar ask no one, so they need nothing.
- These writes depend on Unbound 2.1.1.1's layout. A different build needs the E7, E8, E9b and E10 rows rechecked.

## Still to verify before shipping

From `docs/backlog.md`:

- E7 with a real guest: different rules, 3 Pokémon, slots 4–5;
- the guest's move-learn prompt;
- the host's EXP with and without the writes;
- write 5 in two windows;
- mid-turn replacement requests: faint, U-turn and Baton Pass done (E9c); Volt Switch, Parting Shot, Eject Button and Emergency Exit by source only;
- the iPhone bench.

## Amendment 1: write 4 becomes bank 2 routing (accepted, 2026-12-05)

**Owner, 2026-12-05:** accepted as written. The guest also picks the replacement for a mid-turn request (U-turn, Baton Pass, Eject Button), as after a faint.

**Why.** Write 4 hands bank 2 to the partner controller when its Pokémon faints. A U-turn, Baton Pass or Eject Button asks for a replacement while the Pokémon is standing, so write 4 can't see it coming. And the engine handles the request in the frame it is sent. E9c found a way to see every request before a controller does.

**Change.** Write 4 is replaced by:

| # | Write | Where | When | Spike |
| --- | --- | --- | --- | --- |
| 4 | Route each command bank 2 receives | `gBattlerControllerFuncs[2]` ← `BattleControllerDummy` (0x0802E311) while bank 2 is idle, so its next command waits. Then ← the player controller for an ordinary command, or ← the partner controller with `gBattleStruct->switchoutIndex[0]` ← the guest's pick for a forced replacement (`CONTROLLER_CHOOSEPOKEMON`, case `PARTY_MUST_CHOOSE_MON`) | From bank 2's first `CONTROLLER_CHOOSEACTION` until the outcome frame. On the outcome frame bank 2 goes back to the player controller for good | E9b, E9c |

- **ADR 0001's hand-over is kept for the intro** (it gives bank 2 to the player controller). Routing takes over from it at the first action choice.
- **The pick rule gets simpler.** The engine now waits on bank 2 until the guest picks. So the guest's phone shows its picker when the router reports a forced replacement, and the pick travels in a lockstep input as before. There's no deadline before the engine asks.
- **If the guest is gone,** the router answers with the partner AI's choice (`switchoutIndex[0]` left at 6), the same fallback as before. Untested: no run left the pick at 6.
- **Cost:** every bank 2 command runs one frame later than in the unmodified game, on both phones alike.
- **Validation is unchanged:** `pickByte` refuses any slot that isn't the guest's own, present, healthy and not already in.

**Alternatives.**

- Predicting the request from the guest's chosen move, item or ability. Rejected: it means a table of every switching move, item and ability, plus the cases where they fail (no Pokémon to switch to, Sheer Force, a fainted target). Missing one freezes the battle.
- Ending the battle cleanly on a mid-turn request. Rejected: the battle should go on.

