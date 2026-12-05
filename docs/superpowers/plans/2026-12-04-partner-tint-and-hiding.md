# Partner Night Tint and Hiding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The partner dims with the scene at night and through screen fades, and is not drawn while the local game shows a conversation, a menu, a scene or a battle.

**Architecture:**

- A pure module fits the game's palette blend from the local player's untinted and hardware colours, and applies it to the partner's colours.
- The overlay hides the partner whenever `isSafePoint` (already verified: overworld callback and no script lock) is false. This replaces the battle-only check.
- All reads are peeks (ADR 0005).

**Tech Stack:** SvelteKit + TypeScript, Vitest, mGBA WASM.

**Spec:** `docs/superpowers/specs/2026-12-04-partner-tint-and-hiding-design.md`

## Global Constraints

- Presence only reads memory; never write to emulator memory (ADR 0002).
- Per-frame cosmetic reads use `core.peekBytes`, never `readBytes` (ADR 0005, `CLAUDE.md`).
- No wire-format or server changes. `SpriteRef` (what is sent) is unchanged.
- No claims without evidence: every address or behaviour relied on gets a row in `docs/research/address-verification.md`.
- The repo is public: no screenshots of game graphics, saves or fixtures are committed.
- Blend formula (CFRU `dns.c` `FadeColourForDNS`, also FireRed's palette fades), per 5-bit channel: `out = c + (((blend − c) × coeff) >> 4)`, `coeff` 0–16. Colours that are black untinted (`0x0000`) are not blended.
- Colours are BGR555 little-endian u16: `r = w & 31`, `g = (w >> 5) & 31`, `b = (w >> 10) & 31`. Bit 15 is ignored (mask `0x7fff`).
- Checks before the PR: `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`.

## Review Focus

1. **A torn read during a fade** (the two palettes read a frame apart) gives no fit. The partner must keep the last tint, not flash to full brightness at night (Task 1 test: `keeps the last tint when a read doesn't fit`).
2. **A fade to black** (door, warp) must turn the partner black with the scene, not leave it untinted (Task 1 test: `fits a fade to black`).
3. **No local sprite** (`paletteSlot` null, for example the player invisible in a scene) keeps the last tint (Task 1 test: `keeps the last tint when there is no palette slot`).
4. **Bit 15 set** in a palette word must not break the fit (Task 1 test: `ignores bit 15`).
5. **Full-screen menus** (bag, party, Pokédex) leave the overworld callback. The partner must be hidden there too, not drawn over the menu. This is covered by `isSafePoint`'s existing tests, and checked live in Task 3.

---

### Task 1: Scene tint module

**Files:**

- Create: `apps/web/src/lib/game/scene-tint.ts`
- Create: `apps/web/src/lib/game/scene-tint.spec.ts`
- Modify: `apps/web/src/lib/game/symbols.ts`: add `export const OBJ_PALETTE_RAM = 0x05000200;` next to `OBJ_VRAM`, with a doc line: hardware OBJ palettes, the tinted colours.

**Interfaces:**

- Produces:
  - `interface Tint { coeff: number; r: number; g: number; b: number }`;
  - `const NO_TINT: Tint` (`coeff` 0, every channel 0);
  - `fitTint(unfaded: Uint8Array, hardware: Uint8Array): Tint | null`;
  - `applyTint(colors: Uint8Array, tint: Tint): Uint8Array`, where 32 bytes in give 32 new bytes out;
  - `class TintTracker { at(read: Read, slot: number | null): Tint }`.
- `TintTracker.at` reads 32 bytes at `candidate('gPlttBufferUnfaded').address + OBJ_PALETTE_OFFSET + slot * 32` and 32 bytes at `OBJ_PALETTE_RAM + slot * 32`, then fits them.
  - When the fit gives `null`, or `slot` is null, it returns the last good tint (starting at `NO_TINT`).

- [ ] **Step 1: Write the failing tests** in `scene-tint.spec.ts`.
  - Build a 16-colour test palette with:
    - index 0 black;
    - 15 varied colours, every channel between 2 and 30;
    - one of them also black, at index 7.
  - Helpers:
    - `blend(palette, coeff, r, g, b)` applies the formula from Global Constraints, the test's own copy;
    - `words`/`bytes` convert between u16 arrays and LE bytes.

```ts
it("fits a night tint exactly", () => {
  const night = blend(palette, 8, 5, 5, 15);
  const t = fitTint(palette, night)!;
  expect(t.coeff).toBeGreaterThan(0);
  expect(applyTint(palette, t)).toEqual(night);
  // Another palette (the partner's) comes out within 1 per channel of the true blend.
  expect(
    maxChannelDiff(applyTint(partner, t), blend(partner, 8, 5, 5, 15)),
  ).toBeLessThanOrEqual(1);
});
it("is no tint indoors or by day", () => {
  expect(applyTint(partner, fitTint(palette, palette)!)).toEqual(partner);
});
it("fits a fade to black", () => {
  const black = blend(palette, 16, 0, 0, 0);
  expect(applyTint(partner, fitTint(palette, black)!)).toEqual(
    blend(partner, 16, 0, 0, 0),
  );
});
it("leaves black black", () => {
  expect(words(applyTint(palette, { coeff: 16, r: 31, g: 31, b: 31 }))[7]).toBe(
    0,
  );
});
it("ignores bit 15", () => {
  const night = blend(palette, 8, 5, 5, 15);
  expect(fitTint(withBit15(palette), night)).not.toBeNull();
});
it("is null when the colours do not fit one blend", () => {
  expect(fitTint(palette, scrambled(palette))).toBeNull();
});
it("tolerates a couple of exempt colours", () => {
  const night = blend(palette, 8, 5, 5, 15);
  expect(fitTint(palette, keep(night, palette, [3, 9]))).not.toBeNull(); // 2 of 14 untinted
});
// TintTracker, with a fake bus holding gPlttBufferUnfaded + 0x200 and OBJ_PALETTE_RAM for slot 2.
it("keeps the last tint when a read does not fit", () => {
  /* at() with a night pair, then a scrambled pair: the second returns the night tint */
});
it("keeps the last tint when there is no palette slot", () => {
  /* at() with a night pair on slot 2, then at(read, null): the night tint */
});
it("starts with no tint", () => {
  expect(new TintTracker().at(emptyBus, null)).toEqual(NO_TINT);
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `cd apps/web && npx vitest run src/lib/game/scene-tint.spec.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `scene-tint.ts`.** The fit:
  - Skip the indices whose untinted word (masked) is 0. Let `n` be the rest.
  - If `n < 4`, return `null`.
  - For each `coeff` from 0 to 16, and each channel, pick the blend value 0–31 that makes the most indices match on that channel. Then count the indices that match on all three channels.
  - Keep the best `coeff`; on a tie, keep the first.
  - Accept when `matched × 4 ≥ n × 3`; otherwise return `null`.
  - `applyTint` uses the same formula; untinted-black words stay 0.
  - Use JS `>>`, an arithmetic shift, as the game does.

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd apps/web && npx vitest run src/lib/game/scene-tint.spec.ts`
Expected: PASS (10 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/game/scene-tint.ts apps/web/src/lib/game/scene-tint.spec.ts apps/web/src/lib/game/symbols.ts
git commit -m "feat(web): fit the scene's palette tint from the player's colours"
```

### Task 2: The local player's palette slot

**Files:**

- Modify: `apps/web/src/lib/game/sprite-ref.ts` (`SpriteReader`)
- Test: `apps/web/src/lib/game/sprite-ref.spec.ts`

**Interfaces:**

- Produces: `SpriteReader.paletteSlot: number | null` (a getter), which is the OAM palette number (`attr2 >> 12`) of the last frame `read` returned.
  - It becomes null when `read` returns null, except while it is returning the lagged `#last` (then it keeps the last slot).
  - It is not part of `SpriteRef`.

- [ ] **Step 1: Write the failing tests** in `sprite-ref.spec.ts`, using that file's existing fake-bus helpers:
  - `'reports the palette slot of the frame it read'`: with `attr2` palette bits set to 2, `paletteSlot` is `2` after a successful `read`.
  - `'has no palette slot when there is no sprite'`: after a `read` that returns null (blank frame), `paletteSlot` is `null`.
- [ ] **Step 2: Run them to see them fail**

Run: `cd apps/web && npx vitest run src/lib/game/sprite-ref.spec.ts`
Expected: FAIL (`paletteSlot` undefined).

- [ ] **Step 3: Implement the getter** with a private `#slot`, set beside `#last`.
- [ ] **Step 4: Run the tests to see them pass.** Same command. Expected: PASS.
- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/game/sprite-ref.ts apps/web/src/lib/game/sprite-ref.spec.ts
git commit -m "feat(web): expose the local player's OBJ palette slot"
```

### Task 3: Overlay: tint the partner, hide it off the plain overworld

**Files:**

- Modify: `apps/web/src/lib/ui/PartnerOverlay.svelte`
- Modify: `apps/web/src/routes/+page.svelte` (lines ~120–135 and the `<PartnerOverlay>` props)

**Interfaces:**

- Consumes: `TintTracker`, `applyTint`, `Tint` (Task 1); `SpriteReader.paletteSlot` (Task 2); `isSafePoint(read: Read): boolean` (existing, `lib/game/safe-point.ts`).
- Produces: the props of `PartnerOverlay` change.
  - The `inBattle` prop is **replaced** by `hidden: () => boolean`, documented as true while the game isn't showing the plain overworld: a battle, a menu, a conversation or a scene.
  - A new `tint: () => Tint` prop is added: the scene's tint now.

- [ ] **Step 1: Wire the page.**
  - Keep a `TintTracker`.
  - Add `const hidden = () => !isSafePoint(peek)` and `const tint = () => tintTracker.at(peek, spriteReader.paletteSlot)`, where `peek = (a, n) => core.peekBytes(a, n)`.
  - Remove `inBattle` and any imports left unused.
- [ ] **Step 2: Use them in `draw`.**
  - The existing `if (inBattle()) return;` becomes `if (hidden()) return;`, in the same place: after the "on another map" note, before any drawing.
  - Call `tint()` once per frame after `readSelf()`.
  - Draw the sprite from `{ ...ref, colors: applyTint(ref.colors, t) }`. The frame cache key already includes the colours, so a steady tint decodes once.
  - The marker stays untinted.
- [ ] **Step 3: Type check and lint**

Run: `pnpm check && pnpm lint`
Expected: 0 errors.

- [ ] **Step 4: Live check in Chrome** (dev server, `__utDevBoot`, `overworld.state` fixture, headless partner from the scratchpad `partner.mjs`).
  - **Tint:**
    - In the page, run `const st = await import('/src/lib/game/scene-tint.ts')`.
    - At `setRtcFakeEpoch` 13:00 and at 21:00, read the local slot's unfaded and hardware palettes with `peekBytes`.
    - Expect `applyTint(unfaded, fitTint(unfaded, hw))` to equal `hw` both times, with `coeff` 0 at 13:00 and above 0 at 21:00.
    - Look at the partner at 21:00: it should be dimmed like the local player. Don't keep or commit the screenshot.
  - **Hiding:**
    - With the partner on screen, sample the overlay canvas alpha over the partner: it should be above 0.
    - Press START, then sample again: it should be 0.
    - Close the menu: back above 0.
    - Open the bag from START: 0.
    - Talk to an NPC or read a sign: 0, and record `sScriptContext2Enabled` = 1 there.
    - If any of these is wrong, stop and report.
- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/ui/PartnerOverlay.svelte apps/web/src/routes/+page.svelte
git commit -m "feat(web): tint the partner with the scene and hide it during menus and scenes"
```

### Task 4: Evidence and docs

**Files:**

- Modify: `docs/research/address-verification.md`:
  - add to the `sScriptContext2Enabled` row the Task 3 results (NPC/sign, bag);
  - add a row for OBJ palette RAM `0x05000200`: the 13:00 and 21:00 fit, with date and fixture.
- Modify: `docs/adr/0003-partner-sprite-source.md`: replace the "**Not tinted.**" consequence with how the tint is fitted (the formula, the fallback to the last tint, the marker untinted).
- Modify: `docs/backlog.md`, "From the partner sprite":
  - tint item `[x]`;
  - the layering item narrowed to pixel layering (roofs, treetops, tall grass), marked lower priority, noting that menus and conversations now hide the partner;
  - the bike/surf item notes that it gets its own plan next.
- Modify: `docs/testing/iphone.md`: two pending rows.
  - "Evening/night: the partner dims like your own character; through a door both fade together".
  - "Talking to someone, a sign, START, the bag: the partner disappears and comes back after".

- [ ] **Step 1: Write the doc changes above.**
- [ ] **Step 2: Run the full checks**

Run: `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`
Expected: all pass.

- [ ] **Step 3: Commit**

```bash
git add docs
git commit -m "docs: record partner tint and hiding evidence, update backlog and phone checks"
```
