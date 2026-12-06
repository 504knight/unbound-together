# Gym leader trainer IDs — Pokémon Unbound 2.1.1.1 (Phase 4 spike 3, 2026-12-05)

The server needs to recognise a gym leader battle from the trainer ID the host's game reports. This file records how the IDs were found. The table itself is in `apps/web/src/lib/campaign/gym-leaders.ts`, and contains numbers only, never ROM bytes.

## How a leader battle starts

The leader scripts sit just before the badge scripts in `gym-recipes.md`. After the "do you want to battle" exchange, each one runs:

1. `setvar 0x8000 <gym>`;
2. `callasm 0x09ECA98D`, a Thumb routine at 0x09ECA98C;
3. `trainerbattle 3 0x800D …`: the trainer ID is taken from var 0x800D (`gSpecialVar_LastResult`, 0x20370D0), not written in the script.

Gym 1 has two battle sites, both with `setvar 0x8000 1` (0x09E726CF and 0x09E726E8). An earlier `callasm 0x09ED1C09` result in 0x800D, compared with 30, picks between `trainerbattle 3` and `trainerbattle 0x0F`. What 0x0F does in Unbound is not checked; spike 4 (Task 6) watches the gym 1 battle.

## The routine at 0x09ECA98C

- It reads var 0x8000, and switches on gym 1–8 through `__gnu_thumb1_case_uqi` (0x09E95E18).
- Each case reads var 0x50DF through `VarGet` (called through `_call_via_r3`).
- It then stores one of four trainer IDs in 0x800D.
- For gym 1 at 0x50DF = 2 only, it also compares a value from 0x09ED1BB8 (a loop over the party) with 39. At 40 and above it picks the same ID as 0x50DF = 3.

A small Thumb interpreter (local, in the scratchpad) ran the routine for every gym, 0x50DF = 0–5, and party values 0–100. Values 4 and 5 give the same ID as 0. The results:

| Gym | Leader   | 0x50DF = 0 | 1     | 2                    | 3     | Battle site |
| --- | -------- | ---------- | ----- | -------------------- | ----- | ----------- |
| 1   | Mirskle  | 0x006      | 0x2CF | 0x2D0 (0x2D1 at 40+) | 0x2D1 | 0x09E726CF  |
| 2   | Véga     | 0x19F      | 0x2D2 | 0x2D3                | 0x2D4 | 0x09E72BEF  |
| 3   | Alice    | 0x014      | 0x2D5 | 0x2D6                | 0x2D7 | 0x09E72E30  |
| 4   | Mel      | 0x1A0      | 0x2D8 | 0x2D9                | 0x2DA | 0x09E7309C  |
| 5   | Galavan  | 0x1A2      | 0x2DB | 0x2DC                | 0x2DD | 0x09E731CE  |
| 6   | Big Mo   | 0x1A3      | 0x2E1 | 0x2E2                | 0x2E3 | 0x09E7336A  |
| 7   | Tessy    | 0x1A1      | 0x2DE | 0x2DF                | 0x2E0 | 0x09E7352A  |
| 8   | Benjamin | 0x1A4      | 0x2E4 | 0x2E5                | 0x2E6 | 0x09E73665  |

## Cross-checks

- **Trainer table.** All 32 IDs are entries of `gTrainers` (0x0823EAC8) with trainer class 0x54, one name per gym.
- **Runtime.** `gTrainerBattleOpponent_A` (0x20386AE) read 2 in the Picnicker Kelly battle, and `gTrainers` entry 2 is "Kelly". This checks the address and the table, not a leader ID yet.
- **Not yet checked at runtime:** a leader battle. With `gym1-before.state`, gym 1 at the owner's 0x50DF = 0 must read 0x006.

## What it means for co-op

- **Double battles.** Gyms 1 and 5 are double battles in the trainer data (`doubleBattle` = 1) at every difficulty. The tag conversion meets a leader that already fields two Pokémon there.
- **Party sizes.** Gym 1's party has 2–4 Pokémon depending on 0x50DF; gyms 6–8 have up to 6.
- **The server's check.** A battle is a gym N battle if the reported opponent is one of gym N's four IDs. The server keeps its own copy of this table.
