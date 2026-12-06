# Fixtures for the Phase 4 research spikes

The spikes in `docs/superpowers/plans/2026-12-04-phase4-research-spikes.md` run on save states made from your own game. They live in `~/.unbound-fixtures/` and are **never committed** (this repo is public).

## How to make one

1. Start the dev server with your own files (outside the repo):

   ```sh
   cd apps/web
   UT_ROM_PATH=<your patched ROM> UT_SAVE_PATH=<your .sav> UT_FIXTURE_DIR=~/.unbound-fixtures pnpm dev
   ```

2. Open `/dev/probe` and press **Boot dev ROM**. Your battery save loads with it. To start from an existing fixture instead, type its name and press **Load fixture**.
3. Play to the moment the table describes, using the keyboard (arrows, X = A, Z = B, Enter = Start).
4. Type the fixture's name in the box and press **Export state**, then move the downloaded file into `~/.unbound-fixtures/`.

A save state captures the whole game at that moment. The probe never writes your battery save unless you save in the game.

## The fixtures

| Fixture                           | What the game must show                                                                                                                  | Who makes it | Used by                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------ |
| `gym1-before.state`               | You standing in front of the gym 1 leader, not yet talked to, with at least 3 Pokémon                                                    | Owner        | Tasks 2 and 6 (and later the gym 1 recipe check) |
| `host-six-trainer.state`          | You with 4–6 Pokémon, one step from a trainer's sight line. Ideally your 5th Pokémon is close to an evolution level                      | Owner        | Tasks 5 and 6                                    |
| `guest-three.state` (or a `.sav`) | A party with 2–3 healthy Pokémon: your brother's save (only if you're both happy for it to be used locally), or a later save of your own | Owner        | Tasks 4 and 6                                    |
| `guest-levelup.state`             | A party with a Pokémon a few EXP below a level where it learns a move, and ideally one a few EXP below its evolution level               | Owner        | Tasks 4 and 5                                    |
| `loss-trainer.state`              | You about to battle a trainer you can lose to (a weak party, or on purpose)                                                              | Owner        | Task 6                                           |

Already there: `brandon.sav`, `overworld.state`, `host-trainer.state` (one step from Picnicker Kelly) and `trainer-battle.state`.

Tasks 2 and 3 start without any of these. A task that needs a missing fixture records the gap and carries on with what it can check.
