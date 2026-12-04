# Link Cable: Functional Reference (Phase 0)

Source: public documentation only, read 2026-12-03:
[guide/unbound-coop](https://linkcable.app/guide/unbound-coop), [guide](https://linkcable.app/guide), [guide/unbound](https://linkcable.app/guide/unbound).
We did **not** inspect its code, network traffic, or runtime. Link Cable is proprietary: reproduce concepts only, never code or assets.

## What it documents

| Area | Documented behavior (quoted where important) |
|---|---|
| Target ROM | "Unbound 2.1.1.1, patched onto a clean FireRed USA 1.0 ROM (the "Squirrels" one). Older versions don't work." Exact-hash check; a refused ROM shows its SHA-1 prefix. Also ES/FR/CN variants |
| Platform | Browser on computer/phone/tablet. iPhone: Share → Add to Home Screen ("opens without Safari's bars"). Up-to-date Chrome/Edge/Firefox/Safari; in-app browsers often fail |
| Accounts | Google sign-in **required for both partners** to use co-op |
| Rooms | Host a room → pick game → toggle "Play co-op with a partner" → share invite link/code. Public or private rooms, up to 8 players, one tab per room |
| Pairing | Walk up to your partner, face them, press A → "Partner up", or use the Players panel. Partner must Accept |
| Overworld | "Other players walk around your game as they move in theirs, on the same map as you or one next to it." First party mon follows you. Track arrow, Players panel, emotes. Privacy toggles: party visibility, screen watching, tracking |
| Speed | "Everyone plays at their own speed." |
| Boss battles | "One partner talks to the boss, and the other is asked to join if they're on the same map." If declined/away: option to fight solo or leave. **"No bag in boss battles."** Win → "the boss's scene plays on in both games, and both saves get the badge, the TM and the story progress." Lose → "you both white out" |
| Already-beaten | "you're only told you helped your partner"; saves that missed a win "are credited the next time they play" |
| Boss roster | 8 Gym Leaders, Elite Four, Champion, rival, Shadow admins, side-story bosses |
| Difficulty | Boss team uses the starter's difficulty; shared "Boss teams" setting (Vanilla/Hard/Harder); level-cap reconciliation prompt |
| Route trainers | Team-up: "you both get the prize money and the trainer counts as beaten on both saves." Loser with no mons whites out |
| Wild | Team-up wild doubles; each player throws own balls; catcher keeps it |
| Raids | Partner replaces the AI raid partner; each picks up to 3 mons |
| Excluded | Unbound's own tag-partner battles (Vega/Marlon/Mom) and the Battleground stay solo |
| Saves | Local in browser by default; 30-second auto-resume snapshot ("only a safety net"); download .sav; import .sav from other emulators; optional cloud slots with Google sign-in |
| Network | "everything goes through our server … Trades and battles wait for both games, so they stay in step, just slower." |

## Reproduce conceptually (recommended)

1. **Exact-hash ROM gate** with a helpful error showing the hash prefix. *(Phase 1)*
2. **Invite-link rooms**, two-player co-op rooms first. Public rooms are not needed. *(Phase 2)*
3. **Add to Home Screen** onboarding with explicit iOS instructions. *(Phase 1/5)*
4. **Partner up in-world** (face partner + A) *and* via a lobby list. *(Phase 2/5)*
5. **Join-on-same-map boss invites**, with a solo/leave fallback if the partner declines. *(Phase 4)*
6. **No bag in co-op battles** as a v1 restriction (avoids host-bag ambiguity in a shared simulation). *(Phase 4)*
7. **Both saves receive badge + TM + story progress** on a shared win; **deferred credit** for a partner who was offline. This maps to our event log + acknowledgments. *(Phase 3)*
8. **Shared white-out on loss.** *(Phase 4)*
9. **Route-trainer team-ups**: both get prize money and the trainer counts as beaten on both saves. *(Phase 4, after bosses)*
10. **Local-first saves** + .sav import/export + periodic auto-resume snapshot. *(Phase 1/3)*
11. **Per-player difficulty with a host-decides rule** for boss teams. *(Phase 4; decision needed)*

## Deliberately not reproducing (for now)

Public rooms, 8-player rooms, emotes, screen watching, wild team-ups, raids, wagers, Patreon tiers, cloud save slots (decision needed), translations.

## Unknown implementation details

- Emulator core (not named).
- Whether battles are frame-lockstep, turn-lockstep, or host-authoritative with replay. The wording suggests some lockstep.
- How the partner's Pokémon enter the battle (memory injection vs ROM patch), and how EXP/evolution for the partner is handled.
- How the partner is rendered in the overworld (object-event injection vs overlay).
- How progression is applied (flag lists per boss, scripts, or save editing) and when (immediately vs at a safe point).
- Transport (WebSocket vs WebRTC), server regions, desync handling, reconnection behavior mid-battle.
- Whether ROM patching happens in-browser.
