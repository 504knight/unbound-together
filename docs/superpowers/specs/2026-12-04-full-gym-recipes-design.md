# Full gym recipes: design

**Status:** proposed, 2026-12-04. The owner agreed what a shared gym gives and chose "wait until the partner reaches the gym"; small change, so this is a short design.

## Intent

When one player beats a gym, the partner's game should record the same win the gym's own script records: badge, leader flag, story flags and story var. Then the partner's story carries on as if they had won, rather than stalling on a badge with no leader flag.

A partner who is behind must not skip story: the scripts between their point and the gym hand out key items and set flags we don't. So the win is recorded only once the partner reaches that gym in their own story. The storage this needs is located and verified (`address-verification.md`, "Expanded flags and vars").

## Decided by the owner

- **A shared gym writes:** the badge, the leader flag (0x16CD + n − 1), and the gym's other story writes from `gym-recipes.md` (setflag, clearflag, setvar), as the badge script writes them.
- **Timing:** a partner at or past the gym's point in the story gets it straight away. A partner behind gets it when they reach that point. The menu says so, e.g. "Gym 1: recorded when you reach it in the story".
- **Gym trainers stay unbeaten:** no `settrainerflag`. The partner can still battle them for experience.
- **The leader's gift item is left out for now.** It is in the backlog: the TM should end up in both players' bags.

## Goals, non-goals

- **Goals:**
  - flag and var helpers that reach CFRU's expanded storage;
  - recipe ops for every write above;
  - a per-recipe "ready" condition, and an applier that waits on it;
  - recipes that can't be half-applied.
- **Non-goals:**
  - trainer flags;
  - items;
  - marking any recipe `verified`: that still needs a gym before/after fixture pair;
  - making the multi-write apply atomic (existing backlog item).
- **Anti-goals:**
  - skipping any story a partner hasn't played;
  - lowering a partner's story progress;
  - writing anything to an unverified address outside DEV.

## Approaches

- **Chosen: extend the existing helpers by id range.**
  - `readFlag`/`writeFlag` pick the storage from the flag number: below 0x900 vanilla `SaveBlock1`, 0x900–0x18FF the expanded flags.
  - `readVar`/`writeVar` likewise: 0x4000–0x40FF `SaveBlock1`, 0x5000–0x51FF the expanded vars.
  - Each region keeps its own verified/candidate status. The vanilla vars stay `candidate`; the expanded flags and vars are `verified`.
  - Recipes and the applier keep speaking in game flag and var numbers, exactly as the scripts do.
- **Rejected: a separate "expanded" op type with raw addresses.** It duplicates the guards and puts addresses in recipes, instead of the game's own numbers.
- **Rejected for timing (owner's choice):** applying at once and raising the story var (skips story, possibly key items); applying at once without touching the var (story may stall after the gym).

## Design

**Ready condition.** A recipe gets an optional `requires: { var: number; atLeast: number }`, stored as data, not a function, so it can be tested and shown in the menu.

- The applier checks it after the marker and before the backup:
  - marker already set → applied, as today;
  - `requires` not met → `'waiting'` with a reason (`'story'`) the menu shows as "recorded when you reach it in the story";
  - met → apply.
- Events apply in order, so a waiting gym also holds later gyms. That's correct: gyms come in order.
- The check reads the expanded var region, which is verified, so it adds no unverified read.

**Ready values, from the ROM (static, `setvar`/`compare 0x5011` scan, 2026-12-04):**

| Gym | Script sets 0x5011 to | Step before                                             | Ready when 0x5011 ≥ | Evidence |
| --- | --------------------- | ------------------------------------------------------- | ------------------- | -------- |
| 1   | 21                    | 20 (`setvar` at 0x09E86EAE; `compare 20` at 0x08BA69DC) | 20                  | static   |
| 2   | 32                    | 31 (`setvar` ×2; `compare 31` at 0x09E79BF9)            | 31                  | static   |
| 3   | 41                    | 40 (`setvar` at 0x09E565E7; `compare 40` at 0x09E561E2) | 40                  | static   |
| 4–8 | not touched           | —                                                       | not located         | —        |

- Story var 0x5011 runs 0–42 in the ROM, then stops. Gyms 4–8 must track progress elsewhere; gym 5's script sets var 0x500C to 45, a lead.
- **Gyms 4–8 have no ready condition yet, so they never apply** (blocked, reason `'no-ready-check'`: the panel says it needs an app update), DEV included, until one is located. Without one we'd risk the story skip the owner ruled out.
- Each row stays `candidate` until a fixture shows the partner standing at that point with the var at that value.

**Ops.** Two new ops join `setFlag` and `setVar`:

- `clearFlag`;
- `raiseVar` writes `max(current, value)`.

The gym's story var uses `raiseVar`. With the ready check it only ever moves the step before the gym to the gym itself. `raiseVar` is the guard that it never moves a partner back.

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
- How the waiting reason reaches the menu (the applier already reports `blocked` with a reason).
- Error text.
- Test cases:
  - each range reads and writes the right byte and bit;
  - out-of-range ids throw;
  - `raiseVar` never lowers;
  - recipe ops in the right order, with the badge last;
  - a recipe below its `requires` waits, writes nothing, and applies once the var reaches it;
  - a recipe with no known ready condition (gyms 4–8) never applies;
  - the applier blocks a recipe that touches a candidate region.

## Docs

- `gym-recipes.md`: "What a recipe can write today", and the ready values with their evidence.
- `address-verification.md`: nothing new (0x5011's location is verified; the ready values are game behaviour and live in `gym-recipes.md`).
- `backlog.md`: the gift item (both players' bags), the trainer-flag decision, and "find the story progress var for gyms 4–8".
