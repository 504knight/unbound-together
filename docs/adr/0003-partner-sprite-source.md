# ADR 0003: Where the partner's sprite comes from

- **Status:** accepted. Partner sprite Task 1, 2026-12-04.
- **Amended (2026-12-04, owner decision):** the palette is now sent as the sender's 16 colours instead of a ROM address. Customised characters (skin, hair, outfit, trim) use the default sprite sheets with colours built in RAM, so no ROM palette exists for them. The first two-device check, with two customised characters, showed no sprite.
- **Evidence:** [`docs/research/address-verification.md`](../research/address-verification.md), "Overworld sprite and palette".
- **Builds on:** [ADR 0002](0002-partner-rendering.md). The partner stays an overlay; memory is only read.

## Decision

The sender describes its own player's current frame as a **ROM address**, and the receiver reads the pixels from **its own ROM**. Rooms require the same ROM SHA-1, so the address means the same bytes on both sides. No game graphics are bundled, committed or sent. The only colour data sent is the player's own 16 palette colours (32 bytes): the colours they picked in character customisation.

`SpriteRef = { tiles, colors, width, height, hFlip }`:

| Field             | How the sender gets it                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tiles`           | `gPlayerAvatar` → event object → `spriteId` (+0x04) → `gSprites[spriteId]`. Then `anims[animNum][animCmdIndex]` gives `imageValue`, and `images[imageValue].data` is the address.                                                            |
| `width`, `height` | OAM shape (attr0 bits 14–15) and size (attr1 bits 14–15), through the GBA size table. The player is 32×32.                                                                                                                                   |
| `hFlip`           | Bit 22 of the same `AnimFrameCmd` (east is west, mirrored).                                                                                                                                                                                  |
| `colors`          | 32 bytes from `gPlttBufferUnfaded` (0x20371F8) + 0x200 + `paletteNum` × 32. The game keeps its own colours there and applies the time-of-day tint only on the way to hardware, so these are untinted for default and customised looks alike. |

### Guards (sender)

- **Frame guard.** The 512 (`width*height/2`) bytes at `tiles` must equal OBJ VRAM at `tileNum`. VRAM lags `imageValue` by one frame, so on a mismatch the sender keeps its last good `SpriteRef` for up to 4 reads (one game frame on a 120 Hz display). It never sends an unchecked one.
- **Blank frames.** An all-zero frame (an invisible player in a cutscene) matches blank VRAM; it is not sent.
- **Fail closed.** Any pointer outside `[0x08000000, 0x0A000000)` or an unexpected size means no sprite is sent, and the partner sees the marker.

### Receiver

- Validates the `SpriteRef`:
  - `tiles` in ROM (including its length) and 4-byte aligned;
  - width and height each 8, 16, 32 or 64, at most 4096 pixels;
  - `colors` exactly 32 bytes.
- Reads `width*height/2` bytes of its own ROM, decodes the 4bpp tiles with the sent colours (1D mapping, colour 0 transparent), and draws on the overlay.
- An update without a valid sprite means none: the marker is drawn.

## Why not the other routes

- **`Sprite.template`** points at a stale stack copy.
- **The graphics-info table** (`graphicsId` → struct → `paletteTag`): Unbound selects tables in code, and the extended table and the upper byte of the ID are not found yet. Static analysis could find them, but the fit needs neither.
- **A RAM slot→tag array:** none exists in Unbound.
- **Exact palette matching** against the hardware palette fails whenever the game tints sprites, from evening to early morning outdoors.
- **A palette ROM address, found by fitting the tinted hardware palette to the ROM palette table** (the first version of this ADR). It works for default looks only; customised colours exist only in RAM.
- **Sending customisation choices and rebuilding the palette from the receiver's ROM.** It keeps colours off the wire, but needs Unbound's customisation tables reverse-engineered first. Not worth it for 32 bytes of colour values.

## Limits (accepted for v1)

- **Tinted like the scene (2026-12-04).**
  - The receiver fits the game's palette blend, `c + (((blend − c) × coeff) >> 4)` per channel, from its own player's colours. It applies the blend to the partner's colours (`lib/game/scene-tint.ts`).
  - The fit runs in two stages, as the game applies them:
    - unfaded → `gPlttBufferFaded`: screen fades use the same blend, and a weather change that isn't one blend counts as none;
    - faded → hardware: CFRU's time of day (`dns.c`).
  - The fit is exact at 13:00 and at 21:00 on the fixture.
  - The two-stage handling of screen fades and weather is unit-tested only. Door and warp fades run while the partner is hidden anyway.
  - **Guards:**
    - In VBlank the game copies the faded colours to hardware before blending them, so a read can fit "no tint". A new tint is taken only when reads in different emulator frames agree, and dropping the tint needs 30 frames of agreement.
    - A read that fits nothing keeps the last tint.
  - **Limits:**
    - The fallback marker stays untinted.
    - The tint needs the local player's own sprite to be read (`SpriteReader.paletteSlot`); while it fails closed, the last tint is kept.
- **Layering.** Like the marker, the sprite draws above roofs, grass and text boxes, and is hidden in battle.
- **Verified on the default boy look and one customised boy** (skin, hair colour, outfit and trim). A girl's customised look, other hair styles, bikes and surfing use the same fields but are not yet observed. If a look's frames are built in RAM rather than ROM, the sender fails closed to the marker.
