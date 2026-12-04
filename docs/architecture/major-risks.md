# Major Risks (ranked)

Severity = impact × likelihood × how late we'd discover it. Each risk names its earliest kill-test.

| # | Risk | Sev | Why | Mitigation / earliest test |
|---|---|---|---|---|
| 1 | **Co-op NPC battle can't be built on Unbound's tag-battle engine** (hook points not found, guest-controlled bank 2 crashes, injected mons rejected) | **Critical** | Core product promise; depends on RE of a private build. CFRU source ≠ Unbound binary | Pull a *battle spike* forward into Phase 2 (desktop mGBA + savestate): inject 3 mons into slots 3–5 of a tag battle and drive bank 2 manually. Fallback: client-side ROM-code patch |
| 2 | **Lockstep desync** across devices (RTC, uninitialized state, core differences, timing) | **Critical** | Any divergence makes the two players see different battles | Freeze RTC, exact core build, identical start state; RAM checksums every 60 frames; automatic abort and rollback to pre-battle state. Test: two desktop browsers, 1,000 scripted battles |
| 3 | **Guest EXP / level-up / evolution handling** wrong or corrupts guest mons | **High** | Native EXP skips partner slots (`exp.c#L436`); evolution runs in the host's overworld | Spike both config paths; write-back only by personality+OTID; pre-battle backup; fixture tests comparing EXP with a solo battle |
| 4 | **iPhone performance / memory** (threaded WASM, 256 MB initial memory, jetsam, thermal) | **High** | Platform requirement; unmeasured | Phase 1 measures on real devices (fps, memory, battery, 30-min session). Fallbacks: lower initial memory, non-threaded build, frameskip |
| 5 | **COOP/COEP in iOS standalone PWA**, or 3rd-party content breaking isolation | **High** | Without `SharedArrayBuffer`, the threaded core won't start | Phase 1: install as PWA and verify `crossOriginIsolated === true`; same-origin everything |
| 6 | **Progression application breaks a save** (partial story state, soft-lock) | **High** | Unbound story flags are private; flags interact with vars and scripts | Empirical recipes from before/after save diffs; apply only at idle; backup before apply; test each recipe by playing forward; start with gyms only |
| 7 | **iOS storage eviction / lost saves** | **High** | IndexedDB in Safari can be evicted; PWA has a separate container | Export prompts, backup ring, `navigator.storage.persist()`; ⚖ optional cloud backup later |
| 8 | **Overworld partner rendering** (object-event injection unsafe; overlay needs sprites we can't bundle) | Medium | Visible "together" feel; RE needed | Spike both approaches in Phase 2; start with a minimal overlay marker if needed |
| 9 | **Background/lock-screen disconnects on iOS** | Medium | Safari suspends JS and sockets; partner sees a stall | Resume tokens, grace periods, battle pause on peer loss, clear UI |
| 10 | **Unbound version drift** (2.1.1.1 replaced; translations) | Medium | All addresses and recipes are per build | Exact-hash ROM profiles; refuse unknown hashes; new profile = new verification pass |
| 11 | **Legal/licensing** (Nintendo IP; CFRU no-license/no-monetization terms; AdishAZ unlicensed; MPL obligations) | Medium | Takedown or community trust risk | No ROM/BIOS/assets ever; no copying of unlicensed code; publish mGBA patches; non-commercial; see `docs/research/licensing.md` |
| 12 | **mgba-wasm fork maintenance** (single maintainer) | Medium | We depend on a fork | Pin submodule; keep patch set small and upstreamable; option C (own Emscripten platform) as fallback |
| 13 | **Latency makes battles sluggish** (input delay) | Low-Med | Turn-based, so it is tolerable | Adaptive input delay; batch inputs; nearest-region server |
| 14 | **Cheating** (modified client sends fake results) | Low | Two friends co-op | Matching dual reports; server-generated campaign events; revisit if public rooms ever exist |
