# Backlog

Known small issues that were deliberately deferred. Each line says where the issue is and why it matters. Delete a line when its fix merges.

## From the Phase 2A final review (2026-12-04)

- [ ] **Save-block pointers are only range-checked.** `gSaveBlock1`/`gSaveBlock2` are marked verified in `docs/research/address-verification.md` and the roadmap, but the check only confirms that each pointer lands in EWRAM. Either check the target contents or relabel them "partially verified". Do this before Phase 3 reads saves through them. When code starts reading through them, follow the pointer on every read and never cache it.
- [ ] **The production build ships a stub `/dev/probe` page.** `apps/web/src/routes/dev/probe/+page.svelte` runs no probe code outside `vite dev`, but the route still exists. Add a `+page.ts` that throws `error(404)` when not in dev, and check that the built chunk contains no probe logic.
- [ ] **The probe's keyboard stays live while stepped.** A key press during *Run checks* or *Run replay* reaches the game and can break determinism. Ignore input while stepped mode is on.
- [ ] **`readBytes(addr, 0)` with no game running returns an empty array instead of throwing.** See `apps/web/src/lib/emulator/mgba.ts`.
- [ ] **Duplicate doc comment on `setRtcFakeEpoch`** in `apps/web/src/lib/emulator/types.ts`. The first one is stale.
- [ ] **The `pre.js` bindings call `cwrap` on every call** (patches 0001–0004). Cache the wrapper the way upstream's `saveStateSlot` does. This matters once lockstep calls them every frame.
- [ ] **The fixture route returns a 500 for a directory named like a fixture** (for example `x.state/`) in `apps/web/vite.config.ts`. Check that it is a file before reading it. Dev only.

## Open questions

- [ ] **`gBattleOutcome` is unverified.** It needs a runtime check on a fixture taken just after a battle ends. Plan C will need it to extract battle results.
