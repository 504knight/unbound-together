# Gym recipes — Pokémon Unbound 2.1.1.1 (Phase 3 Task 7, 2026-12-04)

How each gym's badge is recorded in the save, found by static analysis of the owner's own ROM.
The recipes in `apps/web/src/lib/campaign/recipes.ts` come from this file. They contain numbers only, never ROM bytes.

## Method

1. **Search.** For each badge flag 0x820–0x827, search the ROM for the `setflag` script command: bytes `29 2N 08`.
   - Each pattern has 2–38 hits, most of them coincidences in code or data.
   - One hit per badge falls in a single ascending cluster, 0x09E727D8–0x09E73679. That cluster is the gym scripts.
2. **Decode.** Decode the XSE script commands around each hit, following `call` and conditional `goto` targets.
   - The decoder handled `setflag 29`, `clearflag 2A`, `setvar 16`, `copyvar 19`, `compare 21`, `if 06/07`, `call 04`, `settrainerflag 61` and a few others.
   - It stops at the first unknown command. Unbound's `C1` is one of them.
3. **Leader battles.** These are not `trainerbattle` commands.
   - The leader script does `faceplayer` and `checkflag <badge>`. If the badge is already set, it goes to the "already won" text.
   - Otherwise it calls Unbound's own battle routine (`call 0x09E707ED` for gym 2) and checks the result in 0x800D with `compare 0x800D 1`.
   - On a win it goes to the badge script below.

The search ran on the owner's ROM with a local script. The ROM did not leave the machine.

## What each badge script writes

Every badge script has the same shape:

1. `setflag <badge>`;
2. `setflag <leader flag 0x16CD+n−1>`;
3. story writes (listed below);
4. `setvar 0x8008 n`;
5. `call 0x09E72AAB`, which dispatches on 0x8008 to `settrainerflag` for that gym's trainers;
6. movement, then the badge message (`callstd 4`) and Unbound's item-gift command `C1`, followed by `playfanfare 0x170`.

| Gym | Badge script | Badge flag | Leader flag | Other story writes                                                        | Gym trainers marked beaten (`settrainerflag`)            |
| --- | ------------ | ---------- | ----------- | ------------------------------------------------------------------------- | -------------------------------------------------------- |
| 1   | 0x09E727CE   | 0x820      | 0x16CD      | `setflag 0x18D8`, `clearflag 0x9A6`, `setvar 0x5011 21`                   | 0x0D, 0x8E                                               |
| 2   | 0x09E72C03   | 0x821      | 0x16CE      | `setvar 0x5011 32`                                                        | 0x0F, 0x10, 0x11, 0x12                                   |
| 3   | 0x09E72E44   | 0x822      | 0x16CF      | `setvar 0x5011 41`                                                        | 0x131–0x133, 0x12C–0x12E                                 |
| 4   | 0x09E730B0   | 0x823      | 0x16D0      | `clearflag 0x93D`                                                         | 0x10B, 0x113, 0x10A, 0x10C, 0x9B, 0x63, 0x1EC            |
| 5   | 0x09E731E7   | 0x824      | 0x16D1      | –                                                                         | 0x152, 0x151, 0x1D1, 0xB4, 0xB0, 0x22, 0xDE, 0x11D, 0xA8 |
| 6   | 0x09E7337E   | 0x825      | 0x16D2      | –                                                                         | 0x23, 0x24, 0x25                                         |
| 7   | 0x09E73542   | 0x826      | 0x16D3      | –                                                                         | 0x21D–0x220                                              |
| 8   | 0x09E73679   | 0x827      | 0x16D4      | `clearflag 0x1`, `clearflag 0x1605`, `setflag 0x16DD`, `clearflag 0x161A` | 0x1A6–0x1A9                                              |

Writes to temporary vars (0x8000–0x800D) are left out. They are not saved.

## What a recipe can write today

Updated 2026-12-04 (design `docs/superpowers/specs/2026-12-04-full-gym-recipes-design.md`).

- **Written, in this order:** the leader flag, the story writes from the table above in script order, then the badge flag last.
  - The badge is the recipe's marker. Written last, an interrupted apply leaves no marker, so the whole recipe runs again; every op is safe to repeat.
  - Story var 0x5011 is written with `raiseVar`: only ever up, never moving a partner back.
- **All in verified regions:** badge flags in vanilla `SaveBlock1`; leader and story flags and var 0x5011 in CFRU's expanded storage (`address-verification.md`, "Expanded flags and vars").
- **Left out, with the reason in each recipe's `skipped`:**
  - `settrainerflag`: the owner decided gym trainers stay unbeaten, so the partner can still battle them.
  - The item gift (`C1`): backlog. The bag layout is not verified, and the TM should end up in both players' bags.
  - Gym 8's `clearflag 0x1`: `FLAG_TEMP_1`, which vanilla FireRed clears on map load (`ClearTempFieldEventData`; not checked in Unbound).

## When a recipe applies

A recipe applies only once the partner has reached that gym in their own story, so no story is skipped. The applier waits, holding later events, and the panel says "Gym n: recorded when you reach it in the story".

| Gym | Badge script sets 0x5011 to | Ready when 0x5011 ≥ | Evidence (static scan of `setvar`/`compare 0x5011`, 2026-12-04)                    |
| --- | --------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| 1   | 21                          | 20                  | `setvar 0x5011 20` at 0x09E86EAE; `compare 0x5011 20` at 0x08BA69DC                |
| 2   | 32                          | 31                  | `setvar 0x5011 31` at 0x09E684BD and 0x09E68586; `compare 0x5011 31` at 0x09E79BF9 |
| 3   | 41                          | 40                  | `setvar 0x5011 40` at 0x09E565E7; `compare 0x5011 40` at 0x09E561E2                |
| 4–8 | not touched                 | not located         | 0x5011 runs 0–42 and stops after gym 3                                             |

Gyms 4–8 have no ready check yet, so they never apply, DEV included. The panel says they need an app update. A partner who already holds that badge counts the event as applied.

## Why every recipe stays `candidate`

The writes and the ready values come from reading the ROM's scripts. Nothing has yet shown them in a running game:

- No gym fixtures exist yet. A recipe becomes `verified` when a `gymN-before.state` / `gymN-after.state` pair in the probe's _Diff states_ shows the same writes as the recipe, and the partner's game continues normally after applying it.
- The before state should also show the partner at the gym with 0x5011 at the ready value above.
- Each ready value must be shown to mean "at the gym", not just "somewhere before it". Decode every `compare 0x5011 <ready>` site (and both `setvar 0x5011 31` sites for gym 2) to see what it gates: if it is a forced scene or a gift on the way to the gym, raising the var would skip it, and the ready value must move.
- Gyms 4–8 also need their ready check located.

The applier refuses `candidate` recipes outside DEV builds (`?recipes=candidate` in DEV only).
