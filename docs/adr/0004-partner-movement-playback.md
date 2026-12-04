# ADR 0004: Playing the partner's movement back smoothly

- **Status:** accepted. Smooth partner Task 1, 2026-12-04.
- **Evidence:** [`docs/research/address-verification.md`](../research/address-verification.md), "Movement speed, animation and camera".
- **Builds on:** [ADR 0002](0002-partner-rendering.md) (overlay, memory only read) and [ADR 0003](0003-partner-sprite-source.md) (the sprite as ROM addresses plus 16 colours).

## Problem

Updates arrive at most 10 times a second, unevenly over Wi-Fi. The partner glided at a speed guessed from the gap between two updates, and showed whichever walk frame the last update carried. Steps sped up and slowed down, and the legs skipped frames. Running, with 8-frame steps and 3–5-frame poses, was worst.

## Decision

The sender says how fast its step is, and the receiver plays the steps and the walk cycle itself.

| Part | What |
|---|---|
| `PlayerStateUpdate.step_frames` | Game frames per tile of the step in progress: from `movementActionId` (walk 16–19 → 16, run 61–64 → 8). For any other action (bikes, surf), the time between the sender's last two tile changes, rounded to 2, 4, 8, 16 or 32. 0 before the first step. |
| `OverworldSprite.anims`, `images` | ROM addresses of the sprite's animation and image tables, so the receiver can run the walk cycle from its own ROM. |
| Step player (receiver) | Queues one step per tile change and plays it at `step_frames` (or 16). A straight jump of up to 4 tiles on one map (a fast bike between updates) becomes one step per tile, each dated a step apart. A step arriving while another plays follows it back to back; a step after standing starts 120 ms after it arrived. A step that starts more than 170 ms after it arrived plays 1.5× faster (catching up); a back-to-back step that arrived with under 40 ms to spare plays 10% slower (a sender running slightly slow would otherwise drain the buffer). More than 4 unfinished steps, a longer or diagonal jump, or a map change snaps. Turning and bumping (no tile change) apply at once. |
| Walk cycle (receiver) | While a step plays, the frame comes from go-animation `base + facing − 1`, at `(half + progress) × step_frames` into its loop (each loop spans two steps; `half` is 1 for the first step after standing, then alternates). The base is 4 for walking (16 frames) and 20 for running (8 frames, DASH flag). Standing uses face animation `facing − 1`. Anything unobserved (bikes, surf) or invalid shows the sender's own frame. |
| Local camera | The local player's position is `(K − gSpriteCoordOffset) / 16`, with `K = offset + 16 × tile` learned at rest on each map: `tileTransitionState` 0 and the tile and offset unchanged since an earlier emulator frame (on a step's first frame the tile has moved while the state still reads 0, and the display may read one frame twice). Until `K` is known on a map (after a connection), the position glides from the last tile at the local step's speed. |

## Limits

- Bikes and surfing glide at their timed speed but show the sender's frames (their animations were not observed).
- A jump of more than 4 tiles, or a diagonal one, snaps; a ledge jump glides as two steps.
- Playback runs about 120 ms behind the partner.
- As in the game, the first step after standing plays the second half of the loop (cmds 2–3), and back-to-back steps alternate halves. A step whose predecessor was dropped may start on the other foot.
