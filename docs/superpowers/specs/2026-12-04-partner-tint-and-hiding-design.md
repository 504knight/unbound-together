# Partner night tint and hiding: design

**Status:** approved approach, 2026-12-04 (owner). Small change: short design.

## Intent

The partner should look like part of the scene: it dims with the scene in the evening and at night, fades with the screen through doors and warps, and is not drawn over a conversation or menu. Today it is drawn at full brightness over everything.

## Goals, non-goals

- **Goals:** tint the partner exactly as the game tints the local player; hide the partner (sprite, marker and name) while the local game has taken control from the player.
- **Non-goals:**
  - pixel-by-pixel layering under roofs, treetops and tall grass: stays in the backlog, at lower priority;
  - bike and surf animation: a separate design and plan, after this one;
  - any change to the wire format or the server.
- **Anti-goals:** writing to emulator memory; a pausing read every frame (ADR 0005). Presence stays read-only and uses `peekBytes`.

## Approaches

**Tint.**

- **Chosen: fit the tint from the local player's own colours.** CFRU's day/night system (`dns.c`, `FadeColourForDNS`) writes each non-black OBJ colour to hardware as `c + (((blend − c) × coeff) >> 4)` per 5-bit channel, with `coeff` 0–16. Screen fades use the same blend. The local player's untinted colours (`gPlttBufferUnfaded`) and hardware colours (palette RAM) are both readable, so `coeff` and the blend colour can be recovered every frame and applied to the partner's colours.
- **Rejected: look up the game's tint table by the in-game clock.** It needs another unverified ROM address, and it misses screen fades and anything else that touches the palette.

**Hiding.**

- **Chosen (A): the script-lock flag** `sScriptContext2Enabled` (vanilla FireRed `0x03000F9C`, listed in CFRU's `ram_locs.h`). The game sets it when it takes control from the player: talking, signs, the START menu, item use, and scripted scenes. Hiding during silent cutscenes (a trainer walking up) is accepted.
- **Rejected (B): "any window open"** from `gWindows`. The route-name banner is a window too, so the partner would vanish for about 2 s at every map change, and the window structs need decoding.

## Design

**Tint**

- A pure function fits `{ coeff, blend }` from the local player's 16 untinted and 16 hardware colours.
  - It ignores colours that are black untinted: the game skips them.
  - It chooses the `coeff` (0–16) and per-channel blend values (0–31) that explain the most colours. Some indices may be exempt from the tint (`gIgnoredDNSPalIndices`).
  - It returns `null` when too few colours fit, which means not tinted.
- The coeff-0 case (indoors, daytime) is the identity.
- A second pure function applies a tint to the partner's 32 colour bytes with the same formula, leaving black untouched.
- **Inputs:** the hardware palette is at `0x05000200 + slot × 32`, where `slot` is the local player's OAM palette number (`attr2 >> 12`), which `SpriteReader` already decodes. Both reads are peeks.
- The decoded partner image is cached per tint, so a steady tint costs no redraws.

**Hiding**

- **Refined while planning:** the overlay hides the partner whenever the existing `isSafePoint` is false.
- That check combines the script lock with `gMain.callback2 == CB2_Overworld`, and both are already verified.
- So battles, the bag and other full-screen menus are covered too, replacing the battle-only check.
- The "on another map" note is unchanged.

**Verification** (project rule: no claims without evidence)

- Before the hiding code relies on `0x03000F9C`, check in the running game, with the local fixture, that the byte reads:
  - 1 while talking to someone, reading a sign, in the START menu and in the bag;
  - 0 while walking.
- Record that in `address-verification.md`. If it doesn't hold, stop and bring it back to the owner.
- For the tint, check the fit at a night hour with the fake RTC clock (`setRtcFakeEpoch`): the tinted partner colours equal what the game writes for the same colours.

## Left to the builder

- How the fit scores candidates. Brute force over 17 × 32 per channel is cheap.
- How the overlay receives the tint and the lock state: new props, or folded into existing ones.
- The unit-test cases:
  - an exact night sample;
  - an indoor identity;
  - a fade to black;
  - noise returns `null`;
  - black stays black.

## Docs

- ADR 0003: replace "not tinted" with how the tint is fitted.
- `address-verification.md`: the script-lock row and the palette RAM read.
- `backlog.md`:
  - tint done;
  - layering narrowed to pixel layering, at lower priority;
  - bike and surf: its own plan next.
- `iphone.md`: rows for the evening/night tint and for hiding during a conversation or the START menu.
