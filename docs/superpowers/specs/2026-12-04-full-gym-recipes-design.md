# Full gym recipes: design

**Status:** proposed, 2026-12-04. The owner agreed what a shared gym gives; small change, so this is a short design.

## Intent

When one player beats a gym, the partner's game should record the same win the gym's own script records: badge, leader flag, story flags and story var. Then the partner's story carries on as if they had won, rather than stalling on a badge with no leader flag. The storage this needs is now located and verified (`address-verification.md`, "Expanded flags and vars").

## Decided by the owner

- **A shared gym writes:** the badge, the leader flag (0x16CD + n − 1), and the gym's other story writes from `gym-recipes.md` (setflag, clearflag, setvar), as the badge script writes them.
- **Gym trainers stay unbeaten:** no `settrainerflag`. The partner can still battle them for experience.
- **The leader's gift item is left out for now.** It is in the backlog: the TM should end up in both players' bags.

## Goals, non-goals

- **Goals:**
  - flag and var helpers that reach CFRU's expanded storage;
  - recipe ops for every write above;
  - recipes that can't be half-applied.
- **Non-goals:**
  - trainer flags;
  - items;
  - marking any recipe `verified`: that still needs a gym before/after fixture pair, which needs a save that has beaten a gym;
  - making the multi-write apply atomic (existing backlog item).
- **Anti-goals:**
  - lowering a partner's story progress;
  - writing anything to an unverified address outside DEV.

## Approaches

- **Chosen: extend the existing helpers by id range.**
  - `readFlag`/`writeFlag` pick the storage from the flag number: below 0x900 vanilla `SaveBlock1`, 0x900–0x18FF the expanded flags.
  - `readVar`/`writeVar` likewise: 0x4000–0x40FF `SaveBlock1`, 0x5000–0x51FF the expanded vars.
  - Each region keeps its own verified/candidate status. The vanilla vars stay `candidate`; the expanded flags and vars are `verified`.
  - Recipes and the applier keep speaking in game flag and var numbers, exactly as the scripts do.
- **Rejected: a separate "expanded" op type with raw addresses.** It duplicates the guards and puts addresses in recipes, instead of the game's own numbers.

## Design

**Ops.** Two new ops join `setFlag` and `setVar`:

- `clearFlag`;
- `raiseVar` writes `max(current, value)`.

**My call: the gym's story var uses `raiseVar`, not `setVar`.**

- A partner already further along (a higher 0x5011) is never moved back.
- A partner behind the gym is moved forward to it, which is what recording the win means.
- Story events between their point and the gym are skipped. This is the trade-off of sharing progress, and the owner accepted it with "as the gym script writes them".

**Recipe ops, gym n, in order:**

1. leader flag;
2. the story writes in script order;
3. the badge last.

The badge is the recipe's marker, which says "already applied". Written last, an apply interrupted part-way leaves no marker, so the whole recipe applies again. Every op is safe to repeat.

**Skipped, with reasons in `skipped`:**

- `settrainerflag …` (owner: gym trainers stay unbeaten);
- the gift item (backlog);
- gym 8's `clearflag 0x1`: 0x1 is `FLAG_TEMP_1` (CFRU `include/constants/flags.h`). FireRed clears temporary flags on map load (`ClearTempFieldEventData`; vanilla behaviour, not checked in Unbound), so it means nothing outside the gym script.

**Applier:** a recipe is writable when every op touches a verified region. Expanded flags and vars count as verified; vanilla vars don't. Recipes stay `candidate`, so outside DEV nothing applies until a fixture pair verifies them.

## Left to the builder

- How `flagByte`/`varAddress` dispatch on the range.
- Error text.
- Test cases:
  - each range reads and writes the right byte and bit;
  - out-of-range ids throw;
  - `raiseVar` never lowers;
  - recipe ops in the right order, with the badge last;
  - the applier blocks a recipe that touches a candidate region.

## Docs

- `gym-recipes.md`: "What a recipe can write today".
- `address-verification.md`: nothing new.
- `backlog.md`: the gift item (both players' bags) and the trainer-flag decision.
