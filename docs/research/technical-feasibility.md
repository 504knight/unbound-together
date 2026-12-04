# Technical Feasibility (Phase 0)

Status: research complete. **Nothing here has been run on an iPhone yet.** Every "feasible" below is a hypothesis
that the Phase 1 spike must confirm. Link prefixes (`A/`, `C/`, `W/`, `M/`) are defined in `repository-audit.md`.

Legend: **Confirmed** = observed or read in source/evidence. **Likely** = strong indirect evidence. **Unknown** = must test.

---

## 1. mGBA in iPhone Safari

### Path options

| Option | Work | Verdict |
|---|---|---|
| A. `@thenick775/mgba-wasm` as-is | ~0 build work | Good enough to start the Phase 1 spike. **Not enough later**: no memory R/W or deterministic stepping |
| B. Build thenick775 `feature/wasm` ourselves with a small patch set | Docker toolchain provided (`W/src/platform/wasm/docker`); we add ~5 exported C functions | **Recommended** for Phase 2+ |
| C. Write our own Emscripten platform on upstream `mCore` | Weeks of audio/video/threading glue | Not worth it unless B stalls |
| D. EmulatorJS / libretro mGBA core | Also WASM; memory access via RetroArch netplay internals is awkward | Fallback only |

### What the WASM build requires (Confirmed from `W/src/platform/wasm/CMakeLists.txt`, README)

- pthreads, so we need **`SharedArrayBuffer`**, so every HTML/JS/WASM response must carry
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
  iOS Safari supports `SharedArrayBuffer` with these headers since **iOS 15.2** ([caniuse](https://caniuse.com/mdn-javascript_builtins_sharedarraybuffer)).
- WebGL2 (iOS 15+). SDL2 audio via WebAudio, which needs a user gesture to start on iOS.
- `INITIAL_MEMORY=256mb`. iOS kills tabs under memory pressure ([WebKit jetsam report](https://lists.webkit.org/pipermail/webkit-unassigned/2023-June/1107281.html)).
  Phase 1 must measure. Lowering initial memory is possible since GBA needs about 32 MiB of ROM plus a few MiB.

### Unknowns the Phase 1 spike must answer on real iPhones

1. Sustained 60 fps for Unbound in Safari *and* in Home Screen (standalone) mode, on the oldest device we care about.
2. COOP/COEP headers honored in standalone PWA mode (WebKit has had bugs here). Fallback if not: a non-threaded build (`-pthread` off). The WebKit bug notes put that at roughly half speed, which a GBA *might* still tolerate.
3. Audio start/resume after backgrounding. Audio context suspension on lock screen.
4. Save persistence: IndexedDB in standalone mode is a **separate storage container** from Safari's. iOS may evict data after about 7 days of non-use unless the app is installed to the Home Screen. We need explicit **Export .sav** and recommend backups.
5. Touch input latency with our own on-screen controls (we drive `buttonPress/Unpress` or our own key mask).
6. Page backgrounding: Safari freezes timers and WebSockets when the app is backgrounded. Reconnect and resume are mandatory, not polish.

**Assessment: Likely feasible.** Evidence: gbajs3 runs this core in modern browsers, and Link Cable ships a browser GBA co-op product with documented iPhone Home Screen support.
**Not confirmed** until we measure on hardware.

---

## 2. ROM compatibility verification (reproducible)

1. User selects base FireRed ROM + Unbound UPS patch, **or** an already-patched Unbound ROM.
2. Client computes SHA-1 locally (WebCrypto `crypto.subtle.digest('SHA-1', …)`). Nothing is uploaded.
3. Accept only exact hashes in a ROM profile:
   - base: `41cb23d8dccc8ebd7c649cd8fbb58eeace6e2fdc` (FireRed USA 1.0, `BPRE`, version 0)
   - target: `b4776b82a4c7915d0fadeaa27e013523f99dfd94` (Unbound 2.1.1.1)
4. If the user gave base + patch: apply the UPS in-browser (`uploadPatch` exists in the WASM build, or a ~100-line UPS applier in TS). Verify the UPS footer CRCs (`src dd88761c`, `dst 4b3d4957`) and the result's SHA-1.
5. Each ROM profile also carries **memory-map verification probes**: assertions run against a known save state or early-game checkpoint (e.g. "`gPlayerPartyCount` ∈ 0..6 and equals the count derived from `gPlayerParty` species ≠ 0"; "player object event slot 0 has active flag and player flag set"). A profile is `verified: true` only after these pass in CI against a fixture save state.
   - Fixture **saves** (not ROMs) can live in a private, git-ignored fixtures directory on developer machines.
   - **CI cannot run the ROM** (we must never store it). So emulator-dependent tests run locally, gated on `UT_ROM_PATH`. Backend tests use synthetic memory snapshots.

---

## 3. Cooperative NPC trainer battles: the core problem

### 3.1 Why "link cable" doesn't solve it

- GBA link battles are **human vs human**. FireRed's link multi battle is 2v2 humans on **four** linked GBAs. There is no vanilla mechanism for two humans vs an NPC trainer.
- mGBA's lockstep SIO (`M/src/gba/sio/lockstep.c`) assumes cores sharing one process clock. Serial transfers happen every few hundred cycles, so relaying them over a 50–150 ms network stalls the game.
- AdishAZ's link-session byte relay was never connected to SIO (`A/cpp/src/gameplay/link_session_manager.cpp#L28`).
- **Conclusion: link cable emulation is the wrong layer.** (Confirmed by analysis; not tested.)

### 3.2 What Unbound already has: tag battles (Confirmed in CFRU source)

CFRU's in-game partner battles already provide a 2-vs-2 battle where:

- slots `gPlayerParty[0..2]` are the player's 3 mons and `gPlayerParty[3..5]` are the partner's 3 mons (`C/src/build_pokemon.c#L343-L395`);
- the rest of the player's party is backed up and restored afterwards (`C/src/end_battle.c#L853`);
- bank 0 = player controller, bank 2 = partner controller (AI when `INGAME_PARTNER`, **player controller otherwise**) (`C/src/multi.c#L622-L649`);
- 1 or 2 opposing trainers (`TWO_OPPONENTS`) are supported.

The shape is exactly our co-op battle: **each human contributes 3 of their own mons and controls them separately.**

### 3.3 Approaches considered

| # | Approach | Pros | Cons | Verdict |
|---|---|---|---|---|
| 1 | Two independent battles, sync outcomes | Simple | Different RNG on each device → different results; not one shared encounter | ✗ Fails "same encounter" requirement |
| 2 | Host-only battle; guest gets a custom HTML battle UI fed by RAM reads | Guest needs no emulator during battle | Re-implementing Unbound's battle UI; second-class guest experience; huge surface | ✗ |
| 3 | Host-only battle, stream host's video to guest | Faithful visuals | Video streaming/WebRTC infra; latency; violates "no streaming" direction | ✗ |
| 4 | Relay link-cable SIO | "Native" | NPC co-op isn't a link feature (§3.1) | ✗ |
| **5** | **Shared-state lockstep tag battle** (below) | One battle simulation, bit-identical on both phones; both see the real Unbound battle; each controls own mons; engine computes damage, EXP, AI | Needs deterministic emulation, savestate transfer, input routing, post-battle extraction; RE work to find a few hook points | **✓ Recommended** |

**External corroboration:** Link Cable states "Trades and battles wait for both games, so they stay in step, just slower" and "the boss's scene plays on in both games" ([guide](https://linkcable.app/guide), [unbound-coop](https://linkcable.app/guide/unbound-coop)). That is consistent with a lockstep design. We don't know how they actually do it.

### 3.4 Approach 5 in detail (hypothesis to prove in a Phase 4 spike)

1. **Trigger (host = player who talked to the trainer).** The host client detects a pending trainer battle: watch `gBattleTypeFlags`/battle setup callbacks (exact hook point **Unknown, needs RE**, §6). It pauses before the battle builds parties and sends `BATTLE_REQUEST`.
2. **Guest contribution.** The guest picks 3 mons. Its client sends their **raw party structs** (opaque bytes; no decryption needed for copying), plus trainer name/gender for the partner sprite/name.
3. **Battle construction on host.** Make the engine build a tag battle whose partner half is the guest's 3 mons:
   - set the tag flags/vars the engine expects (`VAR_PARTNER`, `VAR_PARTNER_BACKSPRITE`, `C/src/config.h#L29-L30`);
   - after the engine fills `gPlayerParty[3..5]` with the NPC partner party, **overwrite those 3 slots** with the guest's structs (memory write at a hook point);
   - make bank 2 a **human** controller, not the AI partner controller. Either (a) set `gBattlerControllerFuncs[2]` to the player controller function after `ChooseProperPartnerController`, or (b) use `FLAG_USE_HALF_PARTNER_TEAM` mode if Unbound compiles it in, or (c) a tiny ROM-code patch applied client-side.
4. **Sync point.** The host takes an mGBA save state at the first battle frame and sends it to the guest (~0.5 MB raw; compress). It contains the host's RAM, including the host's save block, which is visible to the partner. This is acceptable between co-op partners but we must tell users. The guest stashes its own state and loads the host's.
5. **Lockstep.** Both emulators advance frame N only once they hold both players' inputs for frame N (with a fixed input delay of a few frames). The GBA has one keypad, so input is **routed by game state**: when the engine is waiting on bank 2's menu (`gActiveBattler == 2` with a choose-action/move/party command pending), the keypad = guest's keys; otherwise = host's keys. Both clients evaluate the same RAM, so they pick the same source deterministically.
   - Determinism requirements: identical ROM (hash-checked), identical start state (save state), identical inputs, **RTC frozen to the state's value** (Unbound uses RTC), no cheats, same core version/settings. Desync detection: exchange a hash of battle RAM every N frames; on mismatch → `FAILED` state, both restore pre-battle state.
6. **Resolve.** At battle end (`gBattleOutcome` set, before party restore), both clients extract slots `[3..5]` (guest mons post-battle: HP, PP, status, EXP, level, moves, EVs) and `[0..2]` (host mons). The host's own emulator simply continues; its game restores its party normally. The guest restores **its own** stashed state and writes its 3 updated structs back into its own party (matched by personality + OT ID, never by slot), then applies outcome effects (trainer defeated flag, prize money, campaign events).
7. **EXP.** Native EXP excludes partner slots under `INGAME_PARTNER` (`C/src/exp.c#L436`). Options: (i) use a non-`INGAME_PARTNER` configuration whose EXP loop covers all 6 slots (approach 3b), (ii) patch that loop, (iii) compute guest EXP ourselves (**rejected**: re-implementing Unbound's EXP formula, Exp. Share and caps would drift). Prefer (i)/(ii); decided by the spike.
8. **Level-up move prompts / evolution.** Move-learn prompts for guest mons appear mid-battle and are routed to the guest by the same input rule (needs RE: identify when a prompt belongs to slots 3..5). Post-battle **evolution** of guest mons would run in the *host's* overworld after the battle. Must be suppressed on the host (clear `gLeveledUpInBattle` bits for slots 3..5, candidate `0x3004FD4`) and re-triggered on the guest (set its bits before the guest resumes). **Unknown; highest-risk detail.**
9. **Bag.** In the shared simulation the *host's* bag would be used for the guest's item turns. Link Cable disables the bag in boss battles ("No bag in boss battles"). **Proposed v1: disable Bag for both players in co-op battles** (decision needed).

### 3.5 Disconnect and recovery

- Before `ACTIVE`, the save state and inputs are discardable, so on cancel both resume their own pre-battle states.
- During `ACTIVE`: lockstep stalls. The server holds the session for a grace period (e.g. 60 s) and the reconnecting client resumes from a **host-provided checkpoint** (save state + frame number + input log since it), then re-simulates. If the grace period expires, the battle is marked `DISCONNECTED`. Both players restore pre-battle state: no rewards and no loss, the trainer remains undefeated. The guest's save is never touched because its write-back happens only in `RESOLVING`.
- A player who closes the app mid-battle loses nothing permanent. Their in-game save was never modified (pre-battle snapshot), and their in-battle progress existed only in the shared sim.

### 3.6 Feasibility verdict

**Plausible but unproven; this is the project's biggest risk.** The engine already does 90% of the hard work (tag battle, separate parties, separate banks). Our work is ~5 hook points plus lockstep plumbing. Each hook point needs reverse engineering in the actual 2.1.1.1 binary because CFRU `master` ≠ Unbound's build. Phase 4 starts with a **go/no-go spike** that only proves: guest mons injected → both screens show the same battle → guest picks bank-2 moves → outcome extracted. If the spike fails, the first fallback is a ROM-code patch (still client-side, applied to the user's own ROM), which is more robust but more RE effort. The second fallback is a **hybrid battle**: the emulator keeps the overworld, and co-op battles run on a browser battle simulator fed from and written back to RAM. That trades faithfulness for simplicity; see `implementation-roadmap.md` § Approved direction.

---

## 4. Overworld presence

- Reading position/map/facing: candidates in `repository-audit.md` §1.3. **Likely** easy.
- **Rendering the partner inside the game screen** is unresolved:
  - (a) **Canvas overlay** on top of the emulator canvas. Easy, but needs partner sprites. We can't bundle them; we could decode the player sprite graphics from the user's ROM at runtime (pointer **Unknown**). No occlusion by tall grass/roofs.
  - (b) **Inject an object event** into an unused `gEventObjects` slot (16 slots × 0x24 bytes from `0x02036E38`, per their dump). The game renders it natively with correct layering and walk animation. Needs RE on how to safely create/move/destroy an object event without scripts. Collision side effects: the NPC blocks movement.
  - **Recommend:** spike (b), with (a) as fallback. Link Cable shows partners "walking around your game", which suggests (b)-like native rendering. **Unknown**.
- Movement modes (walk/run/bike/surf): readable from player avatar flags (address **Unknown**). Sent as an enum. The remote sprite's graphics id is set accordingly.

## 5. Shared campaign progression

- Unbound's story flags/vars/badges are **not public**. Vanilla FR badge flags are `SYS_FLAGS + 0x20..` (`C/include/constants/flags.h#L1337`); Unbound may differ.
- **Copying flags blindly is unsafe.** Story state = flags + vars + object visibility + items/TMs given + map script state.
- **Method: progression recipes, derived empirically.** For each boss/milestone, take a save before and after the event, diff SaveBlock1/2 (flags, vars, items, money), and record the minimal *recipe* (set flags X, set var Y=Z, give TM N). Then validate by applying it to a save that hasn't done the event and playing forward. Each recipe gets a fixture-based test. Start with the 8 gyms.
- **Apply safely:** only when the player is idle in the overworld (no script running, not in battle/menu). The client checks `ScriptContext` state (address **Unknown**) and applies at the next safe frame. It writes RAM, then relies on the next in-game save. Recipes are idempotent: setting a flag twice is harmless, and items are given only when an "applied" marker flag/var is not set.
- Link Cable behaves the same way: "both saves get the badge, the TM and the story progress"; "Older saves that missed a win are credited the next time they play". That is the same idea as our event log + per-player acknowledgments.
- **Trust:** progression events originate from validated battle outcomes (server-coordinated battle → server emits `BOSS_DEFEATED`), never from a client claiming it set a flag.

## 6. Where REA adds value (not installed here)

REA needs its MCP server plus Ghidra (not present). Recommended targets, each with a specific question:

| # | Target | Question | Why source isn't enough |
|---|---|---|---|
| 1 | Unbound 2.1.1.1 ROM (ARM/Thumb) | Where are `ChooseProperPartnerController`, `PlayerPartnerHandleChoose*`, the EXP loop, and the trainer-battle start in *this* binary? | CFRU is inserted at build-specific offsets; Unbound config unknown |
| 2 | Same | Does Unbound compile in `FLAG_USE_HALF_PARTNER_TEAM`? Which flag/var IDs? | Unbound's `config.h` is private |
| 3 | Same + runtime traces in mGBA | Is `struct Pokemon` stored encrypted/shuffled? Exact size? | CFRU header shows a flat view; storage may differ |
| 4 | Same | Script-engine "idle" state and object-event spawn routine (for §4b, §5) | Unbound scripts private |
| 5 | Link Cable web app (browser runtime, network) | Only **behavioral** questions: message cadence during battles, whether lockstep is per-frame or per-turn, savestate size on battle start | Proprietary. Observe, never copy code/assets. Only with the user's own account and within the site's terms |

Without REA we can still make progress via **mGBA's own debugger/scripting** (breakpoints, memory watch) running on a desktop build. That is the Phase 1/2 "probe harness".
