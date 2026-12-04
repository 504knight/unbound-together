# ADR 0003: Where the partner's sprite comes from

- **Status:** accepted. Partner sprite Task 1, 2026-12-04.
- **Evidence:** [`docs/research/address-verification.md`](../research/address-verification.md), "Overworld sprite and palette".
- **Builds on:** [ADR 0002](0002-partner-rendering.md). The partner stays an overlay; memory is only read.

## Decision

The sender describes its own player's current sprite as **ROM addresses**, and the receiver reads the pixels from **its own ROM**. Rooms require the same ROM SHA-1, so the addresses mean the same bytes on both sides. No game graphics are bundled, committed or sent.

`SpriteRef = { tiles, palette, width, height, hFlip }`:

| Field | How the sender gets it |
|---|---|
| `tiles` | `gPlayerAvatar` → event object → `spriteId` (+0x04) → `gSprites[spriteId]`. Then `anims[animNum][animCmdIndex]` gives `imageValue`, and `images[imageValue].data` is the address. |
| `width`, `height` | OAM shape (attr0 bits 14–15) and size (attr1 bits 14–15), through the GBA size table. The player is 32×32. |
| `hFlip` | Bit 22 of the same `AnimFrameCmd` (east is west, mirrored). |
| `palette` | The object-event palette table (0x8EB9E9C, 255 entries). Pick the entry whose colours best fit OBJ palette slot `paletteNum` under a per-channel linear map. Accept it only if its error is ≤ 16 and the best palette with *different* colours scores ≥ 100. |

### Guards (sender)

- **Frame guard.** The 512 (`width*height/2`) bytes at `tiles` must equal OBJ VRAM at `tileNum`. VRAM lags `imageValue` by one frame, so on a mismatch the sender keeps its last good `SpriteRef` for that frame. It never sends an unchecked one.
- **Palette check.** The fit runs only when the live palette bytes change, and its result is cached by those bytes. It reads 255 × 32 bytes of ROM: cheap.
- **Fail closed.** Any pointer outside `[0x08000000, 0x0A000000)`, an unexpected size or no confident fit means no sprite is sent, and the partner sees the marker.

### Receiver

- Validates the `SpriteRef`:
  - addresses in ROM and 4-byte aligned;
  - width and height each 8, 16, 32 or 64;
  - at most 4096 pixels.
- Reads `width*height/2` bytes and 32 bytes, decodes the 4bpp tiles (1D mapping, colour 0 transparent), and draws on the overlay.
- Anything invalid means the last good sprite is kept, or the marker if there never was one.

## Why not the other routes

- **`Sprite.template`** points at a stale stack copy.
- **The graphics-info table** (`graphicsId` → struct → `paletteTag`): Unbound selects tables in code, and the extended table and the upper byte of the ID are not found yet. Static analysis could find them, but the fit needs neither.
- **A RAM slot→tag array:** none exists in Unbound.
- **Exact palette matching** fails whenever the game tints sprites, which is any time from evening to early morning outdoors.

## Limits (accepted for v1)

- **Not tinted.** The receiver draws the partner untinted. A fit of the receiver's *own* player palette gives the scene's per-channel tint, so tinting the partner is a cheap follow-up.
- **Layering.** Like the marker, the sprite draws above roofs, grass and text boxes, and is hidden in battle.
- **Verified on one save with the default look.** The fit picks a look by its colours, so other looks should resolve the same way, but that is not yet observed. Bikes and surfing use other sprite sheets through the same fields; also not yet observed.
