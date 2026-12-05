# Full Gym Recipes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A shared gym win records the badge, the leader flag and the gym's story writes in the partner's game, but only once the partner has reached that gym in their own story.

**Architecture:**

- **`flags.ts`:** learns CFRU's expanded flag and var regions, each with its own verified/candidate status.
- **`recipes.ts`:** gains `clearFlag`/`raiseVar` ops, a single `applyOp`, and a per-recipe `requires` (story var ≥ value, or `'not-located'`).
- **`CampaignApplier`:** before writing, it waits on `requires`. It blocks a recipe whose ready check isn't located, even in DEV.

**Tech Stack:** TypeScript, Vitest, Svelte 5 (`apps/web`).

**Spec:** `docs/superpowers/specs/2026-12-04-full-gym-recipes-design.md`

## Global Constraints

- **Region statuses:**
  - Expanded flags 0x900–0x18FF at 0x0203B174 (byte `(n − 0x900) >> 3`, bit `n & 7`): **verified**.
  - Expanded vars 0x5000–0x51FF at 0x0203B374 (u16 LE, `(v − 0x5000) × 2`): **verified**.
  - Vanilla flags (< 0x900, via `gSaveBlock1`): verified.
  - Vanilla vars 0x4000–0x40FF: **candidate**. Anything else: `RangeError`.
- **What recipes leave out:**
  - no `settrainerflag`, no item;
  - gym 8's `clearflag 0x1` is skipped (`FLAG_TEMP_1`).
- **Order and status:**
  - Ops run in order: leader flag, the story writes in script order, then the badge last. The badge is the marker.
  - Every gym recipe stays `status: 'candidate'`.
- **Ready values:**
  - gym 1 needs 0x5011 ≥ 20; gym 2 ≥ 31; gym 3 ≥ 40;
  - gyms 4–8 are `'not-located'` and never apply, DEV included.
- **Player-facing text:**
  - Waiting: `"<label>: recorded when you reach it in the story."`.
  - Labels: `Gym ${n}`.
- **Checks before the PR:** `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`.

## Ruling made while planning

- **The spec says gyms 4–8 wait with reason `'story'`. This plan blocks them instead, with reason `'no-ready-check'`.** The panel then shows the existing "waiting for an app update" text. "Recorded when you reach it in the story" would be false, because no game state can release them. Task 4 corrects the spec line.

## Review Focus

1. **Partner already beat the gym themselves (badge set), gyms 4–8 included:** the event counts as applied and is acked after a save. It isn't blocked or waiting. Task 3 test `an event whose badge is already set applies even with no ready check`.
2. **DEV `allowCandidates`:** must not bypass the story wait or the `'not-located'` block. Task 3 tests.
3. **Region boundaries:**
   - flags 0x8FF/0x900 and 0x18FF/0x1900;
   - vars 0x40FF/0x4100, 0x4FFF/0x5000 and 0x51FF/0x5200.
   - Task 1 test.
4. **A partner whose var is already past the gym value but has no badge** (e.g. an old state loaded): `raiseVar` leaves the var as is. Task 2 test.
5. **The waiting message:** clears once the recipe applies, and a waiting recipe holds later events. Task 3 test.

---

### Task 1: Expanded flag and var regions in `flags.ts`

**Files:**

- Modify: `apps/web/src/lib/game/flags.ts`. Update the header comment to name both regions and their evidence (`address-verification.md`, "Expanded flags and vars").
- Test: `apps/web/src/lib/game/flags.spec.ts`

**Interfaces:**

- Produces (all exported from `flags.ts`):
  - `EXPANDED_FLAGS = 0x0203b174`, `EXPANDED_VARS = 0x0203b374`;
  - `flagStatus(flag: number): LayoutStatus`;
  - `varStatus(id: number): LayoutStatus`. Both throw `RangeError` out of range.
  - `clearFlag(read: Read, write: Write, flag: number, opts?: WriteOptions): void`;
  - existing `readFlag`/`writeFlag`/`readVar`/`writeVar`, now covering both regions.
  - `FLAGS_STATUS`/`VARS_STATUS` remain as the vanilla regions' statuses.

- [ ] **Step 1: Write the failing tests** (in `flags.spec.ts`; replace `rejects flags outside the 288-byte array`)

```ts
describe("expanded flags and vars (CFRU SAVE_BLOCK_EXPANSION)", () => {
  it("finds flag 0x16CD at 0x0203B174 + 0x1B9, bit 5, without gSaveBlock1", () => {
    const { read, write } = bus();
    writeFlag(read, write, 0x16cd); // verified: no override
    expect(read(0x0203b174 + 0x1b9, 1)[0]).toBe(1 << 5);
    expect(readFlag(read, 0x16cd)).toBe(true);
  });

  it("clears one bit and leaves its neighbours alone", () => {
    const { read, write, mem } = bus();
    write(0x0203b174 + 0x14, Uint8Array.of(0xff)); // flags 0x9A0–0x9A7
    clearFlag(read, write, 0x9a6);
    expect(mem.get(0x0203b174 + 0x14)).toBe(0b1011_1111);
  });

  it("reads and writes var 0x5011 at 0x0203B374 + 0x22 without an override", () => {
    const { read, write } = bus();
    writeVar(read, write, 0x5011, 21);
    expect([...read(0x0203b374 + 0x22, 2)]).toEqual([21, 0]);
    expect(readVar(read, 0x5011)).toBe(21);
  });

  it("picks the region from the id, and rejects the gaps and ends", () => {
    expect(flagStatus(0x8ff)).toBe("verified");
    expect(flagStatus(0x900)).toBe("verified");
    expect(flagStatus(0x18ff)).toBe("verified");
    expect(() => flagStatus(0x1900)).toThrow(RangeError);
    expect(() => flagStatus(-1)).toThrow(RangeError);
    expect(varStatus(0x40ff)).toBe("candidate");
    expect(() => varStatus(0x4100)).toThrow(RangeError);
    expect(() => varStatus(0x4fff)).toThrow(RangeError);
    expect(varStatus(0x5000)).toBe("verified");
    expect(varStatus(0x51ff)).toBe("verified");
    expect(() => varStatus(0x5200)).toThrow(RangeError);
  });
});
```

- [ ] **Step 2: Run them, and check that they fail**

Run: `pnpm --filter web exec vitest run src/lib/game/flags.spec.ts`
Expected: FAIL. `clearFlag`/`flagStatus`/`varStatus` are not exported, and flag 0x16CD throws `RangeError`.

- [ ] **Step 3: Implement the region dispatch in `flags.ts`**
  - **`flagByte`:** below 0x900, the existing `gSaveBlock1` path; 0x900–0x18FF, `EXPANDED_FLAGS + ((flag − 0x900) >> 3)` (no pointer read).
  - **`varAddress`:** likewise for 0x5000–0x51FF.
  - **Writes:** `writeFlag`, `clearFlag` and `writeVar` call `assertWritable` with `flagStatus`/`varStatus` of that id.

- [ ] **Step 4: Run the file, and check that every test passes**, the existing vanilla ones included

Run: `pnpm --filter web exec vitest run src/lib/game/flags.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/game/flags.ts apps/web/src/lib/game/flags.spec.ts
git commit -m "feat: reach Unbound's expanded flags and vars"
```

### Task 2: Ops, ready condition and full gym recipes in `recipes.ts`

**Files:**

- Modify: `apps/web/src/lib/campaign/recipes.ts`. Update its header comment: recipes are now full and wait on the story.
- Test: `apps/web/src/lib/campaign/recipes.spec.ts`

**Interfaces:**

- Consumes from Task 1: `flagStatus`, `varStatus`, `writeFlag`, `clearFlag`, `readVar`, `writeVar`, `LayoutStatus`, `WriteOptions`.
- Produces:
  - `type Op = | { op: 'setFlag'; flag: number } | { op: 'clearFlag'; flag: number } | { op: 'setVar'; id: number; value: number } | { op: 'raiseVar'; id: number; value: number }`
  - `interface StoryRequirement { var: number; atLeast: number; evidence: string }`
  - On `Recipe`: `requires?: StoryRequirement | 'not-located'`. Absent means always ready.
  - `opStatus(op: Op): LayoutStatus`
  - `applyOp(read: Read, write: Write, op: Op, opts?: WriteOptions): void`. `raiseVar` writes only when `value > readVar(...)`.

- [ ] **Step 1: Write the failing tests** (replace the label and marker-in-ops tests; keep `stays candidate`)

```ts
const gym = (n: number) => GYM_RECIPES.get(`gym-${n}`)!;

it("labels each gym and marks it by its badge, written last", () => {
  GYM_RECIPES.forEach((r, id) => {
    const n = Number(id.slice(4));
    expect(r.label).toBe(`Gym ${n}`);
    expect(r.marker).toBe(FLAG_BADGE(n));
    expect(r.ops.at(-1)).toEqual({ op: "setFlag", flag: r.marker });
    expect(r.ops[0]).toEqual({ op: "setFlag", flag: 0x16cc + n }); // leader flag first
  });
});

it("writes each gym script story writes, in order, between leader flag and badge", () => {
  expect(gym(1).ops.slice(1, -1)).toEqual([
    { op: "setFlag", flag: 0x18d8 },
    { op: "clearFlag", flag: 0x9a6 },
    { op: "raiseVar", id: 0x5011, value: 21 },
  ]);
  expect(gym(2).ops.slice(1, -1)).toEqual([
    { op: "raiseVar", id: 0x5011, value: 32 },
  ]);
  expect(gym(3).ops.slice(1, -1)).toEqual([
    { op: "raiseVar", id: 0x5011, value: 41 },
  ]);
  expect(gym(4).ops.slice(1, -1)).toEqual([{ op: "clearFlag", flag: 0x93d }]);
  [5, 6, 7].forEach((n) => expect(gym(n).ops).toHaveLength(2));
  expect(gym(8).ops.slice(1, -1)).toEqual([
    { op: "clearFlag", flag: 0x1605 },
    { op: "setFlag", flag: 0x16dd },
    { op: "clearFlag", flag: 0x161a },
  ]);
});

it("never writes trainer flags, items or temp flags, and says why", () => {
  GYM_RECIPES.forEach((r) => {
    expect(r.skipped.join("\n")).toMatch(/settrainerflag/);
    expect(r.skipped.join("\n")).toMatch(/item/);
  });
  expect(gym(8).skipped.join("\n")).toMatch(/clearflag 0x1 .*FLAG_TEMP_1/);
});

it("waits for the step before each gym, and has no ready check yet for gyms 4–8", () => {
  expect([1, 2, 3].map((n) => gym(n).requires)).toMatchObject([
    { var: 0x5011, atLeast: 20 },
    { var: 0x5011, atLeast: 31 },
    { var: 0x5011, atLeast: 40 },
  ]);
  [4, 5, 6, 7, 8].forEach((n) => expect(gym(n).requires).toBe("not-located"));
});

it("touches only verified regions", () => {
  GYM_RECIPES.forEach((r) =>
    r.ops.forEach((op) => expect(opStatus(op)).toBe("verified")),
  );
});

describe("applyOp", () => {
  // fake bus as in flags.spec.ts (gSaveBlock1 → 0x202552c)
  it("raiseVar moves a var up and never down", () => {
    const { read, write } = bus();
    applyOp(read, write, { op: "raiseVar", id: 0x5011, value: 21 });
    expect(readVar(read, 0x5011)).toBe(21);
    writeVar(read, write, 0x5011, 25);
    applyOp(read, write, { op: "raiseVar", id: 0x5011, value: 21 });
    expect(readVar(read, 0x5011)).toBe(25);
  });

  it("refuses a candidate region without the override", () => {
    const { read, write } = bus();
    expect(() =>
      applyOp(read, write, { op: "setVar", id: 0x4001, value: 1 }),
    ).toThrow(/not verified/);
  });
});
```

- [ ] **Step 2: Run them, and check that they fail**

Run: `pnpm --filter web exec vitest run src/lib/campaign/recipes.spec.ts`
Expected: FAIL. `opStatus`/`applyOp` are missing, and the ops are badge-only.

- [ ] **Step 3: Implement in `recipes.ts`**
  - **`GYMS`:** turn each `extra: string[]` into `story: Op[]` and `requires`.
  - **Evidence:** gyms 1–3 get the `requires` evidence strings from the spec's table, e.g. `"setvar 0x5011 20 at 0x09e86eae, compare 20 at 0x08ba69dc (static)"`.
  - **Gym 8:** drops `clearflag 0x1` into `skipped`, with the reason `"clearflag 0x1 (FLAG_TEMP_1, cleared on map load)"`.
  - **`skipped` keeps:**
    - `settrainerflag … (owner: gym trainers stay unbeaten)`;
    - `post-battle item gift (backlog: both players' bags)`.

- [ ] **Step 4: Run the file, and check that it passes**

Run: `pnpm --filter web exec vitest run src/lib/campaign/recipes.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/lib/campaign/recipes.ts apps/web/src/lib/campaign/recipes.spec.ts
git commit -m "feat: full gym recipes with a story ready check"
```

### Task 3: The applier waits on the story

**Files:**

- Modify: `apps/web/src/lib/campaign/applier.ts`, `apps/web/src/lib/ui/CampaignPanel.svelte`
- Test: `apps/web/src/lib/campaign/applier.spec.ts`

**Interfaces:**

- Consumes from Task 2: `applyOp`, `opStatus`, `Recipe.requires`. From Task 1: `readVar`.
- Produces:
  - `ApplierState.blocked.reason: 'unknown-recipe' | 'unverified' | 'no-ready-check'`;
  - new `ApplierState.waiting: { version: number; label: string } | null`.

- [ ] **Step 1: Write the failing tests.**
  - Add to `RECIPES` in `applier.spec.ts`:
    - `story`: verified; `requires { var: 0x5011, atLeast: 20, evidence: 'test' }`; ops `[{ op: 'raiseVar', id: 0x5011, value: 21 }, { op: 'setFlag', flag: 0x824 }]`; marker 0x824.
    - `nocheck`: verified; `requires: 'not-located'`; ops `[{ op: 'setFlag', flag: 0x825 }]`; marker 0x825.
  - Helper: `const story = (g, v) => g.write(0x0203b374 + 0x22, Uint8Array.of(v, 0))`.

```ts
it("waits without writing until the partner reaches the gym in their story, then applies", async () => {
  const { g, applier } = game();
  story(g, 12);
  applier.receive(ev(1, "story"));
  applier.receive(ev(2, "a"));
  expect(await applier.tick()).toBe("waiting");
  expect(await applier.tick()).toBe("waiting"); // later events wait behind it
  expect(applier.state.waiting).toEqual({ version: 1, label: "Recipe story" });
  expect(g.backups).toBe(0);
  expect(readFlag(g.read, 0x820)).toBe(false);
  story(g, 20);
  expect(await applier.tick()).toBe("applied");
  expect(applier.state.waiting).toBeNull();
  expect(readVar(g.read, 0x5011)).toBe(21);
  expect(await applier.tick()).toBe("applied"); // then 'a'
});

it("DEV candidates do not skip the story wait", async () => {
  const { g, applier } = game({ allowCandidates: true });
  story(g, 0);
  applier.receive(ev(1, "story"));
  expect(await applier.tick()).toBe("waiting");
});

it("blocks a recipe with no ready check, DEV included", async () => {
  const { g, applier } = game({ allowCandidates: true });
  applier.receive(ev(1, "nocheck"));
  expect(await applier.tick()).toBe("blocked");
  expect(applier.state.blocked).toEqual({
    version: 1,
    label: "Recipe nocheck",
    reason: "no-ready-check",
  });
  expect(g.writes).toEqual([]);
});

it("an event whose badge is already set applies even with no ready check", async () => {
  const { g, applier } = game();
  writeFlag(g.read, g.write, 0x825);
  applier.receive(ev(1, "nocheck"));
  expect(await applier.tick()).toBe("applied");
  applier.saveWritten();
  expect(g.acks).toEqual([1]);
});
```

- [ ] **Step 2: Run them, and check that they fail**

Run: `pnpm --filter web exec vitest run src/lib/campaign/applier.spec.ts`
Expected: FAIL. The ready check is missing, there is no `waiting` state, and `raiseVar` is unhandled.

- [ ] **Step 3: Implement in `applier.ts`**
  - **Order in `tick()`:**
    1. unknown recipe → block;
    2. not writable → block `'unverified'`;
    3. not safe → `'waiting'`;
    4. marker set → `'applied'`;
    5. `requires === 'not-located'` → block `'no-ready-check'`;
    6. `readVar(requires.var) < requires.atLeast` → set `waiting`, return `'waiting'`;
    7. clear `waiting`, back up, then run `applyOp` for each op.
  - **`#writable`:** uses `recipe.ops.every((op) => opStatus(op) === 'verified')` in place of the `VARS_STATUS` check.
  - **Stale state:** clear `waiting` wherever `blocked` is set, and on apply.

- [ ] **Step 4: Show the wait in `CampaignPanel.svelte`**

In the panel's `{#if}` chain, after `state.blocked` and before the save hint, add:
`{:else if state.waiting}<p class="muted">{state.waiting.label}: recorded when you reach it in the story.</p>`

- [ ] **Step 5: Run the file, then the whole web suite, and check that both pass**

Run: `pnpm --filter web exec vitest run src/lib/campaign/applier.spec.ts && pnpm test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/lib/campaign/applier.ts apps/web/src/lib/campaign/applier.spec.ts apps/web/src/lib/ui/CampaignPanel.svelte
git commit -m "feat: shared gyms wait until the partner reaches them in the story"
```

### Task 4: Docs, checks and PR

**Files:**

- Modify: `docs/research/gym-recipes.md`, `docs/backlog.md`, `docs/superpowers/specs/2026-12-04-full-gym-recipes-design.md`

- [ ] **Step 1: Update `gym-recipes.md`.**
  - Rewrite "What a recipe can write today":
    - verified regions: badge, leader and story flags, story var 0x5011;
    - what's skipped and why: trainers per the owner, item to the backlog, `FLAG_TEMP_1`.
  - Add a "When a recipe applies" section with the ready-value table and its evidence, copied from the spec.
  - In "Why every recipe stays `candidate`":
    - replace the badge-only argument with what's still missing: gym before/after fixtures, and the ready check for gyms 4–8;
    - say a fixture should also show the partner at the gym with 0x5011 at the ready value.
- [ ] **Step 2: Update `backlog.md`.** Add: "**Story progress for gyms 4–8.** 0x5011 stops at 42 (gym 3); find the var later gyms use (lead: gym 5's script sets 0x500C to 45), so gyms 4–8 get a ready check."
- [ ] **Step 3: Correct the spec.** In the gyms 4–8 bullet, change "(`'waiting'`, reason `'story'`)" to "(blocked, reason `'no-ready-check'`: the panel says it needs an app update)".
- [ ] **Step 4: Format and run every check**

Run: `npx --prefix apps/web prettier --write docs && pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`
Expected: all pass.

- [ ] **Step 5: Commit, push and open the PR**

```bash
git add docs && git commit -m "docs: full gym recipes and when they apply"
git push -u origin feat/full-gym-recipes
gh pr create --base main --title "Full gym recipes that wait for the partner's story" --body "<summary, test plan, still candidate until gym fixtures>"
```
