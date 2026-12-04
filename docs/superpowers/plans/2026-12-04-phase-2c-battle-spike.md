# Phase 2C: Co-op Battle Spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prove or disprove, on desktop, that two browser tabs can play one Unbound trainer battle together as a 3+3 tag battle. The guest's Pokémon are injected into the host's battle, the guest controls bank 2, both tabs advance in lockstep, and the guest's Pokémon come back afterwards. Record the verdict in an ADR: **go**, **ROM-patch fallback**, or **stop**.

**Architecture:**
- **Two tabs, no server.** A dev-only lab page (`/dev/coop`) runs in two tabs (`?role=host`, `?role=guest`). The tabs talk over `BroadcastChannel`, because rooms and the Go server belong to Plan B.
- **Host turns the battle into a tag battle.** Using only memory writes on stepped frames, the host:
  - adds the tag bits to `gBattleTypeFlags` when the game sets up a trainer battle;
  - overwrites party slots 3–5 with the guest's Pokémon;
  - gives bank 2 the player controller instead of the AI partner.
- **Shared start.** The host snapshots the battle start. Both tabs load that snapshot and advance frame by frame in lockstep. Each frame's key mask is routed by game state (guest keys while bank 2 is choosing). A memory hash is exchanged every 60 frames.
- **Return.** At the end, both tabs extract slots 3–5. The guest restores its own world and writes its updated Pokémon back.

**Tech Stack:** SvelteKit + TypeScript, Vitest, `packages/mgba-wasm` (patches 0001–0004), `BroadcastChannel`, REA/Ghidra only as a fallback.

**Spec:**
- `docs/architecture/implementation-roadmap.md`: Phase 2 item 5, *Plan A outcome*, *Battle scope decisions*.
- `docs/research/technical-feasibility.md`: §3.2–3.6, Approach 5.
- `docs/research/address-verification.md`: verified symbols, determinism rules.

## Global Constraints

- "Do not distribute Pokémon Unbound ROMs. Do not bundle copyrighted game assets. Do not bundle BIOS files." ROMs and fixtures stay in `UT_ROM_PATH` / `UT_FIXTURE_DIR` and are never committed.
- "Do not claim a memory address, battle mechanic, or protocol behavior is confirmed unless you have evidence." Every mechanism in the ADR cites a trace, a check result, or a source line.
- "Do not allow one client to overwrite another player's save." The guest writes back only into its own emulator; the host never writes guest data into its own party after the battle.
- "Do not silently substitute a different gameplay experience." The battle is Unbound's own engine. If a step needs a ROM-code patch, the ADR says **ROM-patch fallback**. It is not quietly built here.
- **Memory writes only.** No ROM patching in this plan.
- **Desktop Chrome only.** The `/dev/coop` page and its code run under `vite dev` only, like `/dev/probe`.
- **Battle scope (owner, 2026-12-04):**
  - Co-op covers NPC trainer battles only: 3+3, each player controls their own.
  - Wild battles are individual. No story changes.
  - Story battles with an NPC ally are never co-op.
  - One-Pokémon trainers: test, otherwise they stay single-player.
- **Determinism rules (Plan A):**
  - Both tabs load the same state.
  - Set the fake-epoch clock *after* loading a state.
  - Stepped mode only.
  - Identical build and ROM SHA-1 `b4776b82a4c7915d0fadeaa27e013523f99dfd94`.

## Review Focus

1. **Desync must stop both tabs loudly.** A hash mismatch at a checkpoint halts both tabs with "Desync at frame N" and offers each player a restore of their own pre-battle state. Neither tab ever plays on. (Task 5: test that a mismatching `hash` message moves the session to `desynced`.)
2. **The partner tab closes or stops answering mid-battle.** The other tab stops stepping within 5 s, reports it, and does not hang the page. (Task 5: test that no input for 5 s means `partner-lost`.)
3. **Duplicate, late or out-of-order input messages.** Lockstep never runs frame N without both inputs for N. Duplicates for a frame are ignored; a conflicting duplicate is an error. (Task 4 tests.)
4. **Injection appears to work but the NPC's Pokémon fight.** Success is declared only when `gBattleMons[2].species` equals the guest's slot-3 species once the battle loop runs. A screenshot alone is not evidence. (Task 3 check.)
5. **The guest writes back into the wrong Pokémon.** Post-battle structs are matched by personality and OT ID. An unmatched struct is rejected and never written into a random slot. (Task 6 test.)

## Owner prerequisites

- **`host-trainer.state`** (required before Task 2) in `~/.unbound-fixtures/`. The player stands in the overworld facing an **undefeated trainer who has at least 2 Pokémon**, one A-press from starting the battle. Note which trainer it is.
- **`guest.state`** (optional) is a state from a *different* save file. If it is absent, the guest tab uses the *synthetic guest*: `overworld.state` with its party replaced by the enemy party structs captured from `trainer-battle.state`. That gives distinct personality values and species, which is good enough to tell injected Pokémon from the host's.
- **`one-mon-trainer.state`** (optional, stretch Task 7) shows the player facing a trainer with exactly one Pokémon.

## File structure

- `apps/web/src/lib/game/symbols.ts` (modify): adds battle RAM candidates and a `CODE_ANCHORS` list of vanilla ROM functions.
- `apps/web/src/lib/game/battle-state.ts` (create): `BattleSnapshot` and `readBattleSnapshot(read)`. One decoded view of the battle fields per frame.
- `apps/web/src/lib/coop/tag-battle.ts` (create): pure memory operations for conversion, injection, controller handover and slot extraction, built on `Read`/`Write`.
- `apps/web/src/lib/coop/lockstep.ts` (create): frame and input bookkeeping (pure).
- `apps/web/src/lib/coop/routing.ts` (create): which player's keys drive a frame (pure).
- `apps/web/src/lib/coop/messages.ts` (create): typed tab-to-tab messages and their validation (pure).
- `apps/web/src/lib/coop/write-back.ts` (create): merges post-battle structs into the guest's own party (pure).
- `apps/web/src/lib/coop/session.ts` (create): the session state machine that ties lockstep, messages and the emulator together, with the emulator injected.
- `apps/web/src/routes/dev/coop/+page.svelte` (create): the dev-only lab page for both roles.
- `docs/research/battle-spike.md` (create): traces, hook timing, and experiment results E1–E7.
- `docs/adr/0001-coop-battle-mechanism.md` (create): the verdict.

---

### Task 1: Battle symbols and code anchors

**Files:**
- Modify: `apps/web/src/lib/game/symbols.ts`, `apps/web/src/lib/game/checks.ts`, `checks.spec.ts`, `apps/web/src/routes/dev/probe/+page.svelte`, `docs/research/address-verification.md`

**Interfaces:**
- Produces, in `symbols.ts`, new `CANDIDATES` from CFRU `BPRE.ld`:

  | Symbol | Address | Size |
  |---|---|---|
  | `gActiveBattler` | 0x2023BC4 | 1 |
  | `gBattleExecBuffer` | 0x2023BC8 | 4 |
  | `gBattlersCount` | 0x2023BCC | 1 |
  | `gBattlerPartyIndexes` | 0x2023BCE | 8 |
  | `gBattleMons` | 0x2023BE4 | 4 × 0x58 |
  | `gBattleMainFunc` | 0x3004F84 | 4 |
  | `gLeveledUpInBattle` | 0x3004FD4 | 1 |
  | `gBattlerControllerFuncs` | 0x3004FE0 | 16 |

- Also in `symbols.ts`:
  ```ts
  export interface CodeAnchor { name: string; address: number; source: 'CFRU BPRE.ld' }
  export const CODE_ANCHORS: readonly CodeAnchor[];
  // BattleMainCB2 0x08011101, SetControllerToPlayer 0x0802E315, PlayerBufferRunCommand 0x0802E3B5 (Thumb bit set)
  ```
- `checks.ts`:
  ```ts
  export function checkInBattleLoop(main: MainState, fixture: string): CheckResult; // callback2 === BattleMainCB2
  export function checkBattleMons(read: Read, fixture: string): CheckResult[];     // gBattleMons[b].species === party species at gBattlerPartyIndexes[b], for b < gBattlersCount
  ```

- [ ] **Step 1: Failing tests** in `checks.spec.ts`:
  - `checkInBattleLoop` passes for `callback2 = 0x08011101` and fails for `0x08000001`.
  - `checkBattleMons` passes when a fake bus has `gBattlersCount = 2`, party indexes `[0, 0]` and `gBattleMons[0].species = 496`, with party slot 0 species 496 in the plain layout.
  - `checkBattleMons` fails when `gBattleMons[0].species` is 25.
- [ ] **Step 2:** FAIL, then implement, then PASS.
- [ ] **Step 3:** Add both checks to the probe's *Run checks* for `trainer-battle.state`. Expected, as observed while planning: `callback2` 0x8011101, `gBattlersCount` 2, `gBattleMons` species 496 and 346.
- [ ] **Step 4:** Static evidence. Run `findLiteralRefs` for each new RAM candidate and each code anchor (search for the Thumb address, `| 1`). Record the counts and statuses in `address-verification.md`. A code anchor is *verified* when the runtime value matches it and it has literal references.
- [ ] **Step 5:** Commit: `feat(probe): verify battle symbols and vanilla code anchors`.

### Task 2: Battle snapshot and start-of-battle trace

**Files:**
- Create: `apps/web/src/lib/game/battle-state.ts`, `battle-state.spec.ts`, `apps/web/src/routes/dev/coop/+page.svelte` (trace mode only for now)
- Create: `docs/research/battle-spike.md`

**Interfaces:**
```ts
export interface BattleSnapshot {
  frame: number; callback2: number; battleTypeFlags: number; battlersCount: number; activeBattler: number;
  execBuffer: number; controllers: [number, number, number, number];
  partySpecies: number[];   // gPlayerParty slots 0..5, 0 = empty (decodePartyMon)
  battleMonSpecies: number[]; // gBattleMons[0..3].species
  outcome: number;          // gBattleOutcome
}
export function readBattleSnapshot(read: Read, frame: number): BattleSnapshot;
export function diffSnapshots(a: BattleSnapshot, b: BattleSnapshot): string[]; // names of changed fields
```

- [ ] **Step 1: Failing tests.**
  - `readBattleSnapshot` on a fake bus with known bytes returns those fields, and `controllers` reads 4 u32s at 0x3004FE0.
  - `diffSnapshots` returns `['activeBattler']` when only that field differs, and `[]` for identical snapshots, ignoring `frame`.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(game): add battle snapshot reader`.
- [ ] **Step 3: Trace mode on `/dev/coop?role=trace`.** The page:
  1. boots the dev ROM, loads `host-trainer.state`, sets the clock and turns on stepped mode;
  2. writes `gBattleTypeFlags = 0`, so stale flags from the last battle can't be mistaken for setup;
  3. presses A for 2 frames, then steps up to 3000 frames, pressing A for 1 frame every 60 frames to advance text, until `callback2 === BattleMainCB2` and `gActiveBattler` has been 0 with the action menu showing for 30 frames;
  4. records a snapshot whenever `diffSnapshots` is non-empty, and offers the trace as a JSON download.
- [ ] **Step 4 (browser): record the unmodified single-battle trace.** In `battle-spike.md`, write down the frame where each of these first changes:
  - `battleTypeFlags` gets bit 0x8;
  - `callback2` leaves the overworld;
  - `callback2` becomes `BattleMainCB2`;
  - `partySpecies` or `battleMonSpecies` change;
  - `controllers[0]` becomes non-zero.

  This is the hook-timing table that Task 3 uses.
- [ ] **Step 5:** Commit: `feat(coop): add start-of-battle trace and record hook timing`.

### Task 3: Tag conversion, guest injection, bank-2 handover (E1–E3, host tab only)

**Files:**
- Create: `apps/web/src/lib/coop/tag-battle.ts`, `tag-battle.spec.ts`
- Modify: `apps/web/src/routes/dev/coop/+page.svelte` (adds a `role=solo-tag` experiment), `docs/research/battle-spike.md`

**Interfaces:**
```ts
export type Write = (address: number, data: Uint8Array) => void;
export const TAG_BITS = 0x400001; // BATTLE_TYPE_DOUBLE | BATTLE_TYPE_INGAME_PARTNER (CFRU include/constants/battle.h)
export function armTagConversion(write: Write): void;                    // gBattleTypeFlags = 0
export function tryConvertToTag(s: BattleSnapshot, write: Write): boolean; // when (flags & 0x8) && !(flags & TAG_BITS) && callback2 !== BattleMainCB2: write flags | TAG_BITS, return true
export function injectGuestMons(write: Write, mons: readonly Uint8Array[]): void; // 1..3 structs of 100 bytes into gPlayerParty[3..5]; empty slots zeroed
export function giveBank2ToHuman(s: BattleSnapshot, write: Write, partnerIdle: number): boolean; // when controllers[2] === partnerIdle && !(execBuffer bits for bank 2): write PlayerBufferRunCommand
export function readSlots(read: Read, first: number, count: number): Uint8Array[];
export function checkGuestFighting(s: BattleSnapshot, guestSlot3Species: number): CheckResult; // battleMonSpecies[2] === guestSlot3Species
```

- [ ] **Step 1: Failing tests** in `tag-battle.spec.ts`, using the fake bus pattern from `checks.spec.ts`:
  - `tryConvertToTag`:
    - writes `0x400009` when flags are `0x8` outside the battle loop;
    - returns false and writes nothing inside the loop or when flags are 0;
    - is idempotent once the bits are set.
  - `injectGuestMons`:
    - with 2 structs, writes slots 3 and 4 and zeroes slot 5;
    - throws on 0 or 4 structs, and on a struct that isn't 100 bytes.
  - `giveBank2ToHuman`:
    - writes `0x0802E3B5` to 0x3004FE8 only when `controllers[2] === partnerIdle` and the bank-2 exec bit is clear;
    - otherwise returns false.
  - `checkGuestFighting` passes only when the species matches.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(coop): add tag-battle memory operations`.
- [ ] **Step 3: Experiment E1, tag conversion.** On `role=solo-tag`, run the Task 2 trace with `armTagConversion` before the A-press and `tryConvertToTag` on every frame.
  - **Pass:** in the battle loop, flags include `0x400001`, `gBattlersCount === 4`, two player Pokémon appear on screen (screenshot), and `partySpecies[3..5]` were filled by the engine.
  - **On fail:** look for the engine's tag-battle flag and var instead. Search the ROM for the literal `0x00400001` near references to `gBattleTypeFlags` (`findLiteralRefs`, then REA `inspect_with_objdump` or the Ghidra Thumb disassembly around the hits). Find the `FlagGet` argument, which is CFRU default `FLAG_TAG_BATTLE` 0x908, and `VAR_PARTNER` (default 0x5011). Then retry by setting those. Record either outcome.
- [ ] **Step 4: Experiment E2, injection.** Guest structs come from `guest.state` slots 0–2, or from the synthetic guest (enemy party slots 0–2 of `trainer-battle.state`). Using the Task 2 timing, call `injectGuestMons` on the first frame after the engine fills `partySpecies[3]`.
  - **Pass:** `checkGuestFighting` passes once the battle loop runs, and the partner's on-screen Pokémon is the guest's (screenshot).
  - **On fail**, the NPC's Pokémon are shown. Move the injection to the earliest frame after conversion, then to every frame until `battleMonSpecies[2]` is set, and record which works.
- [ ] **Step 5: Experiment E3, bank 2 to a human.** From the trace with E1 and E2 on, take `partnerIdle`: the value `controllers[2]` holds on most battle-loop frames while bank 2 is idle. Call `giveBank2ToHuman` every frame until it returns true.
  - **Pass:** after bank 0 chooses (scripted A, A), the move menu appears for bank 2's Pokémon, and a scripted A selects its first move. This shows the AI partner is not choosing.
  - **Also record:** the frames where `activeBattler === 2` while the menu waits. Task 4's routing rule is built from them.
- [ ] **Step 6:** Write up E1–E3 in `battle-spike.md` with frames, values and screenshots. Commit: `docs(research): record tag conversion, injection and bank-2 handover`.

### Task 4: Lockstep core and key routing (pure)

**Files:**
- Create: `apps/web/src/lib/coop/lockstep.ts`, `lockstep.spec.ts`, `apps/web/src/lib/coop/routing.ts`, `routing.spec.ts`

**Interfaces:**
```ts
export const INPUT_DELAY = 4; // frames
export class Lockstep {
  constructor(startFrame: number);
  /** Local keys sampled now are scheduled for frame `current + INPUT_DELAY`; returns that frame. */
  scheduleLocal(mask: number): number;
  addRemote(frame: number, mask: number): void; // throws on a conflicting duplicate; ignores an identical one
  /** Both masks for `current`, or null if one is missing. Frames before startFrame + INPUT_DELAY use 0 for both. */
  inputsForCurrent(): { local: number; remote: number } | null;
  advance(): void; // only after inputsForCurrent() !== null; throws otherwise
  readonly current: number;
}
export interface RouteState { inBattleLoop: boolean; activeBattler: number }
export function routeKeys(s: RouteState, host: number, guest: number): number;
```

- [ ] **Step 1: Failing tests.**
  - `Lockstep`:
    - the first `INPUT_DELAY` frames are ready with zeros;
    - frame `start + 4` is not ready until both the local and the remote mask exist;
    - an identical duplicate `addRemote` is ignored, a conflicting one throws;
    - `advance()` while not ready throws;
    - remote input for a past frame throws.
  - `routeKeys`:
    - outside the battle loop it returns `host`;
    - in the loop with `activeBattler === 2` it returns `guest`, and with 0 it returns `host`.
    - Adjust these cases only through a ledgered ruling backed by Task 3's E3 frames.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(coop): add lockstep core and key routing`.

### Task 5: Tab messages and session state machine

**Files:**
- Create: `apps/web/src/lib/coop/messages.ts`, `messages.spec.ts`, `apps/web/src/lib/coop/session.ts`, `session.spec.ts`
- Modify: `apps/web/src/routes/dev/coop/+page.svelte` (`role=host` and `role=guest`)

**Interfaces:**
```ts
export type CoopMessage =
  | { t: 'hello'; role: 'host' | 'guest'; romSha1: string }
  | { t: 'guest-mons'; mons: number[][] }                       // 1..3 × 100 bytes
  | { t: 'start'; state: number[]; epochMs: number; guestSlot3Species: number }
  | { t: 'input'; frame: number; mask: number }
  | { t: 'hash'; frame: number; sha1: string }
  | { t: 'end'; frame: number; slots: number[][] }              // gPlayerParty[3..5] after the battle
  | { t: 'bye'; reason: string };
export function parseMessage(data: unknown): CoopMessage | null; // null for anything malformed (wrong types, mask > 0x3ff, mon not 100 bytes)

export type SessionPhase = 'waiting' | 'preparing' | 'battling' | 'ended' | 'desynced' | 'partner-lost';
export const HASH_EVERY = 60;          // frames
export const PARTNER_TIMEOUT_MS = 5000;
export interface SessionDeps { emu: EmulatorDebug; send(m: CoopMessage): void; now(): number }
// Checkpoint hashes use hashMemory (lib/game/replay.ts); per-frame keys use routeKeys (Task 4).
export class CoopSession { constructor(role: 'host' | 'guest', deps: SessionDeps); receive(m: CoopMessage): void; tick(localMask: number): Promise<void>; readonly phase: SessionPhase }
```

- [ ] **Step 1: Failing tests** in `messages.spec.ts`:
  - each message type round-trips through `JSON.parse(JSON.stringify(m))`;
  - `parseMessage` returns null for `{ t: 'input', frame: -1, mask: 1 }`, for `mask: 0x400`, for a mon of 99 bytes, and for an unknown `t`.
- [ ] **Step 2: Failing tests** in `session.spec.ts`, with a fake emulator (pattern from `mgba.spec.ts`) and a fake clock. Covers Review Focus 1 and 2.
  - A `hash` for frame 60 that differs from the local hash moves the phase to `desynced`, sends `bye`, and stops stepping.
  - No remote input for `PARTNER_TIMEOUT_MS` while `battling` moves the phase to `partner-lost`.
  - A `hello` with a different `romSha1` is rejected, and the phase stays `waiting`.
- [ ] **Step 3:** FAIL, then implement, then PASS.
- [ ] **Step 4: Wire the page.**
  - **Host:**
    1. Boot and load `host-trainer.state`.
    2. Wait for `guest-mons`.
    3. Run Task 3's conversion, injection and handover.
    4. At the first battle-loop frame where `giveBank2ToHuman` has succeeded, take `saveStateBytes`, load it locally too, set the clock, and send `start`.
  - **Guest:**
    1. Boot and load `guest.state` or the synthetic guest.
    2. Send `guest-mons`.
    3. Stash its own state with `saveStateBytes`.
    4. On `start`, load the host state and set the clock.
  - **Both:** a `requestAnimationFrame` loop calls `tick` with the tab's held keys (the probe's keyboard mapping).
- [ ] **Step 5:** Commit: `feat(coop): add tab messages, session state machine and lab page`.

### Task 6: Full co-op battle, extraction and write-back (E4–E5)

**Files:**
- Create: `apps/web/src/lib/coop/write-back.ts`, `write-back.spec.ts`
- Modify: `session.ts` (end detection), `docs/research/battle-spike.md`

**Interfaces:**
```ts
/** Replaces each party slot whose personality+OT ID matches an updated struct. Throws if any updated struct matches no slot. */
export function writeBack(party: readonly Uint8Array[], updated: readonly Uint8Array[]): Uint8Array[];
```
- **End detection** in `session.ts`: the first frame where `gBattleOutcome !== 0`. Both tabs record `readSlots(read, 3, 3)` at that frame and the host sends `end`.

- [ ] **Step 1: Failing tests** (Review Focus 5):
  - `writeBack` replaces slot 1 when updated struct A matches it by personality and OT ID, and leaves the other slots byte-identical;
  - it throws `/no matching/` for a struct whose personality matches nothing;
  - it throws when two party slots share a personality and OT ID.
- [ ] **Step 2:** FAIL, then implement, then PASS.
- [ ] **Step 3: Guest finish.** On `end`, the guest:
  1. compares the host's `slots` with its own extracted slots (they must be byte-identical);
  2. loads its stashed state;
  3. replaces its party with `writeBack(...)` through `writeBytes`;
  4. runs `checkParty` on itself.
- [ ] **Step 4: Experiment E4, lockstep (browser, two Chrome tabs).** Run 3 full battles: 2 scripted (the host and guest each send a fixed input script, `maskAt`) and 1 played by the owner by hand, switching tabs.
  - **Pass:** each battle reaches `gBattleOutcome !== 0` in both tabs with no desync, and every 60-frame hash is equal.
  - **Record:** frames per battle, the measured frame rate, and the worst wait for partner input.
- [ ] **Step 5: Experiment E5, results.**
  - **Pass:** the guest's post-battle structs are identical in both tabs; after write-back, the guest's own party shows the changed HP and PP; the host's party after the battle shows its own Pokémon (no guest data).
  - **Record, don't fix:**
    - whether guest Pokémon gained EXP (expected **no**: `exp.c` loops only slots 0–2 under `INGAME_PARTNER`);
    - how a guest level-up or move-learn prompt behaves;
    - whose name and back sprite the partner shows.
- [ ] **Step 6:** Write up E4 and E5 with evidence. Commit: `feat(coop): play a full lockstep tag battle across two tabs`.

### Task 7: One-Pokémon trainer (stretch), ADR and wrap-up

**Files:**
- Create: `docs/adr/0001-coop-battle-mechanism.md`
- Modify: `docs/research/battle-spike.md`, `docs/architecture/implementation-roadmap.md`

- [ ] **Step 1: Stretch E6.** Source evidence first: CFRU `build_pokemon.c:435` drops `DOUBLE | INGAME_PARTNER` when the enemy has at most one usable Pokémon ("Error prevention"). If `one-mon-trainer.state` exists, run E1 on it and record whether the battle stays single. Otherwise record the source evidence alone and mark it *unconfirmed at runtime*.
- [ ] **Step 2: Write the ADR**, with a verdict and evidence for each criterion:
  - **Go:** E1–E5 pass with memory writes only, 3/3 battles with zero desyncs, and identical extraction in both tabs.
  - **ROM-patch fallback:** the battle works, but a needed step (conversion, handover, or guest EXP) can't be done reliably with memory writes. Name the step and the smallest code change.
  - **Stop / hybrid:** lockstep can't stay in sync, or the tag battle crashes or soft-locks with guest Pokémon. Then name the documented hybrid fallback as the next step.
  - Also list what Phase 4 inherits: EXP handling, evolution suppression (`gLeveledUpInBattle` bits 3–5), the partner's name and sprite, bag policy, and disconnect recovery.
- [ ] **Step 3:** Add the Plan C outcome to the roadmap under Phase 2, in the same format as Plan A's.
- [ ] **Step 4:** `pnpm test && pnpm check`, then push and open the PR with the verdict.
