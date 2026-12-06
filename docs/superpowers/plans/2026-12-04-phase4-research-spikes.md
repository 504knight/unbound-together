# Phase 4 Research Spikes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Answer the six research questions in §5 of the Phase 4 design with evidence, so the implementation plan for co-op gym battles can be written without guessing:

1. guest EXP by the guest's rules;
2. guest evolution;
3. the gym leader table;
4. party edge cases;
5. the guest's name in battle;
6. iPhone speed.

**Architecture:**

- **Static evidence:** CFRU source at the pinned commit plus the owner's own ROM, read in the browser with `peekBytes` (as for the flag storage).
- **Runtime evidence:** experiments in the existing dev-only battle lab (`/dev/coop`) on local fixtures.
- **Reusable logic:** small pure modules with unit tests. These are the EXP formula, the EXP-loop decision, the gym leader table and the bench statistics.
- **Where results go:** every result lands as a row in `docs/research/address-verification.md` or a section of `docs/research/battle-spike.md`, or as a written "no safe way" with a question for the owner.

**Tech Stack:** TypeScript, Vitest, Svelte 5 (dev routes), mGBA WASM (`readBytes`/`peekBytes`/`writeBytes`, stepped mode), CFRU source (`~/Projects/unbound-research/`).

**Spec:** `docs/superpowers/specs/2026-12-04-phase4-coop-gym-battles-design.md` (§5, plus "Decided by the owner")

## Global Constraints

- **Dev only.** Experiments run only in dev routes, behind `import.meta.env.DEV`, the same guard `/dev/coop` uses. Nothing here ships in a production build.
- **No ROM changes.** Memory writes only. If a spike needs a code patch to the ROM, stop. Write an ADR draft (`docs/adr/0006-…`, status "proposed") and bring it to the owner before building anything.
- **No claims without evidence.** Every address, offset, trainer ID and game behaviour relied on gets an `address-verification.md` row: how it was checked (runtime, ROM, or CFRU source at the pinned commit), or "unverified".
- **Fixtures, saves, ROMs and screenshots of game graphics** stay in `~/.unbound-fixtures` and are never committed. The brother's save is used only with the owner's say-so and stays local.
- **The lab never writes a battery save.** It uses save states in memory only, so experiments can't corrupt a real save.
- **Ask, don't choose,** when a spike ends in a gameplay difference:
  - Spike 2: no safe evolution trigger.
  - Spike 5: no safe way to show the guest's name.
  - Spike 6: the phones are too slow.
- **Owner's rules for guest EXP:**
  - exactly what the guest's own game would give: no trade bonus, the guest's level cap, the guest's Exp. Share setting;
  - the host's Pokémon get what a tag battle gives them today.
- **Checks before a PR:** `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`.

## Review Focus

1. **One fixture generalised.** A behaviour seen in one battle (one trainer, one party shape) is written up as a rule. Each finding names the fixtures it was seen on, and says "seen on N battles" rather than "always".
2. **The host's EXP changed silently.** The EXP-loop experiment must leave slots 0–2's gains identical to a tag battle without it. Task 4's comparison test pins this.
3. **Guest data left in the host's party after a loss.** It was only shown for wins in the spike. Task 6 checks host slots 0–5 for guest personalities after a loss, and after a win with a 4–6 Pokémon host.
4. **Experiments leaking into a save.** A lab run that ends in a battery save would put experimental data into a real save. Task 4's lab step asserts no save callback fired during the run.
5. **A trainer ID the server would trust from a single source.** The gym leader table needs both a static and a runtime source per leader where possible. Task 2 marks which leaders are static-only.

---

### Task 1: Fixtures for the spikes (the owner, guided)

The owner makes these in the app, using the probe's **Export state**, or a save file for the brother's party. The executor writes the checklist into `docs/testing/fixtures.md` (new) and waits only for the fixtures a given task needs: Tasks 2 and 3 need none.

**Files:**

- Create: `docs/testing/fixtures.md`. Lists each fixture: name, what the game must show, who makes it, and which task uses it.

The fixtures (all in `~/.unbound-fixtures`):

| Fixture                         | What it must show                                                                                                             | Used by                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `gym1-before.state`             | Host standing in front of the gym 1 leader, not yet talked to, with at least 3 Pokémon                                        | Tasks 2, 6 (also the gym 1 recipe later) |
| `host-six-trainer.state`        | Host with 4–6 Pokémon, one step from a trainer's sight line                                                                   | Task 6                                   |
| `guest-three.state` or a `.sav` | A party with 2–3 healthy Pokémon (the brother's save, with the owner's say-so, or the owner's own later save)                 | Tasks 4, 6                               |
| `guest-levelup.state`           | Guest party with a Pokémon a few EXP below a level where it learns a move, and ideally one a few EXP below an evolution level | Tasks 4, 5                               |
| `loss-trainer.state`            | Host about to battle a trainer it can lose to (weak party, or deliberately)                                                   | Task 6                                   |

- [ ] **Step 1: Write `docs/testing/fixtures.md`** with the table above and the steps to make each one: probe → Load fixture or play → Export state.
- [ ] **Step 2: Commit**

```bash
git add docs/testing/fixtures.md && git commit -m "docs: fixtures the Phase 4 spikes need"
```

### Task 2: Gym leader table (spike 3)

**Files:**

- Create: `apps/web/src/lib/campaign/gym-leaders.ts`, `apps/web/src/lib/campaign/gym-leaders.spec.ts`
- Create: `docs/research/gym-leaders.md`
- Modify: `docs/research/address-verification.md` (`gTrainerBattleOpponent_A` row), `apps/web/src/lib/game/symbols.ts` (its candidate)

**Interfaces:**

- Produces:
  - `GYM_LEADERS: readonly { gym: number; trainerId: number; evidence: string; runtime: boolean }[]` (8 entries, gyms 1–8);
  - `gymForTrainer(trainerId: number): number | null`;
  - candidate symbol `gTrainerBattleOpponent_A` (u16).
- The implementation plan later mirrors this table on the server, whose copy decides.

- [ ] **Step 1: Static.** Decode each leader's script before the badge script. `docs/research/gym-recipes.md` describes it: `faceplayer`, `checkflag <badge>`, then `call 0x09E707ED` for gym 2, and similar for the others.
  - Find the trainer ID the battle routine receives: a `setvar` into a temp var before the call, or an argument in the called routine. Read the ROM in the browser with `peekBytes`, never copied off the device.
  - Record each leader's ID and the script address it came from in `gym-leaders.md`.
- [ ] **Step 2: Runtime.** Find `gTrainerBattleOpponent_A` (CFRU/pokefirered name; BPRE.ld or pokefirered's symbol map) and verify it:
  - On `host-trainer.state`, step to trainer setup (the lab's `tryConvertToTag` moment) and read it: it must be Picnicker Kelly's ID from her script.
  - On `gym1-before.state`, when it exists: talk to the leader, step to trainer setup, and read it. It must equal the static gym 1 ID.
  - Record both in `address-verification.md`.
- [ ] **Step 3: Write the failing test** in `gym-leaders.spec.ts`:

```ts
it("lists gyms 1–8 once each, with distinct trainer IDs and evidence", () => {
  expect(GYM_LEADERS.map((l) => l.gym)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(new Set(GYM_LEADERS.map((l) => l.trainerId)).size).toBe(8);
  GYM_LEADERS.forEach((l) => expect(l.evidence).toMatch(/0x0[89][0-9a-f]{6}/i));
});
it("maps a leader to its gym and anyone else to null", () => {
  expect(gymForTrainer(GYM_LEADERS[0].trainerId)).toBe(1);
  expect(gymForTrainer(0xffff)).toBeNull();
});
it("has runtime evidence for gym 1", () => {
  expect(GYM_LEADERS[0].runtime).toBe(true); // static-only leaders say so in `evidence`
});
```

- [ ] **Step 4: Run it, and check that it fails**

Run: `pnpm --filter web exec vitest run src/lib/campaign/gym-leaders.spec.ts`
Expected: FAIL, because the module doesn't exist yet.

- [ ] **Step 5: Implement `gym-leaders.ts`** from the decoded IDs, then run the test again.
      Expected: PASS. If `gym1-before.state` doesn't exist yet, gym 1's `runtime` stays `false`, the third test is `it.todo`, and the task ledger notes it.
- [ ] **Step 6: Commit**

```bash
git add apps/web/src/lib/campaign/gym-leaders.* apps/web/src/lib/game/symbols.ts docs/research
git commit -m "research: gym leader trainer IDs"
```

### Task 3: How CFRU awards EXP, mapped onto Unbound's memory (spike 1, static part)

**Files:**

- Create: `docs/research/guest-exp.md`
- Modify: `apps/web/src/lib/game/symbols.ts` (candidates), `docs/research/address-verification.md`

**Interfaces:**

- Produces these candidate symbols and offsets, each with an evidence row:
  - `gBattleScripting` (0x2023FC4 in BPRE.ld) and the offset of `expStateTracker`;
  - `gBattleStruct` (a pointer at 0x2023FE8) and the offsets of `expGetterMonId`, `sentInPokes`, `givenExpMons` and `expValue`;
  - `gBattleMoveDamage` (0x2023D50): the EXP amount while awarding;
  - `gSentPokesToOpponent` (0x2023F4E);
  - the `GetExp_*` state values;
  - Unbound's level cap source (the ROM routine behind CFRU's `GetCurrentLevelCap`, which Unbound implements itself) and its flag `FLAG_HARD_LEVEL_CAP`;
  - the Exp. Share flag or setting (`FLAG_EXP_SHARE` or Unbound's own).

- [ ] **Step 1: Read `src/exp.c` at the pinned commit end to end.** In `guest-exp.md`, write down:
  - the state machine (`GetExp_Start` → … → `GetExp_End`);
  - where `sentInPokes` comes from;
  - the full amount formula, with every multiplier and the exact integer order of operations: trainer battle, traded, Lucky Egg, affection, Exp. Share split, level scaling if any, and the level cap clamp;
  - which reads use the host's identity: `IsTradedMon`'s OT check, the level cap, and the Exp. Share flag.
- [ ] **Step 2: Map every variable from Step 1 to an Unbound address:**
  - BPRE.ld for globals;
  - the `include/new/` struct definitions for offsets;
  - the ROM for the level cap routine and flag.
    Add each to `symbols.ts` as a candidate.
- [ ] **Step 3: Verify at runtime.** On `trainer-battle.state` (host only), step through one enemy fainting. Watch `expStateTracker` move through the states, `expGetterMonId` go 0→1→…, and `gBattleMoveDamage` hold the amount when the host's EXP rises by exactly that much. Record the rows.
- [ ] **Step 4: Commit**

```bash
git add docs/research apps/web/src/lib/game/symbols.ts
git commit -m "research: how CFRU awards EXP, mapped to Unbound memory"
```

### Task 4: Guest EXP by the guest's rules (spike 1, runtime)

**Files:**

- Create: `apps/web/src/lib/coop/guest-exp.ts`, `apps/web/src/lib/coop/guest-exp.spec.ts`
- Create: `apps/web/src/lib/coop/exp-loop.ts`, `apps/web/src/lib/coop/exp-loop.spec.ts`
- Modify: `apps/web/src/routes/dev/coop/+page.svelte` (experiment E7), `apps/web/src/lib/coop/routing.ts` if prompts need it, `docs/research/battle-spike.md` (E7 section)

**Interfaces:**

- Consumes: Task 3's symbols and formula notes.
- Produces:
  - `interface GuestExpRules { levelCap: number | null; expShare: boolean }`;
  - `guestExpGain(i: { baseYield: number; faintedLevel: number; recipientLevel: number; participants: number; trainer: boolean; luckyEgg: boolean; affection: boolean }, rules: GuestExpRules): number`. It is the CFRU formula with `traded` forced off, and the guest's cap and Exp. Share applied.
  - `expLoopAction(s: ExpLoopState, guestSlots: readonly number[]): { write: 'continue' | 'amount' | 'none'; amount?: number }`. Given the EXP state machine's fields read this frame, this says whether to keep the loop going into slots 3–5, or to replace `gBattleMoveDamage` for a guest slot.
  - `ExpLoopState` is the fields Task 3 mapped.

- [ ] **Step 1: Write the failing formula tests** in `guest-exp.spec.ts`.
  - **Vectors from the host's real gains** in Task 3's runtime step (the host's own Pokémon are never "traded", so they test the formula unmodified), with the values copied from `guest-exp.md`: `expect(guestExpGain(<inputs from the fixture>, { levelCap: null, expShare: <host's setting> })).toBe(<observed gain>)`.
  - **No trade bonus:** the same inputs give the same value whether or not the Pokémon's OT differs from the host's, because there is no OT input at all.
  - **Level cap:** with `levelCap` at the recipient's level, the gain is what CFRU's capped path gives (from `guest-exp.md`). With `levelCap: null`, it isn't capped.
  - **Exp. Share off:** a non-participant gets 0.
- [ ] **Step 2: Run them, and check that they fail.** Run: `pnpm --filter web exec vitest run src/lib/coop/guest-exp.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `guestExpGain`**, ported from `exp.c` in its exact integer order. Run the tests again. Expected: PASS.
- [ ] **Step 4: Write the failing loop tests** in `exp-loop.spec.ts`:
  - At `GetExp_PrepareLoop` with `expGetterMonId` 2 under `INGAME_PARTNER`, the action is `'continue'`: the guest's slots haven't been served yet.
  - At the amount step for a guest slot, the action is `'amount'`, with the value from `guestExpGain`.
  - For host slots 0–2, and outside `INGAME_PARTNER`, the action is `'none'`.
  - After slot 5, it is `'none'`: the loop ends as the engine wants.
- [ ] **Step 5: Implement `expLoopAction`**, then run the tests again. Expected: PASS.
- [ ] **Step 6: Experiment E7 in `/dev/coop`** ("Run solo tag with guest EXP"):
  - Use `guest-levelup.state`'s party as the guest and `host-trainer.state` as the host.
  - Each stepped frame: read `ExpLoopState`, apply `expLoopAction` with `writeBytes`, and log what happened.
  - Record in `battle-spike.md`, E7:
    - (a) the guest's EXP rose by `guestExpGain`'s value, for each enemy that fainted;
    - (b) the host's slots 0–2 rose by exactly what the same battle gives without E7. Run it twice from the same state and compare the two logs;
    - (c) the level-up message and the move-learn prompt for a guest Pokémon appeared, and which bank's controller asked for input. If it isn't bank 2, extend `routeKeys` with a failing test first, so the guest's keys answer it;
    - (d) the battery-save callback never fired during the run;
    - (e) 0 desyncs in a two-window run with E7 on both sides.
- [ ] **Step 7: Gate.** If (a)–(e) can't all pass with memory writes, stop. Write `docs/adr/0006-guest-exp-rom-patch.md` (status "proposed"): what failed, the smallest code change that would fix it, and how it is applied in the browser. Bring it to the owner. Otherwise mark the symbols used as verified in `address-verification.md`.
- [ ] **Step 8: Commit**

```bash
git add apps/web/src/lib/coop apps/web/src/routes/dev/coop docs
git commit -m "research: guest EXP by the guest's rules (E7)"
```

### Task 5: Guest evolution (spike 2)

**Files:**

- Modify: `docs/research/battle-spike.md` (E8), `docs/research/address-verification.md` (`gLeveledUpInBattle`), `apps/web/src/routes/dev/coop/+page.svelte`

**Interfaces:**

- Consumes: E7 (a guest Pokémon that levels up past its evolution level).
- Produces:
  - `gLeveledUpInBattle` verified;
  - a written answer: either "trigger X evolves the guest's Pokémon in the guest's own game, with the scene and cancel" plus its memory writes, or "no safe trigger" plus what was tried.

- [ ] **Step 1: Host hazard.** With E7, let a guest Pokémon in slot 4 level up. On the host, after the outcome frame:
  - read `gLeveledUpInBattle` (0x3004FD4): is bit 4 set?
  - clear bits 3–5, let the host's game run its post-battle code, and confirm that the host's own restored slot 4 Pokémon didn't evolve. Use a host whose slot 4 Pokémon could evolve, from `host-six-trainer.state`.
  - Record the result, and the address as verified.
- [ ] **Step 2: Guest trigger.** Find how CFRU/FireRed runs post-battle evolutions: the `gLeveledUpInBattle` check, through to the evolution scene. List the candidate triggers in the guest's own game after write-back:
  - setting `gLeveledUpInBattle` bits and entering the post-battle callback;
  - the evolution scene's own entry;
  - others the source shows.
    Try each on a stashed guest state in the lab, using memory writes only.
- [ ] **Step 3: Decide what was found.**
  - **A trigger works:** it gives the scene and B-to-cancel, and the guest's game is normal afterwards (walk, save, reload). Record it as E8 with its writes.
  - **None works:** write "no safe trigger" with what was tried, and stop for the owner's choice. Don't pick a fallback such as "evolve at the next level-up".
- [ ] **Step 4: Commit**

```bash
git add docs apps/web/src/routes/dev/coop && git commit -m "research: guest evolution after a co-op battle (E8)"
```

### Task 6: Party edge cases (spike 4)

**Files:**

- Modify: `docs/research/battle-spike.md` ("Still open" becomes E9), `apps/web/src/lib/coop/write-back.spec.ts` if a case shows a gap

**Interfaces:**

- Consumes: fixtures `host-six-trainer.state`, `guest-three`, `loss-trainer.state`.
- Produces: written answers with the fixtures named, and a failing-then-passing test for any write-back gap found.

- [ ] **Step 1: Host with 4–6 Pokémon.** Run the two-window lab with `host-six-trainer.state` and a 1-Pokémon guest. After the battle, check the host's slots 0–5: its own 4–6 Pokémon are back in their original order and bytes (other than what the battle changed), and no guest personality is anywhere in them.
- [ ] **Step 2: Guest with 2–3 Pokémon.** Use `guest-three`'s party as the guest. From bank 2:
  - switch Pokémon through the party menu (it opened nothing with the 1-Pokémon guest);
  - let one faint and send in the next.
    Write-back must return all 2–3 Pokémon.
- [ ] **Step 3: A loss.** Use `loss-trainer.state` with a guest, and lose on purpose. Record:
  - `gBattleOutcome`'s value;
  - that both phones extract identical slots 3–5 at that frame;
  - that the host whites out normally with no guest personality in slots 0–5;
  - that the guest's write-back of fainted Pokémon is accepted.
- [ ] **Step 4: Gym 1 leader.** On `gym1-before.state` with a guest, confirm the battle converts to a tag battle (the leader fields two). If the leader's team gives a single battle (CFRU `build_pokemon.c:435`), stop and tell the owner: gym 1 couldn't be co-op.
- [ ] **Step 5: Commit**

```bash
git add docs apps/web/src/lib/coop && git commit -m "research: co-op party edge cases (E9)"
```

### Task 7: The guest's name and back sprite in battle (spike 5)

**Files:**

- Modify: `docs/research/battle-spike.md` (E10), `docs/research/address-verification.md`

**Interfaces:**

- Produces: either the memory writes that make the partner show the guest's name and a back sprite matching the guest's look, without touching the host's save, or "no safe way" with what was tried.

- [ ] **Step 1: Find where the partner's identity is read in CFRU source.** `VAR_PARTNER` and `VAR_PARTNER_BACKSPRITE` (used in `src/mega.c`, `src/dynamax.c` and the battle string code) lead to the partner trainer's name and back pic. Find any RAM copy made at battle start: a name buffer, or a battler's trainer pic ID.
- [ ] **Step 2: Try it in the lab.** Overwrite the RAM copy each frame (sticky, like the bank 2 hand-over) with the guest's name from their save block, and a back pic ID for the guest's look. Check the intro, the "send out" lines and the end-of-battle text.
- [ ] **Step 3: Rules.**
  - **Never write `VAR_PARTNER` in the host's save block** or anything else that survives the battle in the host's save. After the battle, the host's vars must be byte-identical to before (`diffProgress` from PR #16).
  - **If only a save-block write works:** record "no safe way". Slice 1 ships with the host's save's partner, as the design says.
- [ ] **Step 4: Commit**

```bash
git add docs && git commit -m "research: guest identity in co-op battles (E10)"
```

### Task 8: Phone speed (spike 6)

**Files:**

- Create: `apps/web/src/lib/emulator/bench.ts`, `apps/web/src/lib/emulator/bench.spec.ts`
- Create: `apps/web/src/routes/dev/bench/+page.svelte` (dev-only, same guard as `/dev/coop`)
- Modify: `docs/research/battle-spike.md` (E11), `docs/testing/iphone.md` (bench rows)

**Interfaces:**

- Produces:
  - `frameStats(ms: readonly number[]): { frames: number; mean: number; p50: number; p95: number; over16_7: number }`;
  - the `/dev/bench` page: it loads `trainer-battle.state` (or a picked file on the phone), runs 1,800 stepped frames with A pressed every 30, and shows `frameStats` of the time per step and per display frame.

- [ ] **Step 1: Write the failing test** in `bench.spec.ts`:

```ts
it("summarises frame times", () => {
  expect(frameStats([10, 12, 14, 16, 30])).toEqual({
    frames: 5,
    mean: 16.4,
    p50: 14,
    p95: 30,
    over16_7: 1,
  });
});
```

- [ ] **Step 2: Run it, and check that it fails.** Run: `pnpm --filter web exec vitest run src/lib/emulator/bench.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement `frameStats`** (nearest-rank percentiles), then run the test again. Expected: PASS.
- [ ] **Step 4: Build `/dev/bench`**, and run it on desktop Chrome and Safari.
- [ ] **Step 5: Diagnose the lab's 24 fps.** Re-run a manual two-window battle with the windows side by side, both visible, and with performance profiling on. Record whether the 24 fps reproduces, and where the time goes.
- [ ] **Step 6: The owner runs `/dev/bench` on both iPhones,** over the LAN or Tailscale, per `remote-play.md`. Record the numbers in `iphone.md` and E11.
- [ ] **Step 7: Checkpoint.** If either phone's p95 per step exceeds 16.7 ms, write the numbers and the two options in E11:
  - accept a slower battle;
  - a new emulator patch that runs lockstep frames inside the core.
    Stop for the owner's choice.
- [ ] **Step 8: Commit**

```bash
git add apps/web/src/lib/emulator/bench.* apps/web/src/routes/dev/bench docs
git commit -m "research: stepped-mode speed on desktop and iPhone (E11)"
```

### Task 9: Findings back into the design

**Files:**

- Modify: `docs/superpowers/specs/2026-12-04-phase4-coop-gym-battles-design.md` (a "Spike results" section), `docs/adr/0001-coop-battle-mechanism.md` (an addendum: E7–E11)
- Modify: `docs/backlog.md` (anything found and deferred)

- [ ] **Step 1: Summarise each spike in the design.** For each: the answer, its evidence links, and any owner decision it needs. Mark the design sections that change: for example §4's evolution step, or the identity call.
- [ ] **Step 2: Run every check.** Run: `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`. Expected: all pass.
- [ ] **Step 3: Commit, push, and open the PR.** The PR lists the open owner decisions (from Tasks 4, 5, 7 and 8) at the top.

```bash
git add docs && git commit -m "docs: Phase 4 spike results"
git push -u origin <branch> && gh pr create --base main --title "Phase 4 research spikes" --body "<results, owner decisions needed, evidence links>"
```
