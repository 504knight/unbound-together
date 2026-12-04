# Partner Sprite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the partner's blue-dot marker with the partner's own overworld sprite (their facing, walking frame and look), decoded at runtime from the local player's own ROM.

**Architecture:**
- **Still the overlay from ADR 0002.** Nothing is written to emulator memory and no in-game object is created.
- **Sender.** Each client reads its own player's sprite from memory and resolves it to ROM addresses: the current frame's tile data, the palette, the size and the flip. It sends those addresses with its position.
- **Receiver.** The receiver validates the addresses and reads the pixels from its **own** ROM, which is identical to the sender's: rooms require the same ROM SHA-1. It decodes the GBA 4bpp tiles and draws them on the overlay canvas.
- **No game graphics ever cross the network or the repo.** Anything that can't be resolved or validated falls back to today's marker.

**Tech Stack:** TypeScript (SvelteKit web app), protobuf (`packages/protocol`), mGBA bus reads (`core.readBytes`, which covers ROM at `0x08000000`).

**Spec:**
- ADR 0002, `docs/adr/0002-partner-rendering.md`: keep the overlay. The look must come from the player's own ROM, and nothing is bundled.
- The owner's request (2026-12-04): "make the other player's sprite replace the blue dot".
- Brief rules that apply:
  - no copyrighted assets bundled;
  - claims about addresses need evidence;
  - no change to gameplay or saves;
  - never trust client-submitted data.

## Global Constraints

- **Memory is read, never written.** The partner stays cosmetic: no change to collision, saves or lockstep state.
- **No game asset bytes are bundled, committed or sent.** The wire carries ROM addresses and small integers only. Screenshots and `.state` fixtures stay local, because the repo is public.
- **Addresses need evidence.** Every new address or struct offset goes into `docs/research/address-verification.md` with runtime evidence before production code relies on it. Until then it is a candidate in `apps/web/src/lib/game/symbols.ts`.
- **Validate before reading.** Received sprite data is untrusted:
  - addresses must lie in ROM, `[0x08000000, 0x0A000000)`, and be 4-byte aligned;
  - width and height must each be one of 8, 16, 32 or 64;
  - `width * height <= 4096` pixels.
  - Anything else means the marker is drawn.
- **No silent substitution.** If the partner's sprite can't be resolved, draw the existing marker, never the local player's sprite.

## Review Focus

1. **Partner with a different look** (other gender or outfit, on a bike): the receiver draws the *partner's* look, because the addresses come from the partner's memory, never from local state.
2. **A hostile or garbage descriptor** (addresses outside ROM, a huge size, an odd alignment): the marker is drawn, nothing throws, and no read happens outside ROM.
3. **An older client that sends no sprite:** the marker is drawn, exactly as today.
4. **Transitions** (warp fade, start of a battle, a menu open) where the sender's check fails for a moment: the receiver keeps the last good sprite instead of flickering to the marker.
5. **Layering:** like the marker, the sprite draws above roofs, tall grass and text boxes, and is hidden in battle. This is accepted for v1 and must be stated in the docs.

---

### Task 1: Research: resolve the player's sprite to ROM addresses (evidence first)

**Files:**
- Modify: `docs/research/address-verification.md`, `apps/web/src/lib/game/symbols.ts`.
- Create: `docs/adr/0003-partner-sprite-source.md`.

Use the stepped emulator with a local `overworld.state`, through the dev page or headless CDP as in Phase 2B. Record each finding with the value read and how it was checked.

- [ ] **Step 1: Sprite fields.** Starting from the player's event object (`gPlayerAvatar` → `gEventObjects[id]`), find `spriteId` and read `gSprites[spriteId]` (candidate `0x202063C`, size 0x44, CFRU `include/sprite.h`). Confirm these CFRU offsets with runtime values:
  - `oam` +0x00 (shape bits 14–15 of attr0, size bits 14–15 of attr1, `tileNum` and `paletteNum` in attr2);
  - `anims` +0x08;
  - `images` +0x0C;
  - `animNum` +0x2A and `animCmdIndex` +0x2B.

  Evidence: `images` and `anims` point into ROM, and the size from `oam` gives 16×32 for the player.
- [ ] **Step 2: The current frame.** The frame index is `anims[animNum][animCmdIndex]`: an `AnimFrameCmd` whose low 16 bits are `imageValue` and whose `hFlip` bit is 22. The frame's tiles are `images[imageValue].data`, `images[imageValue].size` bytes.
  - Evidence: for each facing, standing and mid-step, those ROM bytes equal the OBJ VRAM tiles at `0x06010000 + tileNum * 32`.
  - Record what the guard should compare. If the bytes don't match because the tiles are compressed, record that.
- [ ] **Step 3: The palette.** Find an evidence-backed way from the player's sprite to the ROM address of its 16-colour palette, and whether that data is LZ77-compressed. Candidate routes:
  - (a) `paletteNum` → the sprite palette tag table in RAM → the overworld palette table in ROM;
  - (b) the event object's `graphicsId` → Unbound's graphics-info table → `paletteTag` → the palette table.

  Evidence: the resolved ROM palette equals OBJ palette RAM `0x05000200 + paletteNum * 32` indoors at daytime. Also record whether Unbound tints that palette RAM outdoors or at night.
- [ ] **Step 4: Decision gate.**
  - **Steps 1–3 all have evidence:** add the verified symbols, write ADR 0003 (the route, the guard, and the limits: tint, layering) and commit as `docs(research): resolve the player's overworld sprite to ROM addresses`.
  - **Any step lacks evidence:** write ADR 0003 as "not feasible yet", with what was found, commit it, and **stop and report to the owner**. The marker stays.

### Task 2: Read the local player's sprite as a `SpriteRef`

**Files:** Create `apps/web/src/lib/game/sprite-ref.ts` and `sprite-ref.spec.ts`.

**Interfaces:**
- Produces:
  - `interface SpriteRef { tiles: number; palette: number; width: number; height: number; hFlip: boolean }` (`tiles` and `palette` are ROM addresses);
  - `readSpriteRef(read: Read): SpriteRef | null`;
  - `validSpriteRef(r: unknown): r is SpriteRef`.
- Consumes: Task 1's verified offsets and palette route (ADR 0003).

- [ ] **Step 1: Write the failing tests.** Use a fake `Read` over a `Map<address, bytes>`, built like the `checks.spec.ts` fakes.
  - `returns the current frame's tiles, palette, size and flip`: a fake player sprite (16×32, frame 4, hFlip set) gives exactly `{tiles: <images[4].data>, palette: <resolved>, width: 16, height: 32, hFlip: true}`.
  - `returns null when VRAM does not match the frame (guard)`: change one VRAM byte and get `null`.
  - `returns null when a pointer is outside ROM`: `images` = `0x02000000` gives `null`.
  - `validSpriteRef` rejects tiles `0x07FFFFFC`, palette `0x0A000000`, a misaligned `0x08000002`, width 24, and 64×128 (too many pixels). It accepts 16×32 at `0x08123450`.
- [ ] **Step 2:** Run `cd apps/web && npx vitest run src/lib/game/sprite-ref.spec.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement it. Any read that throws, or any check that fails, returns `null`. Size comes from the OAM shape and size bits, using the GBA table.
- [ ] **Step 4:** Run the same spec. Expected: PASS. Then run the full web suite.
- [ ] **Step 5:** Commit `feat(web): read the player's overworld sprite as ROM addresses`.

### Task 3: Send the sprite with the position

**Files:**
- Modify: `packages/protocol/proto/unbound/v1/overworld.proto` (and regenerate), `apps/web/src/lib/game/player-state.ts`, `apps/web/src/lib/coop/room.svelte.ts`, `apps/web/src/lib/coop/presence.ts`.
- Tests: `presence.spec.ts` and `room.spec.ts`.

**Interfaces:**
- Produces:
  - in the proto, `message OverworldSprite { uint32 tiles = 1; uint32 palette = 2; uint32 width = 3; uint32 height = 4; bool h_flip = 5; }` and `OverworldSprite sprite = 8;` on `PlayerStateUpdate`;
  - in `PlayerState`, `sprite?: SpriteRef`;
  - `RoomController.partnerSprite(): SpriteRef | null`.
- Consumes: `readSpriteRef` and `validSpriteRef` (Task 2).

- [ ] **Step 1: Write the failing tests.**
  - `samePlayerState sees a sprite change`: same tile, different `tiles` gives false.
  - `partnerSprite keeps the last valid sprite when an update has none`.
  - `partnerSprite ignores an invalid sprite` (out of ROM) and keeps the previous one.
  - `partnerSprite is null after a map change with no sprite`.
  - `an update without a sprite field from an older client gives null`.
- [ ] **Step 2:** Run `npx vitest run src/lib/coop`. Expected: FAIL.
- [ ] **Step 3:** Implement it:
  - add the proto field and run `cd packages/protocol && pnpm gen`;
  - `readSelf` in `+page.svelte` adds `sprite: readSpriteRef(read) ?? undefined`;
  - the room maps the field both ways and validates on receive with `validSpriteRef`.
- [ ] **Step 4:** Run `npx vitest run`, `pnpm check` and `pnpm ci:generated`. Expected: all pass.
- [ ] **Step 5:** Commit `feat(coop): send the partner's sprite addresses with their position`.

### Task 4: Decode and draw the sprite

**Files:**
- Create: `apps/web/src/lib/game/sprite-decode.ts` and `sprite-decode.spec.ts`.
- Modify: `apps/web/src/lib/ui/PartnerOverlay.svelte` and `apps/web/src/routes/+page.svelte` (pass `readRom`).

**Interfaces:**
- Produces: `decodeSprite(tiles: Uint8Array, palette: Uint8Array, width: number, height: number, hFlip: boolean): Uint8ClampedArray`. It returns RGBA for `width × height`.
- Consumes: `RoomController.partnerSprite()` (Task 3).

- [ ] **Step 1: Write the failing tests.**
  - `4bpp tile, low nibble first`: one 8×8 tile whose first byte is `0x21` gives pixel (0,0) = colour 1 and (1,0) = colour 2.
  - `colour 0 is transparent`: alpha 0.
  - `BGR555 to RGB`: `0x7C1F` gives (255, 0, 255). Expand 5-bit channels as `(c << 3) | (c >> 2)`.
  - `tiles are laid out row-major for a 16×32 sprite`: tile 2 starts at pixel (0, 8).
  - `hFlip mirrors each row`.
  - **If ADR 0003 found compressed palettes:** also `lz77Decompress` decodes a hand-built type-0x10 stream (literal and back-reference cases).
- [ ] **Step 2:** Run `npx vitest run src/lib/game/sprite-decode.spec.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `decodeSprite`. Then change the overlay:
  - read `width * height / 2` bytes at `tiles` and 32 bytes at `palette` through a `readRom` prop (`core.readBytes`);
  - decode, and cache an `ImageBitmap` keyed by the `SpriteRef`;
  - draw it with its bottom centre on the bottom centre of the partner's tile, keeping the name label above it;
  - if there's no sprite, or reading or decoding fails, draw the marker.
  - `ctx.imageSmoothingEnabled = false`.
- [ ] **Step 4:** Run `npx vitest run`, `pnpm check` and `pnpm lint`. Expected: all pass.
- [ ] **Step 5: Visual check in the owner's Chrome** (the owner likes to watch):
  - two identities on separate origins (`i.localhost`, `j.localhost`) in one room;
  - walk, turn and run, and check the partner's sprite faces and steps;
  - a different-gender save if available;
  - close one tab's game: marker or "on another map" as before.
  - Screenshots stay local.
- [ ] **Step 6:** Commit `feat(web): draw the partner as their own sprite from the local ROM`.

### Task 5: Docs and PR

**Files:** `docs/adr/0002-partner-rendering.md` (link 0003), `docs/backlog.md`, `docs/testing/iphone.md`, `docs/architecture/system-design.md`.

- [ ] **Step 1: Docs.**
  - ADR 0002 points to 0003.
  - The backlog's "Native partner sprite" line now reads as the overlay sprite done, with the native object still deferred.
  - iphone.md gets a phone check: the sprite animates smoothly while walking.
  - system-design notes the wire field.
- [ ] **Step 2:** Run `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`. Expected: all pass.
- [ ] **Step 3:** Run the final review, then push and open the PR. CI must pass.
