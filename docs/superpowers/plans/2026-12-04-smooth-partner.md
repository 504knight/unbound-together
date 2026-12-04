# Smooth Partner Movement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The partner walks, runs and bikes as smoothly as the local player. Each step glides at the game's real speed, and the walk cycle animates on the receiver, however unevenly the updates arrive.

**Architecture:**
- **Today:** the receiver interpolates between the last two updates, at a speed guessed from the gap between them. It draws whichever walk frame the last update carried, which is sampled at ≤ 10 Hz.
- **Steps instead of positions.** The sender adds how fast its current step is (`step_frames`, in game frames per tile, read from memory). It also adds where its sprite's animations live in ROM (`anims` and `images`).
- **Step player.** The receiver queues the partner's steps and plays them back about 120 ms behind real time, at their real duration. It catches up if it falls behind.
- **Local walk cycle.** The receiver runs the walk cycle itself from the partner's own ROM animation table.
- **Exact local camera.** The local player's own position is read exactly from the camera, instead of being interpolated at walking speed. Otherwise the partner drifts against the map whenever the local player runs.

**Tech Stack:** SvelteKit + TS (Vitest), protobuf-es + Go protobuf (`pnpm --filter @unbound/protocol gen`), mGBA WASM dev hooks for evidence.

**Spec:** the owner's request (2026-12-04): "the walking for the other player is decent, but not completely smooth", plus the agreed approach: real step speeds, a small buffer and a local walk cycle. The constraints come from [ADR 0002](../../adr/0002-partner-rendering.md) (overlay, read-only) and [ADR 0003](../../adr/0003-partner-sprite-source.md) (ROM addresses plus 16 colours; pixels from the receiver's own ROM). No separate spec document; this plan's Goal is the spec.

## Global Constraints

- Emulator memory is only read, never written, for presence (ADR 0002).
- Only ROM addresses and the player's 16 colours describe the sprite on the wire. No pixels or other game graphics are sent, bundled or committed. The repo is public.
- Never trust client-submitted data. Every new wire field is validated, and anything invalid falls back to today's behaviour: the sender's frame, or the marker.
- Don't claim addresses or behaviour without evidence. Every new address or constant gets a row in `docs/research/address-verification.md` with how it was checked.
- Presence stays latest-wins and droppable, at most 10 Hz (`PUBLISH_MIN_MS`). The server's 20/s presence bucket is unchanged.
- TDD for logic, no test bloat. Feature branch `feat/smooth-partner`, small commits, then push and open a PR. The owner merges.

## Review Focus

1. **Speed changes mid-route** (walk → run → walk, getting on a bike). Each queued step plays at its own speed; no step inherits the next one's speed.
2. **A burst after a stall** (Wi-Fi hiccup, then 4 updates at once). The partner catches up smoothly within about a second, with no teleport, unless it is more than 4 steps behind, when it snaps.
3. **Turning on the spot and bumping into a wall** (facing changes without a tile change). The partner faces the new way at once and does not play a walk cycle across a tile.
4. **Hostile or garbage `step_frames`, `anims` or `images`** (0, huge, out-of-ROM, misaligned). Clamped or rejected. The partner falls back to the sender's frame or the marker. Nothing throws, and nothing is read outside ROM.
5. **The local player running while the partner stands still.** The partner stays fixed to its map tile and doesn't slide against the map.

---

## File Structure

- `docs/research/address-verification.md`: a new section, "Movement speed, animation and camera (smooth partner Task 1)".
- `docs/adr/0004-partner-movement-playback.md` (new): the decision and limits.
- `apps/web/src/lib/game/symbols.ts`: new candidates and constants from Task 1.
- `apps/web/src/lib/game/player-state.ts`: `PlayerState.stepFrames`, read from memory.
- `apps/web/src/lib/game/sprite-ref.ts`: `SpriteRef.anims` and `SpriteRef.images`, read and validated.
- `packages/protocol/proto/unbound/v1/overworld.proto`: the new fields; regenerate.
- `apps/web/src/lib/coop/step-player.ts` (new): the partner's step queue and playback clock. Pure.
- `apps/web/src/lib/game/walk-cycle.ts` (new): which ROM frame the partner shows at a point in a step. Pure, reads ROM through `Read`.
- `apps/web/src/lib/game/camera.ts` (new): the local player's exact sub-tile position from memory.
- `apps/web/src/lib/coop/room.svelte.ts`, `apps/web/src/lib/ui/PartnerOverlay.svelte`: wiring.
- `docs/testing/iphone.md`, `docs/backlog.md`: record the custom-look phone results; add the smooth-movement phone check.

---

### Task 1: Evidence: step speed, walk animation, camera offset

This task produces no app code, only evidence. It is a **gate**: Tasks 2–5 use exactly what it records. If a question has no reliable answer, the fallbacks are fixed below; take one and ledger it as a ruling.

**Files:**
- Modify: `docs/research/address-verification.md` (new section)
- Create: `docs/adr/0004-partner-movement-playback.md`
- Modify: `apps/web/src/lib/game/symbols.ts` (candidates with source `'runtime search (ADR 0004)'`, constants)

**Interfaces:**
- Produces, in `symbols.ts`:
  - `STEP_FRAMES_BY_SPEED: Readonly<Record<number, number>>`: speed code → game frames per tile. It holds at least walk, run, Mach bike, Acro bike and surf.
  - The address and offset that give the current speed code.
  - `ANIM_GO_BY_FACING` (or the rule for it): which `animNum` the player sprite uses while stepping in each direction, per sheet.
  - `CAMERA_OFFSET`: how to read the camera's sub-tile pixel offset.
- Every value comes from runtime evidence on the `overworld` fixture (plus Brandon's save for a custom look), using the dev hooks `__utCore()` (`setStepped`, `stepFrames`, `setKeys`, `readBytes`).

- [ ] **Step 1: Measure frames per tile.**
  - In stepped mode, hold a direction and record the frame on which `gEventObjects[player].currentCoords` changes, for each of:
    - walking (no B);
    - running (B held);
    - Mach bike and Acro bike (the fixture's bag permitting; otherwise ledger as unobserved);
    - surfing (if reachable; otherwise ledger as unobserved).
  - Expected (FireRed values, to confirm or refute): walk 16, run 8, Mach bike up to 4, surf 8.
  - Record the measured numbers.
- [ ] **Step 2: Find the speed signal.**
  - Look for a byte that tells these modes apart *during* the step. Candidates, in FireRed layout:
    - `gEventObjects[id].movementActionId` (+0x1C);
    - `gPlayerAvatar.runningState` (+0x02);
    - the `gPlayerAvatar.flags` bits (DASH 0x80, bikes 0x02/0x04, surf 0x08).
  - Accept a signal that maps one-to-one onto the measured step lengths across at least 20 steps per mode.
  - **Fallback:** if none is reliable, the sender times its own steps. It sends the number of game frames between its last two tile changes (`frameCount()` deltas), and `0` before the first step.
- [ ] **Step 3: Map the walk animation.**
  - While stepping, record `gSprites[spriteId].animNum` (+0x2A) per direction for walking and running.
  - Read that animation's `AnimFrameCmd` list from ROM (`anims[animNum]`; each cmd has `imageValue` in bits 0–15, duration in bits 16–21 and hFlip in bit 22; `0xFFFF` in the low half means jump or end).
  - Confirm that the cmd durations sum to one step's frames (e.g. 16 for walk), and that `images[imageValue]` matches VRAM through the step.
  - Record the `animNum` for "face" (standing) and "go" (stepping) for each direction.
- [ ] **Step 4: Verify the camera offset.**
  - Read `gSpriteCoordOffsetX`/`Y` (0x2021BC8/0x2021BCA, currently **unverified**) every frame across one walking step and one running step.
  - Accept them if they move by exactly 16 px per tile, in the direction of travel, in step with the map scroll.
  - Also record the sign convention.
  - **Fallback:** the player sprite's `gSprites` position plus `x2`/`y2`, if those track the scroll instead.
  - **Fallback 2:** keep today's interpolation for the local player, but at the measured `step_frames` of the local step.
- [ ] **Step 5: Write ADR 0004.**
  - It covers the step player, the local walk cycle, the exact camera, and these wire fields:
    - `PlayerStateUpdate.step_frames`, a uint32: frames per tile of the step in progress, or 0;
    - `OverworldSprite.anims` and `OverworldSprite.images`, uint32 ROM addresses.
  - Limits: the walk cycle follows Unbound's anim table only for sprites whose go-animations were observed; any other sprite shows the sender's frame.
  - Write the evidence rows in `address-verification.md`, and add the `symbols.ts` candidates and constants.
- [ ] **Step 6: Commit.**

```bash
git add docs/research/address-verification.md docs/adr/0004-partner-movement-playback.md apps/web/src/lib/game/symbols.ts
git commit -m "docs(research): measure step speed, walk animation and camera offset"
```

---

### Task 2: Sender: step speed and animation pointers on the wire

**Files:**
- Modify: `packages/protocol/proto/unbound/v1/overworld.proto`, then run `pnpm --filter @unbound/protocol gen`
- Modify: `apps/web/src/lib/game/player-state.ts`, `apps/web/src/lib/game/sprite-ref.ts`, `apps/web/src/lib/coop/room.svelte.ts` (receive mapping)
- Test: `apps/web/src/lib/game/player-state.spec.ts`, `apps/web/src/lib/game/sprite-ref.spec.ts`, `apps/web/src/lib/coop/room.spec.ts`

**Interfaces:**
- Consumes: Task 1's speed signal and `STEP_FRAMES_BY_SPEED`, or the timing fallback.
- Produces:
  - `PlayerState.stepFrames: number`: game frames per tile for the step in progress, or 0 if unknown.
  - `SpriteRef.anims: number` and `SpriteRef.images: number`: ROM addresses.
  - `validSpriteRef` checks that `anims` is in ROM, 4-aligned and readable for 4 bytes, and that `images` is in ROM, 4-aligned and readable for 8 bytes.
  - `RoomController` keeps `stepFrames` on the partner's state. Invalid values become `0`: an integer outside 1–64 is invalid.
- Proto: `PlayerStateUpdate.step_frames = 9` (uint32); `OverworldSprite.anims = 7`, `images = 8` (uint32).

- [ ] **Step 1: Write the failing tests.**
  - `player-state.spec`: `'reads stepFrames from the speed signal (walk 16, run 8)'`, using the fake-bus pattern already in the file. (Under the fallback: `'stepFrames is the frame gap between the last two tile changes'`.)
  - `sprite-ref.spec`: `'returns the sprite's anims and images addresses'`, and `'rejects anims or images outside ROM or misaligned'` (using `validSpriteRef` with `anims: 0x02000000`, `images: 0x08000002`).
  - `room.spec`: `'keeps a valid stepFrames and zeroes an invalid one'`, delivering `stepFrames` 8, 0, 65 and 1.5 and expecting 8, 0, 0 and 0.
- [ ] **Step 2: Run them.** `cd apps/web && npx vitest run src/lib/game src/lib/coop`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Add the proto fields and regenerate. Read the speed in `readPlayerState`. Read `anims` and `images` in `SpriteReader`; it already reads both pointers, so add them to the ref. Extend `validSpriteRef` and `sameSprite`, and map the new fields on receive.
- [ ] **Step 4: Run.** The same command, then `pnpm ci:generated`. Expected: all PASS; "generated protobuf code is up to date" (after commit).
- [ ] **Step 5: Commit.** `feat(web): send the step speed and the sprite's animation pointers`

---

### Task 3: Receiver: the step player

**Files:**
- Create: `apps/web/src/lib/coop/step-player.ts`
- Test: `apps/web/src/lib/coop/step-player.spec.ts`
- Modify: `apps/web/src/lib/coop/room.svelte.ts` (`partnerAt` uses the step player; `#prev`/`#cur` interpolation removed); `apps/web/src/lib/coop/presence.ts` (`interpolate` stays only if the local fallback in Task 5 needs it)

**Interfaces:**
- Consumes: `PlayerState` with `stepFrames` (Task 2).
- Produces:

```ts
export const PLAYBACK_DELAY_MS = 120;
export const MAX_BEHIND_STEPS = 4;
export interface PartnerPose {
  x: number; y: number;          // fractional tiles
  mapGroup: number; mapNum: number;
  facing: number;
  /** 0..1 progress through the step being played, or null when standing. */
  stepProgress: number | null;
  stepFrames: number;            // of the step being played (0 when standing)
  movement: number;
}
export class StepPlayer {
  push(state: PlayerState, atMs: number): void;
  at(nowMs: number): PartnerPose | null;
  reset(): void;
}
```

- Rules:
  - A tile change of exactly 1 queues a step lasting `stepFrames × 1000/60` ms (or `STEP_MS` when `stepFrames` is 0). It starts at `max(arrival + PLAYBACK_DELAY_MS, end of the previous step)`.
  - Facing or movement changes without a tile change apply immediately to the standing pose.
  - A jump of more than 1 tile, a map change, or more than `MAX_BEHIND_STEPS` queued steps snaps to the latest state and clears the queue.
  - When behind (the queue holds 2–4 steps), play the queued steps 1.5× faster until caught up.

- [ ] **Step 1: Write the failing tests** in `step-player.spec.ts`. Use `ms(frames) = frames * 1000 / 60`.
  - `'plays a step at its own speed however late the update arrives'`: push x 10 at t 0, then x 11 (`stepFrames` 16) at t 30. At t 30+120+ms(8), x is ≈ 10.5. At t 30+120+ms(16), x is 11.
  - `'a run step is twice as fast as a walk step'`: `stepFrames` 8 reaches x 11 by start + ms(8).
  - `'each queued step keeps its own speed'`: a walk step, then a run step pushed 50 ms later. The second step starts when the first ends and lasts ms(8).
  - `'catches up after a burst without snapping'`: 3 steps pushed at the same instant, each finishing 1.5× faster than its `stepFrames`. The last one ends before 3 × ms(16).
  - `'snaps when too far behind, on a jump, or on a map change'`: 5 steps queued snaps to the last tile; x 10 → 13 snaps; a mapNum change snaps.
  - `'turns on the spot at once'`: facing 1 → 4 with no tile change. `at()` shows facing 4 with `stepProgress` null.
  - `'is null before anything is pushed'`.
- [ ] **Step 2: Run.** `npx vitest run src/lib/coop/step-player.spec.ts`. Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement `StepPlayer`** per the rules above. In `RoomController`:
  - `partnerAt(nowMs)` returns `this.#player.at(nowMs)`, a `PartnerPose`.
  - Receiving `playerState` calls `this.#player.push(state, this.now())`.
  - `#forgetPartner` calls `this.#player.reset()`.
  - Keep the existing room.spec rule that a sprite-only update must not disturb the glide; it now holds because a sprite-only update queues no step.
- [ ] **Step 4: Run.** `npx vitest run src/lib/coop`. Expected: all PASS, after updating room.spec's `partnerAt` expectations to `PartnerPose` (same x/y semantics).
- [ ] **Step 5: Commit.** `feat(web): play the partner's steps back at their real speed`

---

### Task 4: Receiver: the local walk cycle

**Files:**
- Create: `apps/web/src/lib/game/walk-cycle.ts`
- Test: `apps/web/src/lib/game/walk-cycle.spec.ts`
- Modify: `apps/web/src/lib/ui/PartnerOverlay.svelte` (draw the frame `walkFrame` picks)

**Interfaces:**
- Consumes: `SpriteRef` with `anims`/`images` (Task 2), `PartnerPose` (Task 3), and Task 1's `ANIM_GO_BY_FACING` and face-animation rule.
- Produces:

```ts
/** The frame to draw for the partner now: ROM tiles and flip, or null to keep ref's own frame. */
export function walkFrame(read: Read, ref: SpriteRef, pose: PartnerPose): { tiles: number; hFlip: boolean } | null;
```

- Rules:
  - When stepping, pick the "go" animation for `pose.facing`. Walk its cmds to the frame at `stepProgress × (sum of cmd durations)`, and return `images[imageValue].data` and the cmd's hFlip.
  - When standing, use the "face" animation's first frame for `pose.facing`.
  - Return null, so the overlay keeps the sender's frame, when:
    - any pointer read is outside ROM;
    - the cmd list has more than 16 cmds before an end or jump;
    - the image size isn't `width × height / 2`.
  - The overlay builds `{ ...ref, tiles, hFlip }` and draws it through the existing `spriteFrames` cache, so `validSpriteRef` still guards it.

- [ ] **Step 1: Write the failing tests**, using a fake ROM in the style of `sprite-ref.spec` world().
  - `'standing shows the face frame for the facing'`
  - `'mid-step shows the go animation's frame for that point in the step'` (2 cmds of 8 frames each: progress 0.25 gives frame A, 0.75 gives frame B)
  - `'east uses the flipped west frames'` (hFlip from cmd bit 22)
  - `'returns null for an anims pointer outside ROM or a runaway cmd list'`
- [ ] **Step 2: Run.** `npx vitest run src/lib/game/walk-cycle.spec.ts`. Expected: FAIL, the module is missing.
- [ ] **Step 3: Implement `walkFrame`.** Wire it into `PartnerOverlay.draw()` between `room.partnerSprite()` and `spriteImage(...)`, falling back to `ref` when it returns null.
- [ ] **Step 4: Run** `npx vitest run src/lib/game src/lib/coop`, then `pnpm lint && pnpm check`. Expected: PASS, 0 errors.
- [ ] **Step 5: Commit.** `feat(web): animate the partner's walk cycle locally from the ROM`

---

### Task 5: The local player's exact camera, docs, and the Chrome check

**Files:**
- Create: `apps/web/src/lib/game/camera.ts`
- Test: `apps/web/src/lib/game/camera.spec.ts`
- Modify: `apps/web/src/lib/ui/PartnerOverlay.svelte` (`me` from the camera instead of `interpolate(selfPrev, selfCur)`), `docs/testing/iphone.md`, `docs/backlog.md`

**Interfaces:**
- Consumes: Task 1's `CAMERA_OFFSET` rule (or its fallback).
- Produces: `readCameraTile(read: Read, self: PlayerState): { x: number; y: number } | null`, the local player's fractional tile position as the camera shows it.

- [ ] **Step 1: Write the failing tests** in `camera.spec.ts`, using a fake bus.
  - `'is the player's tile when the camera offset is at rest'`
  - `'is half a tile east halfway through an eastward step'` (offset per Task 1's sign convention)
  - `'is null when the offset is outside one tile (warp, cutscene camera)'`
- [ ] **Step 2: Run.** `npx vitest run src/lib/game/camera.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and use it for `me` in `PartnerOverlay`. When it returns null, use the player's tile (no glide).
- [ ] **Step 4: Docs.**
  - In `iphone.md`'s "Partner sprite check", fill in the owner's results from 2026-12-04:
    - "Each phone shows the other player as their trainer sprite": **Pass** (a customised girl and boy, each as customised);
    - "Walking, running and turning": **Partly**: "decent, not completely smooth" (fixed by this plan, pending a recheck);
    - bike, night and surf: not tested.
  - Add rows: "Partner walking and running looks as smooth as your own player", and "Running past a standing partner: the partner stays on its tile".
  - In `backlog.md`, tick "Animation is sent at ≤ 10 Hz" (replaced by the local walk cycle) and the overlay smoothness item, if the Chrome check passes.
- [ ] **Step 5: Chrome check (owner's tab plus headless partner, as in the sprite plan).**
  - Have the headless partner walk, run and turn. Sample `room.partnerAt()` every animation frame for 6 s, and check the per-frame x change while stepping:
    - walking: it stays within ±10% of 1/16 tile per frame;
    - running: it stays within ±10% of 1/8 tile per frame.
  - Run the local player past a standing partner, and check that the partner's screen x changes by exactly −16 px per tile the local player moves.
  - Expected: no jump over 1/4 tile in one frame.
- [ ] **Step 6: Full checks.** `pnpm lint && pnpm lint:go && pnpm check && pnpm --filter web test && pnpm ci:generated`. Expected: all pass.
- [ ] **Step 7: Commit.** `feat(web): the overlay follows the camera exactly; smooth movement docs`
