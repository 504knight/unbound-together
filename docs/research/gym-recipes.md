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

- **Verified:** the badge flags.
  - Task 6 verified the vanilla flag array, and writing 0x820 or 0x827 shows that badge on the trainer card.
  - Each recipe is therefore only `setFlag <badge>`, with the badge as its marker.
- **Not understood yet:**
  - **Leader and story flags/vars: storage now located (2026-12-04).** The leader flags (0x16CD+), the other story flags (0x18D8, 0x1605, 0x16DD, 0x161A, 0x9A6, 0x93D) and story var 0x5011 live in CFRU's expanded storage. Flags 0x900–0x18FF are at 0x0203B174, and vars 0x5000–0x51FF at 0x0203B374, saved in spare sector space; verified in `address-verification.md`, "Expanded flags and vars".
    - The recipe ops and the applier don't support these addresses yet.
  - **Trainer flags.** Vanilla FireRed puts them at 0x500 + trainer ID. That base is not verified for Unbound.
    - One hint: the `overworld.state` → `host-trainer.state` diff sets flag 0x504 between the two saves.
  - **Item gifts** (`C1`). The bag layout is not verified.

## Why every recipe stays `candidate`

A badge-only write is not the same game state as beating the gym:

- The leader's script sees the badge and skips the battle, so the player never gets the leader flag or the item.
- Gyms 1–3 also never set story var 0x5011, which may gate later story events.

Shipping badge-only recipes could therefore stall a partner's story. That would be a different gameplay experience substituted silently.

The applier refuses `candidate` recipes outside DEV builds (`?recipes=candidate` in DEV only). A recipe becomes `verified` when both of these hold:

1. The expanded flag/var storage is located, and the recipe's ops cover every write in its row above.
2. A `gymN-before.state` / `gymN-after.state` pair in the probe's _Diff states_ shows the same writes, and the partner's game continues normally after applying the recipe.

No gym fixtures existed when this was written.
