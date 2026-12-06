# How Unbound awards EXP (Phase 4 spike 1, static part, 2026-12-05)

The design gives the guest's Pokémon EXP **by the guest's own rules**. This file records how Unbound awards EXP, so spike 1's runtime part (Task 4) knows what to keep, and what to replace for slots 3–5.

**Sources:**

- CFRU `src/exp.c` at commit `b637a27`, which is the reference only;
- Unbound's own code, read from the owner's ROM (0x089E1C4C, the battle-script command 0x23 in the table at 0x0899FFFC). The ROM was read by a local script and never left the machine.

Where Unbound sets one of CFRU's compile-time options, the ROM decides: the bullets below say which.

## The state machine (`atk23_getexp`)

`gBattleScripting.expStateTracker` (+0x1C) steps through the states below. All `gBattleStruct` fields are reached through the pointer at 0x2023FE8.

| Value | State                      | What it does                                                                                                                                                                                                                                                                                               |
| ----- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `Start`                    | Skips if the fainted battler isn't an opponent or was already counted (`givenExpMons` +0xDF, a bit per enemy slot). Otherwise sets `expGetterMonId` (+0x10) = 0, `sentInPokes` (+0x53) = `gSentPokesToOpponent[fainted side]`, `gBattleMoveDamage` = 0 and `expValue` (+0x50) = 0 (the participants pass). |
| 1     | `CheckCurrentMonDeserving` | Skips the slot (to state 6) if it is empty, fainted or an egg, if it isn't a participant in the participants pass, or if it is a participant in the Exp. Share pass. Each skip shifts `sentInPokes` right.                                                                                                 |
| 2     | `Calculation`              | Computes the amount into `gBattleMoveDamage` (0x2023D50). This happens in the same call as states 1 and 3.                                                                                                                                                                                                 |
| 3     | `Distribute`               | Message and EVs; `expGetterBank` (+0x8F) is the bank that shows it.                                                                                                                                                                                                                                        |
| 4     | `SetStats`                 | Sends the EXP bar update to the controller.                                                                                                                                                                                                                                                                |
| 5     | `LevelUp`                  | On a level-up, sets the slot's bit in `gLeveledUpInBattle` (0x3004FD4), runs the level-up script, and puts any remaining EXP back into `gBattleMoveDamage`.                                                                                                                                                |
| 6     | `PrepareLoop`              | If EXP remains, goes back to state 4. Otherwise moves to the next slot. **Under `BATTLE_TYPE_INGAME_PARTNER` it stops at slot 3 (`PARTY_SIZE / 2`)**, so the partner's slots 3–5 never get EXP.                                                                                                            |
| 7     | `End`                      | If Exp. Share is on and not every healthy Pokémon took part, it starts the Exp. Share pass (`expValue` = 1) from slot 0. Otherwise it finishes.                                                                                                                                                            |

## The amount

The ROM uses CFRU's scaled formula (Gen 5/7), without `OLD_EXP_SPLIT`, with the new-style Exp. Share. For the Pokémon in slot `expGetterMonId`:

```
if hard level cap applies to this Pokémon:  amount = 1          (no real gain)
else:
  x = (a · b · L) / (50 · s)                                   integer division
  x = x · (2L + 10)² / ((L + Lp + 10)² · √(L + Lp + 10))       √ = integer square root
  x = x · √(2L + 10) + 1
  x = ((x · t · e · v) / 1000) · f / 10
  x = min(x × 2 in a raid, 1 640 000)
  amount = max(1, x)
```

| Term      | Value                                                                                            | Unbound's rule (ROM)                                         |
| --------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| `L`, `Lp` | Level of the fainted Pokémon (`gBattleMons`), level of the receiver                              | –                                                            |
| `b`       | Base EXP of the fainted species                                                                  | `gBaseExpBySpecies` at 0x08A7AD60 (Gen 7 yields)             |
| `a`       | 15 in a trainer battle **after the game is cleared** (flag 0x82C), else 10                       | `TRAINER_EXP_BOOST` with Unbound's game-clear gate           |
| `t`       | 15 if `IsTradedMon` (0x0804425C: the OT isn't the current player), else 10                       | **Host identity**                                            |
| `e`       | 15 with a Lucky Egg (hold effect 0x28), plus 5 per Lucky Egg level above 1 (var 0x50F6), else 10 | `VAR_LUCKY_EGG_LEVEL` = 0x50F6                               |
| `v`       | 12 if the Pokémon could have evolved by level-up already, else 10                                | –                                                            |
| `f`       | 12 with friendship ≥ 220 **after the game is cleared**, else 10                                  | –                                                            |
| `s`       | 1 in the participants pass, 2 in the Exp. Share pass                                             | New Exp. Share, on **flag 0x9F2** (CFRU's default was 0x906) |

The hard level cap is checked at 0x089E15BC: it applies when flag 0x16E0 is set and the Pokémon's level is at or above `GetCurrentLevelCap()` (0x08A10474).

## Unbound's level cap (0x08A10474)

Read by running the ROM routine in a small Thumb interpreter, with every flag, var and party combination stubbed. The caps below are with var 0x5010 = 1.

| Var 0x50DF         | Badges 0 | 1   | 2   | 3   | 4   | 5   | 6   | 7   | 8   | Game clear |
| ------------------ | -------- | --- | --- | --- | --- | --- | --- | --- | --- | ---------- |
| 1                  | 15       | 22  | 29  | 33  | 43  | 51  | 55  | 60  | 66  | 100        |
| 0, 2, 3 and others | 20       | 26  | 32  | 36  | 45  | 52  | 57  | 61  | 75  | 100        |

- **Flag 0x16E0 clear:** the cap is 100 (none).
- **Var 0x5010:** the cap stops at 40 after 4 badges (37 at 0x50DF = 1), and goes no higher, whatever the badges, until var 0x5010 ≠ 0. The table's 4-badge column already includes that step (45 and 43).
- **Var 0x50DF ≥ 3, unless flag 0x16E4 is set:** the cap is raised to the highest level in the party, counting slots 0–5. In a tag battle (`BATTLE_TYPE_INGAME_PARTNER`) it counts only slots 0–2. When flag 0x170B is set it counts only the first `party size − 3` slots: none for 3 or fewer Pokémon, slots 0–2 for 6. (Rechecked 2026-12-05 with the interpreter, difficulties 0–7 and party sizes 0–6; the first write-up said "= 3" and "slots 0–2".)

## Which reads would use the host's identity

If CFRU's loop simply continued into slots 3–5 inside the host's game, the guest's Pokémon would get:

- **The trade bonus,** `t` = 15: `IsTradedMon` compares the Pokémon's OT with the host.
- **The host's level cap:** the host's badges, difficulty and flags. At difficulty 3 or more, it is also raised by the host's slots 0–2.
- **The host's Exp. Share setting** (flag 0x9F2), and the host's game-clear flag for `a` and `f`.

The guest's own rules need instead:

- `t` = 10;
- the cap from the guest's own flags, vars and party;
- the guest's 0x82C. (Not the guest's 0x9F2: the owner chose on 2026-12-05 that the guest's Pokémon follow the host's Exp. Share setting, since the engine runs that pass only when the host's is on.)

The guest can send all of these with its Pokémon. Task 4 replaces the amount for slots 3–5 with `guestExpGain`.

## Runtime check (owner's `trainer-battle.state`, 2026-12-05)

Stepped one frame at a time, pressing A every 30 frames, until the enemy Snorunt (Lv10, species 346, base EXP 60) fainted:

- **Participants pass.** State 0 → 1 → 4 on one frame, with `gBattleMoveDamage` = 106. Then state 5, and Gible's EXP (slot 0, offset +0x24) rose from 1009 to 1115 (+106). States 1/6 then looped `expGetterMonId` 1 → 5, and the tracker reached 7.
- **Exp. Share pass** (`expValue` = 1). Slot 0 was skipped as a participant. Slot 1, Snorunt Lv9, got `gBattleMoveDamage` = 61, and its EXP rose from 729 to 790 (+61).
- **The formula above gives the same numbers:** 106 (`L` = 10, `Lp` = 12, `s` = 1) and 61 (`Lp` = 9, `s` = 2), with `a` = `t` = `e` = `v` = `f` = 10.
- **The owner's save:** flag 0x9F2 = 1 (Exp. Share on), 0x16E0 = 1 (hard cap on), 0x82C = 0, 0x16E4 = 0, 0x170B = 0; vars 0x50DF = 0, 0x5010 = 0, 0x50F6 = 0.
