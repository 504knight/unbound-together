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

## From Plan B (2026-12-04)

- [ ] **Lint drift from earlier phases.** `prettier --check` fails on 26 older files, and `eslint .` reports 23 errors in 8 files that predate Phase 3 (`mgba.ts`, `+page.svelte` `svelte:window` handlers, `session.spec.ts`, `intake.spec.ts`, `saves/store.ts`, `service-worker.ts`, the dev pages). Run `prettier --write` in a commit of its own, and fix the errors.
- [ ] **Invite codes use `byte % 31`**, a slight bias over 31⁶ codes. Use rejection sampling if codes ever need to be unguessable.
- [ ] **Overlay smoothness is checked by unit tests only.** The desktop check used still screenshots. Check by eye on the phones that the marker moves smoothly while walking and running.
- [ ] **Native partner sprite** (ADR 0002): needs a collision-free object and a save-safe path. Revisit after Phase 4 if wanted.
- [ ] **`gSpriteCoordOffsetX/Y` are unverified** (static references only). They are not used yet.

## From Phase 3 (2026-12-04)

- [ ] **Find Unbound's expanded flag/var storage.** Every gym script also sets flags (leader 0x16CD+, story) and vars (0x5011) that live outside vanilla `SaveBlock1`. Until they are located and verified, all 8 gym recipes stay `candidate` and no gym is shared in production. See `docs/research/gym-recipes.md`.
- [ ] **Gym trainer flags.** The scripts set "beaten" flags for each gym's trainers; find their base and decide whether recipes should set them.
- [ ] **Verify vars in the game.** `VARS_STATUS` is `candidate` (`apps/web/src/lib/game/flags.ts`); the applier refuses var writes outside dev until this is verified like the flags were.
- [ ] **Invite codes never expire.** Rooms live in Postgres and `Sweep` only evicts memory, so an empty room's code keeps working. Decide on an expiry (e.g. 30 days without a member online) and a cleanup job.
- [ ] **The takeover message is wrong.** The tab that lost its session to another tab or device says "Room closed. You can keep playing on your own." It should say the game was opened elsewhere.
- [ ] **Applier progress lives only in memory.** After a reload the applier re-applies everything past the last ack (correct, since unsaved writes are gone), but it re-shows the toast and takes another backup each time.

## Open questions

- [ ] **`gBattleOutcome` is unverified.** It needs a runtime check on a fixture taken just after a battle ends. Plan C will need it to extract battle results.
