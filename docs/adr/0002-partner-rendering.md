# ADR 0002: How the partner is drawn in the overworld

- **Status:** accepted pending owner review. Phase 2B Task 8, 2026-12-04.
- **Update (2026-12-04):** the overlay now draws the partner's own sprite, decoded from each player's own ROM, instead of the marker. See [ADR 0003](0003-partner-sprite-source.md). The marker remains as the fallback. The native in-game object below is still not adopted.
- **Evidence:** the experiment below (desktop Chrome, stepped emulator, `overworld.state`) and [`docs/research/address-verification.md`](../research/address-verification.md) (overworld symbols).

## Decision: **keep the overlay**

The partner is drawn by `PartnerOverlay.svelte`: a canvas over the game screen with an original marker (a filled circle and the partner's name) on the partner's tile. The game's memory is only read, never written, so presence can't change either player's game or save.

A native in-game character (a second event object) **can** be drawn with memory writes alone. However, in its memory-write-only form it changes gameplay and probably the save, so it is not adopted. It stays a candidate for later, if it can be done without those side effects (see "What a native partner would need").

## Experiment

**Setup.** `overworld.state` (map 3.67, player at tile (16, 17), event object 0, sprite 0). Event object slot 3 was inactive, and sprite slots 4 and up were free. Writes went through the dev hook `__utCore().writeBytes` in stepped mode. Layouts are from CFRU: `struct EventObject` (0x24 bytes) is in `include/global.fieldmap.h`, `struct Sprite` (0x44 bytes) is in `include/sprite.h`, and `gSprites` 0x202063C comes from `BPRE.ld`.

**Steps:**

1. **Clone.** Copy `gEventObjects[0]` to slot 3.
   - Keep `active`; clear `isPlayer` (byte 2 bit 0) and `trackedByCamera` (byte 1 bit 7).
   - Set `localId` = 0xFE and `spriteId` = 4.
   - Add 2 to the x of `initialCoords`, `currentCoords` and `previousCoords`.
2. **Sprite.** Copy `gSprites[0]` to slot 4, set `data[0]` (+0x2E) = 3 (its event object), and add 32 to `pos1.x`.
3. **Run.** Step 60 frames, then:
   - write the clone's `currentCoords` only, and step 30 frames;
   - nudge the sprite's `pos1.x` by 1 px per frame for 16 frames, then step to 60 frames;
   - walk the real player east.

**Results:**

| Question | Observed |
|---|---|
| Is a second character drawn at the target tile? | **Yes.** It is drawn 2 tiles east of the player after 60 frames: the player's own sprite, from the player's own ROM. |
| Does it follow coordinate writes? | **No.** Writing `currentCoords` alone left the sprite where it was (`pos1.x` unchanged). Only writing the sprite's `pos1` moves it, so the game's movement code would have to be driven, or `pos1` written every frame. |
| Does it stay on its world tile when the camera moves? | **Yes.** After the player stepped east, the clone was still drawn on its tile (event-object sprites use the camera offset). |
| Is it stable? | No crash and no damage to the player over about 200 frames. The player's object, sprite and coordinates stayed correct. |
| Does it change gameplay? | **Yes.** It is solid: holding Right for 48 frames left the player stuck at x = 17. The clone blocks both its `currentCoords` (19) and its stale `previousCoords` (18), just like an NPC. |
| Does it look independent? | **No.** The clone shares the player's VRAM tiles (`oam.tileNum` 0), so it shows the *local* player's facing and walking frame, not the partner's. |

Screenshots were taken locally. They are not committed, because they show copyrighted game graphics.

## Why not adopt the native partner now

1. **Gameplay.** A solid partner can block a one-tile path or a door. That changes the game, which the brief forbids ("do not silently substitute a different gameplay experience"). Removing the collision means changing the game's collision checks, which needs code (a ROM patch or hook), not data.
2. **Save.** `SaveBlock1` reserves `eventObjects[16]` at +0x6A0 (CFRU `include/global.h`). In vanilla FireRed, saving copies the live event objects there. This is **not verified** for Unbound, but if it holds, a clone alive at save time would be written into the player's own save. Presence must never touch a save.
3. **Ownership of slots.** The game spawns and despawns NPCs into free event-object slots as the camera moves, and rebuilds every slot on a warp. Slot 3 belonged to an off-screen NPC (`localId` 2), and re-claiming slots every frame would race the game.
4. **Animation.** For the partner to show its own facing and steps, it needs its own VRAM tiles (`gSpriteTileAllocBitmap`) and its own animation state, which means more game-internal writes.
5. **Lockstep.** Overworld presence is not lockstepped, but a battle starts from the host's memory. Any extra object in the host's memory becomes part of the battle's start state and of the hashes. The overlay adds nothing to emulator memory.

## What a native partner would need (later, optional)

- An object with **no collision**, for example an invisible-to-collision flag or a field-effect sprite instead of an event object. Finding one is a static-analysis job (REA/Ghidra on the ROM's collision routine), not a memory poke.
- Save safety: remove the clone before every save (hook the save routine) or prove the save path skips it.
- A dedicated sprite and tile slot that the game won't reuse.
- The look must still come from the player's own ROM (graphicsId → the player's own sprite sheets). Nothing is bundled.

Until then, the overlay meets the Phase 2 goal (each player sees the other on the same map) with no risk to either game.
