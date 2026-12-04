# ADR 0005: Reading emulator memory without pausing the core

- **Status:** accepted, 2026-12-04. The owner chose this option after the evidence below.
- **Builds on:** [ADR 0002](0002-partner-rendering.md): the partner overlay only reads memory.

## Problem

After the smooth-movement change the sound got worse. `readBytes` (patch 0001) interrupts the core thread: the page blocks until the core loop next checks its state, and between frames the loop sleeps (`emscripten_thread_sleep` in `core/thread.c`). The browser's SDL audio callback runs on that same page thread.

Measured in Chrome with a partner walking, on the `overworld` fixture:

| | Before | After this change |
|---|---|---|
| Pausing reads | 182/s, about 5.4 ms each | 0/s |
| Page thread blocked | 986 ms per second | 0 ms per second |
| Display rate | 9 Hz | 60 Hz (longest frame 18 ms) |
| Emulator speed | 60 fps | 60 fps |

The overlay made about 20 reads per display frame. The smooth-movement change added about 6 of them (camera, walk cycle), which tipped a page that was already about 70% blocked into fully blocked.

## Decision

Patch 0006 exports `utMemoryMap`, which says where EWRAM, IWRAM, palette, VRAM, OAM and ROM live in the WASM heap (memory is fixed at 256 MB, so the addresses stay valid while a game runs). `MgbaCore.peekBytes` copies those bytes straight from the heap, with no interrupt. Anything outside the mapped regions falls back to `readBytes`.

- **`peekBytes`:** may see a frame in progress. Used only by the cosmetic per-frame readers: the local player's state, sprite and camera for presence; the battle check; the partner's ROM frames.
- **`readBytes`:** unchanged, a consistent copy. Used for anything that decides or writes: shared progress (`isSafePoint`, the applier), the co-op battle session, the dev probes.

The map is fetched again after every game start or quit.

## Evidence

- In stepped mode (nothing changes between reads), `peekBytes` and `readBytes` returned identical bytes for all of EWRAM, IWRAM, palette, VRAM and OAM, the first 64 KiB of ROM, and the player's sprite sheet.
- A peek takes about 0.0001 ms; a pausing read takes 0.7–5.4 ms, depending on load.

## Limits

- A peek can mix two frames. The sprite reader already tolerates VRAM lagging (`MAX_LAGGED_READS`), and every presence value is validated by the receiver, so the worst case is one odd frame of the overlay.
