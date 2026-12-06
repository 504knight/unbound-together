# Backlog

Known small issues that were deliberately deferred. Each line says where the issue is and why it matters. Delete a line when its fix merges.

## From the Phase 2A final review (2026-12-04)

- [ ] **Save-block pointers are only range-checked.** `gSaveBlock1`/`gSaveBlock2` are marked verified in `docs/research/address-verification.md` and the roadmap, but the check only confirms that each pointer lands in EWRAM. Either check the target contents or relabel them "partially verified". Do this before Phase 3 reads saves through them. When code starts reading through them, follow the pointer on every read and never cache it.
- [ ] **The production build ships a stub `/dev/probe` page.** `apps/web/src/routes/dev/probe/+page.svelte` runs no probe code outside `vite dev`, but the route still exists. Add a `+page.ts` that throws `error(404)` when not in dev, and check that the built chunk contains no probe logic.
- [ ] **The probe's keyboard stays live while stepped.** A key press during _Run checks_ or _Run replay_ reaches the game and can break determinism. Ignore input while stepped mode is on.
- [ ] **`readBytes(addr, 0)` with no game running returns an empty array instead of throwing.** See `apps/web/src/lib/emulator/mgba.ts`.
- [ ] **Duplicate doc comment on `setRtcFakeEpoch`** in `apps/web/src/lib/emulator/types.ts`. The first one is stale.
- [ ] **The `pre.js` bindings call `cwrap` on every call** (patches 0001–0004). Cache the wrapper the way upstream's `saveStateSlot` does. This matters once lockstep calls them every frame.
- [ ] **The fixture route returns a 500 for a directory named like a fixture** (for example `x.state/`) in `apps/web/vite.config.ts`. Check that it is a file before reading it. Dev only.

## From Plan B (2026-12-04)

- [ ] **Invite codes use `byte % 31`**, a slight bias over 31⁶ codes. Use rejection sampling if codes ever need to be unguessable.
- [ ] **Overlay smoothness is checked by unit tests only.** The desktop check used still screenshots. Check by eye on the phones that the partner moves smoothly while walking and running.
- [x] **Partner sprite:** done as an overlay sprite decoded from the local ROM (ADR 0003).
- [ ] **Native in-game partner** (ADR 0002): it needs a collision-free object and a save-safe path. Revisit after Phase 4 if wanted.
- [ ] **`gSpriteCoordOffsetX/Y` are unverified** (static references only). They are not used yet.

## From Phase 3 (2026-12-04)

- [ ] **Find Unbound's expanded flag/var storage.** Every gym script also sets flags (leader 0x16CD+, story) and vars (0x5011) that live outside vanilla `SaveBlock1`. Until they are located and verified, all 8 gym recipes stay `candidate` and no gym is shared in production. See `docs/research/gym-recipes.md`.
- [x] **Gym trainer flags (decided 2026-12-04).** Shared gyms leave the gym's trainers unbeaten, so the partner can still battle them for experience.
- [ ] **Gym gift item (TM) in both players' bags.** The leader gives an item after the badge (Unbound's `C1` command). When a gym is shared, the partner should get it too, so each player can teach the TM to their own Pokémon. Needs the bag layout located and verified, and the item each gym gives decoded from `C1`.
- [ ] **Story progress for gyms 4–8.** Story var 0x5011 stops at 42 (gym 3). Find the var later gyms use (lead: gym 5's script sets 0x500C to 45), so gyms 4–8 get a ready check and can be shared.
- [ ] **Verify vars in the game.** `VARS_STATUS` is `candidate` (`apps/web/src/lib/game/flags.ts`); the applier refuses var writes outside dev until this is verified like the flags were.
- [ ] **Invite codes never expire.** Rooms live in Postgres and `Sweep` only evicts memory, so an empty room's code keeps working. Decide on an expiry (e.g. 30 days without a member online) and a cleanup job.
- [ ] **The takeover message is wrong.** The tab that lost its session to another tab or device says "Room closed. You can keep playing on your own." It should say the game was opened elsewhere.
- [ ] **Applier progress lives only in memory.** After a reload the applier re-applies everything past the last ack (correct, since unsaved writes are gone), but it re-shows the toast and takes another backup each time.
- [ ] **A rejected Hello retries forever.** For a player with `ut-user`, `BAD_VERSION` or `BAD_MESSAGE` before going online (e.g. after a protocol bump) shows "Reconnecting…" and retries every 8 s. Stop and say the app needs updating (`apps/web/src/lib/net/client.ts`).
- [ ] **`CampaignAck` names no campaign.** An ack still in flight when the player switches rooms would land on the new room's campaign and skip its early events. Add the invite code or campaign id and check it (`campaign.proto`, `gateway.go`).
- [ ] **`Emit` reads the members before appending.** A join that commits in between misses the event until its next Hello. Append first, then read the members (`gateway.go`).
- [ ] **The recipe write is not atomic.** `isSafe`, the marker read and the flag byte's read-modify-write are separate core interrupts, and the 8 badge flags share one byte. Pause the core around them or add an OR-mask write (`applier.ts`, `flags.ts`).
- [ ] **`tick()` errors are unhandled** in `+page.svelte`. Catch them and show them as a block.
- [ ] **The "waiting for an app update" message is only in the menu.** Toast once when a block starts.
- [ ] **A player whose partner abandons the room stays in it** (`UNIQUE(user_id)`) until they leave. Consider offering to leave when the partner has been gone for long.
- [ ] **The ack is decided at the save flush, not from the save file.** Safe in practice (the game saves from its menu), but parsing the flag from the exported `.sav` would make it exact. Do it before verifying the first recipe on iOS, where the timing is slower.

## From the partner sprite (2026-12-04)

- [x] **Tint the partner at night.** The partner now takes the scene's tint (ADR 0003). Screen fades combined with the night tint, and weather, are unit-tested only: check a rainy route at night when a fixture exists.
- [ ] **Pixel layering (lower priority).** The partner is now hidden during conversations, menus, scenes and battles (`isSafePoint`). It still draws above roofs, treetops and tall grass. Drawing it under them would mean copying the console's layer order, using the BG control registers (I/O, not yet in the patch 0006 memory map).
- [ ] **Other hair styles, bikes and surfing are unobserved.** A customised girl and boy passed on the phones (2026-12-04). If a look's frames are built in RAM, the sender falls back to the marker; check a bike and surfing on the phones.
- [x] **Animation is sent at ≤ 10 Hz.** The receiver now plays steps at their real speed and animates walking and running from the ROM (ADR 0004).
- [ ] **Bike and surf animation (waiting for a save on a bike or surfing).** Bikes and surfing glide at a timed speed but show the sender's frames at ≤ 10 Hz: their animation tables aren't observed (ADR 0004). Neither player has a bike or Surf yet (2026-12-04). Faking one would mean writing to memory, so wait for a real save from either player, then save a state on a bike and one surfing. Check first whether the surfed-on Pokémon is a separate sprite: the partner display only draws the player, so a surfing partner may show sitting on bare water.

## From the Phase 4 spikes (2026-12-05)

- [ ] **Fixtures the spikes still need:** `gym1-before.state` (gym 1 runtime check), `host-six-trainer.state`, `guest-three`, `guest-levelup.state` and `loss-trainer.state`. Rerun E9 and the E7 move-learn check on real parties when they exist (`docs/testing/fixtures.md`).
- [ ] **Guest move-learn prompt.** A guest Pokémon learning a move on level-up wasn't seen (E7). Check which bank's controller asks.
- [ ] **Evolution reader.** Port `GetEvolutionTargetSpecies` for methods other than level (friendship, items, time, moves, maps). It feeds both E8's target and E7's "could have evolved" bonus. The table is at ROM 0x099F3A7A.
- [ ] **Lucky Egg item ID** (0xC5 from CFRU) is unverified for Unbound.
- [ ] **Find Unbound's partner source.** CFRU's `VAR_PARTNER` (0x5011) is Unbound's story var, so where Unbound keeps the partner's trainer and back sprite is unknown. Read the ROM's versions of `B_TXT_PARTNER_NAME` handling and `LoadPartnerBackspriteIndex`, then recheck E10's name source.
- [ ] **Partner back sprite.** No RAM-only way yet (E10). Candidates: whatever the partner source turns out to be, if it isn't saved; or writing another back pic's tiles and palette into the partner sprite's VRAM after it loads.
- [ ] **E7 with a real guest.** Rerun with a guest whose cap and game-clear flag differ from the host's, and with 3 guest Pokémon (`guestN=3`), logging any award that ends with the getter at slot 3 (a missed continue). Key the amount replacement on the award changing (pass, getter, fainted enemy), not on `prevTracker`. **Seen on the shipped code (Task 9):** on the Exp. Share pass the loop continued into slot 3, but the guest's benched slots 4–5 gained nothing, while the host's benched slot 1 gained 41.
- [x] **Exp. Share pass for the guest.** Owner (2026-12-05): the guest's Pokémon follow the host's setting. `guestExpGain` no longer takes the guest's flag.
- [x] **Spike: the guest picks its replacement** (E9b, 2026-12-05): partner controller plus `switchoutIndex[0]`. Works after a faint, in solo and two-window runs.
- [x] **Mid-turn replacement requests for bank 2** (E9c, 2026-12-05). Bank 2 is parked between commands and each command is routed: forced replacements go to the partner controller with the guest's pick. Faint, U-turn and Baton Pass work in the lab, solo and in two windows. ADR 0006 amendment 1 accepted by the owner (2026-12-05).
- [ ] **E9c requests not run:** Volt Switch, Flip Turn, Parting Shot, Eject Button, Emergency Exit and Wimp Out (same command as U-turn in CFRU's source), and Red Card / Roar / Dragon Tail (which ask no controller). Run one of each with `?move1=` or a held item when convenient.
- [ ] **Measure the batched battle read in the bench.** Slice 1 reads one EWRAM block plus the controller table per frame (`battle-frame.ts`); its cost on the phones isn't measured (ADR 0005).
- [ ] **The guest-gone fallback for a forced replacement** (`switchoutIndex[0]` left at 6, so the partner AI picks) is untested.
- [ ] **Lab windows stall when hidden.** A hidden tab or an occluded popup gets no `requestAnimationFrame`, which explains E9c's popup stalls. The lab now falls back to a MessageChannel tick while hidden. Under browser automation, two-tab runs still pause while one tab is in the background and resume when it is touched; one run in Task 9 stalled for good and was abandoned. The app runs one window per phone, so this is the lab only.
- [ ] **Host EXP with and without E7.** From `host-trainer.state`, compare the ordered EXP changes of slots 0–2 between a run with E7 and one without.
- [ ] **Bank 2's voluntary switch.** It swapped 3 → 4, but the party-menu screens weren't captured (E9). Recheck with a real guest.
- [ ] **Bench on desktop Safari and both iPhones** (E11, `iphone.md`).
- [ ] **The lab's in-game save test** stored a battery save in this browser's storage for `localhost:5173` under the app's ROM name (E8). Check the app's backups on that origin, and clear the save if the app should start fresh. The co-op lab and the bench now use their own ROM name (`lab.gba`), so this can't happen again.

## From the slice 1 desktop run (2026-12-05)

- [ ] **Resume a battle after a short drop.** A player who reconnects within the 25 s grace should resume from its last frame; today the battle usually ends instead (both games go back to before it). Three causes, from the slice 1 final review:
  - the partner's live inputs reach the reconnected client before the replay it asked for, so the replay "goes backwards" or leaves a gap;
  - a phone's own words lost on a half-open socket are never resent (BattleResume only asks for the partner's);
  - words queued while offline go out in one burst past the server's 240-message limit.

  Fix: keep played words; answer BattleResume with the sender's own last frame so it resends from there; let lockstep fill gaps and accept matching overlaps; merge queued batches.

- [ ] **Give the host its real clock back after a co-op battle.** After the battle the host keeps the battle's fake-epoch clock until the page reloads. It reads the right time at the start, but stops while the game is paused or in the background. Needs a core patch that returns the RTC to its normal source.
- [ ] **Slice 1 review minors** (2026-12-05), each small:
  - the guest's name for its trainer card comes from the room on the host and may come from local storage on the guest (a mismatch would desync); send the name bytes with the start, and treat an empty name as none;
  - a refused BattleRequest shows nothing, so the host waits until "Fight alone"; two players talking to leaders at once can cancel the first battle as "reloaded";
  - "Pause game", "Import save" and "Restore" aren't disabled during a battle;
  - a draw or a forfeit writes the guest's Pokémon back but says "back to just before";
  - the host's check of the guest's Pokémon doesn't refuse eggs (the picker does);
  - the host waits frozen on the outcome frame for up to 30 s for the result;
  - pending guest evolutions block the host's detection until a safe point;
  - the server saves battle rows and campaign events while holding the battle lock.
- [ ] **Name the opponent in the prompt.** The host and guest prompts say "the gym leader"; once gym leaders are verified, name them (Mirskle for gym 1).

## Waiting on the owner: test later (2026-12-05)

Things only the owner can do. Each points to where its steps are.

- [ ] **Make the spike fixtures** (`docs/testing/fixtures.md`): `gym1-before.state`, `host-six-trainer.state`, a `guest-three` party, `guest-levelup.state`, `loss-trainer.state`. They unblock the E7, E8 and E9 reruns above.
- [ ] **Run `/dev/bench` on both iPhones** (`docs/testing/iphone.md`, "Stepped-mode bench"). If either p95 per step is over 16.7 ms, choose between a slower battle and a core patch.
- [ ] **Check the app's save on `localhost:5173`** (the lab's save test, above).
- [ ] **Phone checks still pending in `iphone.md`:** the Phase 3 two-device check, and the smooth-movement check (including sound).
- [ ] **Cloudflare Access check** (`remote-play.md`): an approved email gets in, an unlisted one is refused, and `/ws` stays connected through Access on both phones.
- [ ] **Bind the server to loopback:** an option (e.g. `HOST=127.0.0.1`) so port 8080 isn't open on the local network while the tunnel serves the game (`remote-play.md`, Notes).
- [x] **Agree [ADR 0006](adr/0006-coop-battle-memory-writes.md)**, the Phase 4 memory writes: accepted by the owner, 2026-12-05.
- [x] **Agree ADR 0006 amendment 1:** accepted by the owner, 2026-12-05, with the guest picking mid-turn replacements too.

## Open questions

- [x] **`gBattleOutcome` is unverified.** Verified in E9: 1 for a win, 2 for a loss. It needs a runtime check on a fixture taken just after a battle ends. Plan C will need it to extract battle results.
