# Implementation Roadmap

Principle: retire the biggest risk earliest. The original plan put co-op battles last (Phase 4). This roadmap keeps the phase order but **adds a battle feasibility spike in Phase 2**, so we learn whether the core promise works before building the campaign layer on top of it.

## Phase 1: Browser emulator on real iPhones (≈1–2 weeks)

Goal: Unbound 2.1.1.1 runs from a user-supplied ROM in Safari and as a Home Screen PWA.

1. SvelteKit SPA (adapter-static, TS strict) + PWA manifest + service worker; Go static server with COOP/COEP.
2. `EmulatorCore` interface + adapter over `@thenick775/mgba-wasm` (npm package first; no fork yet).
3. ROM intake: base ROM + UPS, *or* patched ROM → local SHA-1 → profile match → IndexedDB.
4. Touch controls (d-pad, A/B, L/R, Start/Select), keyboard on desktop.
5. Save import/export, auto-backup ring, `navigator.storage.persist()`.
6. Device test matrix: desktop Chrome, desktop Safari, iPhone Safari, iPhone PWA. Record fps, memory, `crossOriginIsolated`, audio, and storage across a 30-minute session.
7. Tests: ROM hash/profile logic, UPS applier, save ring (Vitest).

**Exit:** a 30-minute play session on a real iPhone PWA at a steady 60 fps, with save export/import round-trip verified.

## Phase 2: Memory probe + multiplayer overworld + battle spike (≈3–4 weeks)

1. Build the WASM fork with our patch set (`read/write/stepFrame/saveState/setRtc`).
2. `/dev/probe` page: loads ROM + fixture save state and verifies profile symbols. Candidates → `verified` with evidence.
3. Go service: hello/auth/resume, rooms (2 players), presence relay, heartbeats, rate limits; protobuf package; Go tests for room membership, resume, rate limits, codec round-trips.
4. Client: presence sync (≤10 Hz on change) + interpolation; partner rendering spike (object event vs overlay).
5. **Battle go/no-go spike (desktop only):** inject guest mons into a tag battle, guest drives bank 2 in stepped lockstep between two browser tabs, extract results. Produces an ADR: go / ROM-patch fallback / stop.

**Exit:** two phones in one room see each other move, and the battle spike has an ADR decision.

### Plan A outcome (2026-12-04): **Go** for Plan C (battle spike)

Items 1–2 done. Evidence is in [`docs/research/address-verification.md`](../research/address-verification.md).

- **Emulator.** A reproducible WASM build from pinned thenick775/mgba plus patches 0001–0003 adds:
  - memory read and write
  - exact stepped frames
  - an exact key mask
  - a fake-epoch clock
  - save states as in-memory bytes
- **Verified symbols:** `gPlayerPartyCount`, `gPlayerParty`, `gEnemyParty`, `gSaveBlock1`/`gSaveBlock2` (pointer range only), `gMain` (+0x24, +0x28), `gBattleTypeFlags`.
  - Each passed runtime checks on the owner's fixtures and has static ROM references.
- **Unverified:** `gBattleOutcome`. This plan had no runtime check for it.
- **Rejected:** none.
- **Pokémon layout:** unencrypted CFRU `struct Pokemon` (`plain-cfru`).
- **Determinism:** the same state, inputs and clock give the same EWRAM+IWRAM hash in Chrome (4 runs) and Safari after 600 frames of a trainer battle.
- **Carried into Plan C:**
  - Stepped mode costs about 12–16 ms per frame including JS polling, so lockstep pacing must budget for it.
  - Set the clock after loading a state, because states restore their own clock mode.
  - The fork's `timestepSync` catch-up loop is off while stepped. Normal play keeps it.

## Phase 3: Saves + shared campaign (≈2–3 weeks)

Postgres schema, campaign event log, idempotent events, acks, catch-up sync, recipe engine with safe-point application, gym recipes (8 badges) derived and tested from save fixtures. Tests: duplicate events, version ordering, offline catch-up.

## Phase 4: Co-op trainer battles (≈4–6 weeks)

Detailed design doc first (based on the spike ADR). Then: invitations, server state machine, PREPARING (party selection), lockstep driver with adaptive input delay, checksums, dual-report result validation, guest write-back, EXP/evolution handling, bag restriction, disconnect grace + rollback, boss → campaign events. Gyms first, then E4/Champion/rival/admins, then route trainers.

## Phase 5: Polish + private beta

Onboarding (Add to Home Screen guide), in-world "partner up", error UX, save recovery, perf tuning, deployment automation, iPhone regression pass.

---

## First coding milestone (recommended)

**"Unbound boots on my iPhone."** This is Phase 1 steps 1–6, using the published `@thenick775/mgba-wasm` package unmodified. It needs no multiplayer, no server logic beyond static hosting with headers, and no memory addresses. It retires risks #4 and #5 and gives every later phase a working harness.

## Approved direction (2026-12-03)

The owner approved the overall plan above: an emulated real ROM, with co-op battles as a shared-state lockstep tag battle.
A native browser rewrite of Unbound was considered and rejected (recreation of an existing game, scale, legality).

**Battle fallback order** if the Phase 2 spike fails:
1. Client-side ROM-code patch (our own code, applied in-browser to the user's ROM).
2. **Hybrid battle:** keep the emulator for overworld, saves, and story. Run co-op battles in our own browser battle screen on a battle simulator (candidate: Pokémon Showdown sim; check its license first), reading parties and trainer teams from memory and writing results back.
   Trade-offs: not Unbound's battle UI or AI, and Unbound's move/ability changes must be ported or accepted as differences.

## Battle scope decisions (2026-12-04)

Owner decisions:

- **Co-op battles are NPC trainer battles only.** Each one is a 3+3 tag battle: each player brings 3 Pokémon and controls them.
- **Wild encounters are always individual.**
- **No story changes.**
- **Rollout order:** gyms first, then Elite Four, Champion, rival and admins, then route trainers.
- **A trainer with one team fields two Pokémon at a time** against the pair. A second opposing trainer is not added.

Still open:

- **Trainers with only one Pokémon.** The owner's idea is to give them a second one, but that edits the game's trainer data (ROM-change territory, fallback #1). Alternatives, in recommended order:
  1. Test whether the engine allows a double battle against a single Pokémon.
  2. Otherwise these trainers stay single-player.
  3. Edit trainer data only as a last resort.
- **Story battles with an NPC ally** (for example the rival fighting beside you early on). They already occupy the tag-battle partner slot, so a second human cannot join. Recommended default: each player plays them individually on their own save, as written. Alternatives: the co-op partner replaces the NPC, or decide per battle.



The items below remain open; the recommended default applies unless the owner says otherwise.
Only #6, #9, and #12 touch Phase 1.

1. **Co-op battle approach:** shared-state lockstep tag battle (each player brings **3** mons, controls their own side). This is a hard engine constraint: tag battles split the party 3+3. *(Approved as direction; the 3+3 split follows from it.)*
2. **No bag in co-op battles** for v1 (as Link Cable does)?
3. **Boss team difficulty:** host's difficulty decides (Link Cable's rule)?
4. **Shared defeat:** both players white out on loss?
5. **Do not fork or copy AdishAZ** (unlicensed). Reference only. OK?
6. **mGBA WASM source:** thenick775 `feature/wasm` fork + our small published patch set (MPL-2.0)?
7. **Auth for private beta:** display name + server session token + invite links (no passwords or OAuth yet)? Link Cable uses Google sign-in.
8. **Protocol encoding:** protobuf over WebSocket (shared Go/TS codegen) vs JSON?
9. **Repo layout:** start with `apps/web`, `apps/server`, `packages/protocol` only, and extract other packages later?
10. **Phase reorder:** pull the battle feasibility spike into Phase 2?
11. **Possible client-side ROM-code patch** (our own code, applied in-browser to the user's ROM) if memory-only hooks fail. Also: reach out to Skeli first?
12. **Project license** (MPL-2.0 vs MIT + MPL third_party)?
13. **Cloud save backups:** out of scope for v1?
14. **REA:** install the skill + MCP + Ghidra for Phase 2 RE work (touches your global Claude setup)?
