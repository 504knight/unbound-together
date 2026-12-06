# Testing on iPhone

The emulator needs `SharedArrayBuffer`, which browsers only enable on a **secure context** (HTTPS or `localhost`) that is **cross-origin isolated** (COOP/COEP headers). A phone reaching your Mac over Wi-Fi at `http://192.168.x.x` is neither, so you need HTTPS.

## Option A: LAN HTTPS with mkcert (no third party)

One-time setup:

```sh
brew install mkcert
mkcert -install                       # creates a local CA on the Mac
mkdir -p ~/.unbound-certs && cd ~/.unbound-certs
mkcert -cert-file cert.pem -key-file key.pem "$(ipconfig getifaddr en0)" localhost 127.0.0.1
open "$(mkcert -CAROOT)"              # AirDrop rootCA.pem to the iPhone
```

On the iPhone:

1. Settings → Profile Downloaded → Install.
2. Settings → General → About → Certificate Trust Settings → enable full trust for the mkcert root.

Run the production build over HTTPS, from the repo root. The server needs Postgres and exits if `DATABASE_URL` is not set:

```sh
docker compose up -d db
pnpm build
cd apps/server
DATABASE_URL='postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable' \
  PORT=8443 WEB_DIR=../web/build \
  TLS_CERT=~/.unbound-certs/cert.pem TLS_KEY=~/.unbound-certs/key.pem \
  go run ./cmd/server
```

Open `https://<mac-lan-ip>:8443` in Safari. If the Mac's IP changes, re-run the `mkcert -cert-file …` line.

The mkcert root CA can sign certificates for any site, so keep `rootCA-key.pem` on the Mac private, and remove the profile from the phone when you're done testing (Settings → General → VPN & Device Management).

## Option B: an HTTPS tunnel

Run the server as in Option A, but with `PORT=8080` and without the `TLS_CERT`/`TLS_KEY` line. Then a tunnel gives an HTTPS URL with no certificate setup. ROMs and saves still never leave the phone, since they are read locally in the browser. Use the Cloudflare Tunnel behind Cloudflare Access in [remote-play.md](remote-play.md), which also covers playing with someone on another network; don't use an unprotected quick tunnel (`cloudflared tunnel --url`), which anyone with the link can open.

## Device checklist (Phase 1 exit)

**Run 1 (2026-12-03):** iPhone 17, iOS 26.7.2, Safari and Home Screen app, LAN HTTPS via mkcert. Rows left blank were not tested in this run.

Record the iPhone model, iOS version, and whether each check ran in Safari or the Home Screen app.

| Check                   | How                                                                           | Result                                                |
| ----------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- |
| Cross-origin isolated   | Setup screen shows no "cross-origin isolated" error                           | Pass (game booted in Safari over mkcert HTTPS)        |
| Same in Home Screen app | Add to Home Screen, open it, repeat                                           | Pass (game starts from the Home Screen app)           |
| ROM intake              | Pick the .gba (or FireRed + .ups together); game starts                       | Pass                                                  |
| Speed                   | Title screen and overworld run at full speed with no audio crackle            | Pass ("runs smoothly")                                |
| Audio                   | Music plays after the first tap; check with the silent switch both ways       | Pass (music plays; silent switch not checked)         |
| Touch controls          | D-pad diagonals, holding B to run, A/B together, L/R, Start/Select            | Pass ("work reliably"; individual cases not itemized) |
| Landscape               | Rotate; screen and controls stay usable                                       | Pass                                                  |
| In-game save persists   | Save in game, force-quit app, reopen, Continue                                | Pass (survived force-quit)                            |
| Backups                 | Menu lists an "In-game save" backup after saving                              |                                                       |
| Export/import           | Export .sav to Files, import it back                                          |                                                       |
| Background              | Switch apps for 1 min, return; game resumes, no lost save                     |                                                       |
| Storage eviction        | Note whether iOS cleared data after a week unused (Safari tab vs Home Screen) |                                                       |
| Clock                   | Unbound's day/night uses the RTC; check in-game time matches the phone        |                                                       |
| Memory                  | No reloads or crashes over 20 minutes of play                                 |                                                       |
| Offline                 | Airplane mode, open the Home Screen app, Continue                             |                                                       |

## Phase 2A regression (2026-12-04)

Build: vendored thenick775/mgba `c0d1964` + patches 0001–0004, served over mkcert HTTPS. Same device as Phase 1 (iPhone 17, iOS 26.7.2).

| Check                                                | Result                                                                                                                                                              |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Boots in Safari and the Home Screen app              | Pass (Safari needed a full close and reopen to pick up the new build)                                                                                               |
| Controls, music, smoothness                          | Pass                                                                                                                                                                |
| In-game save survives a force-quit (Home Screen app) | Pass; the existing Phase 1 save loaded                                                                                                                              |
| Note                                                 | Safari and the Home Screen app keep separate storage, so Safari had the ROM but no save. "Continue playing" shows whenever a ROM is installed, even without a save. |

## Phase 2B two-device check (2026-12-04)

Owner-run on two devices against the HTTPS server, using a build from before the final review fixes (b876010, 8851cb4).

| Check                                  | Result                                                                                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Create a room and join by link         | Pass                                                                                                                                                                                       |
| Each device shows the partner's marker | Pass                                                                                                                                                                                       |
| Lock one phone for 30 s, then unlock   | Pass: it came back into the room without re-joining                                                                                                                                        |
| Lock one phone for more than 3 min     | Pass: the room closed, both games kept running, and neither marker showed. The "Room closed" text was only in the menu, so it was missed; it now also shows as a toast on the game screen. |

## Phase 3 two-device check (pending)

Run the production build over HTTPS with Postgres and the dev event endpoint:

```sh
docker compose up -d db
pnpm build
cd apps/server
DATABASE_URL='postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable' UT_DEV_EVENTS=1 \
  PORT=8443 WEB_DIR=../web/build \
  TLS_CERT=~/.unbound-certs/cert.pem TLS_KEY=~/.unbound-certs/key.pem \
  go run ./cmd/server
```

Send a shared event from the Mac (the endpoint only answers on loopback):

```sh
curl -sk -X POST https://127.0.0.1:8443/dev/campaign/events \
  -H 'Content-Type: application/json' \
  -d '{"invite_code":"ABC234","event_id":"gym:1","recipe_id":"gym-1"}'
```

Production builds apply no gym recipe yet (they are unverified), so a phone should show the event as waiting and change nothing in the game. Applying, saving, the ack and the takeover rule were checked on the desktop dev build. (Safari and the Home Screen app keep separate storage, so on one phone they are two different players.)

| Check                                                                                                                    | Result |
| ------------------------------------------------------------------------------------------------------------------------ | ------ |
| Reload a phone (Safari and Home Screen app): it is back in the room without re-joining                                   |        |
| Restart the server: both phones come back into the room                                                                  |        |
| Emit `gym:1`: Menu → Play together shows "Gym 1 badge is waiting for an app update"; the trainer card still has no badge |        |
| Lock one phone, emit `gym:2`, unlock: the menu shows "Shared progress: 0 of 2"                                           |        |
| Save in the game while in a room with the partner's marker showing: no freeze, and Menu → Backups lists the save         |        |

### Partner sprite check (2026-12-04)

Run the server as in Option A (the Phase 3 command above also works). Both phones in one room, on the same map.

| Check                                                                                                | Result                                                                                                 |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Each phone shows the other player as their trainer sprite (not the blue dot), feet on the right tile | **Pass**: a customised girl and a customised boy, each as customised                                   |
| Walking, running and turning: the partner faces and steps the right way, smoothly enough             | **Partly**: "decent, but not completely smooth". Reworked by the smooth-movement change; recheck below |
| On a bike, or with a different character look (if available): the partner's look is right            | Looks: pass (above). Bike: not tested                                                                  |
| In the evening or at night (device clock): the partner still shows, untinted (known limit)           | Not tested                                                                                             |

### Smooth movement check (pending)

Same setup. Watch the partner while they walk, run and stop; then walk and run past them while they stand still.

| Check                                                                                                                     | Result |
| ------------------------------------------------------------------------------------------------------------------------- | ------ |
| Partner walking and running looks as smooth as your own player: even speed, legs moving every step, no hitches            |        |
| Running past a standing partner: the partner stays on its tile and doesn't slide against the map                          |        |
| Partner stops on the right tile and faces the way they last turned                                                        |        |
| On a bike or surfing: the partner glides at the right speed (legs show the sender's frames, a known limit)                |        |
| Sound while playing together, partner walking: clean, no crackles or dropouts (ADR 0005)                                  |        |
| Evening and night: the partner dims like your own character; at a door it disappears, and reappears dimmed after the fade |        |
| Talking to someone, reading a sign, START, the bag: the partner disappears, and comes back afterwards                     |        |

### Stepped-mode bench (pending, Phase 4 spike 6)

`/dev/bench` exists only on the dev server (`vite dev`), not in the build `remote-play.md` serves. To reach it from a phone:

1. Set up the optional `play-dev` route in [remote-play.md](remote-play.md) (step 4, and add it to the Access application).
2. On the Mac, start the dev server with that name allowed: `UT_DEV_HOST=play-dev.lballard.com pnpm --filter web dev`, and the tunnel as in remote-play.md.
3. On the phone, open `https://play-dev.lballard.com/dev/bench`.
4. Pick **ROM**: the phone's own copy of the game. The dev server never sends your ROM or fixtures to another device; its `/__dev/*` routes refuse anything that isn't a browser on the Mac itself.
5. Pick **State file**: a `.state` taken in a trainer battle, for example `trainer-battle.state` AirDropped from the Mac. It holds your game's progress, not the ROM.
6. Press **Run bench** and copy both lines here.

| Phone     | Per step (mean · p50 · p95 · over 16.7 ms) | Per display frame (mean · p50 · p95) |
| --------- | ------------------------------------------ | ------------------------------------ |
| Yours     |                                            |                                      |
| Partner's |                                            |                                      |

## Co-op gym battle (pending, Phase 4 slice 1)

The owner on one iPhone, the partner on the other, on different networks through the Cloudflare Tunnel ([remote-play.md](remote-play.md)). Production build with Postgres; both players in one room. The host stands just before gym 1's leader (Mirskle) with a saved game; the guest has at least two healthy Pokémon.

**Fixtures for the gym 1 recipe** (phones can export saves, not states):

1. **Before:** the host saves in the game right in front of the leader, then Menu → **Export save (.sav)**. AirDrop it to the Mac as `~/.unbound-fixtures/gym1-before.sav`.
2. **After** run 1 (the win): the host saves in the game again once back in control, and exports `gym1-after.sav` the same way.
3. On the Mac, the agent loads each save in the dev build, turns it into `gym1-before.state` / `gym1-after.state`, diffs them in the probe and, if they match the recipe, marks `gym-1` verified (`docs/research/gym-recipes.md`). Until then the guest sees the gym 1 badge as waiting.

Each run after the first starts from the host's `gym1-before.sav`: Menu → **Import save…**, then talk to the leader again. Losing (run 2) or calling a battle off (runs 3 and 4) leaves the host's save as it was, so this also works without importing.

1. **Win together.** The host talks to the leader.
   - Expected: the host's game pauses with "Waiting for {partner}… Fight alone"; the guest sees "{host} wants to fight Mirskle together." with Join and Not now.
   - The guest taps Join: "Finishing what you're doing…", then "Pick up to N. One healthy Pokémon stays home." The guest picks, then taps Go.
   - Expected: both phones show the same battle. The banner says "Your turn" on the phone whose Pokémon is choosing and "Waiting for {partner}…" on the other, and "Items come from {host}'s bag" on both. When the guest's Pokémon faints, only the guest sees "Choose who goes in".
   - Win the battle. Expected: "Won together!" on both; the host gets the badge from its own script; the guest is back where it was, its Pokémon with their new EXP and levels (by the guest's own level cap), and the gym 1 badge arrives through shared progress. A guest Pokémon that reached its evolution level evolves. Save on both; reload both: all of it stays.
2. **A loss.** Repeat from the host's `gym1-before.sav` and lose.
   - Expected: the host whites out as usual; the guest's picked Pokémon come home fainted, the guest stays where it was, and its Pokémon left home are still healthy. "Lost. Your Pokémon are home." on the guest.
3. **A disconnect past the grace period.** Start a battle, then turn off the guest phone's Wi-Fi and mobile data.
   - Expected: the host shows "{partner} disconnected — waiting (N s)…" counting down from about 25. At 0: "{partner} left the battle. Your game is back to just before it." on the host, whose game goes back to the start of the battle, which then goes on as a solo battle without asking again. When the guest's network returns: "You were offline too long, so the battle was called off. Your game is back to just before it.", the guest back where it was.
   - Known gap: a shorter drop (under 25 s) also ends the battle for now, with a desync or "skipped frame", instead of resuming. Both games still go back to before it. Resuming is in the backlog. Menu → Backups on the guest lists "Before a co-op battle". No badge on either side.
4. **A forced mismatch.** Dev build only, through the `play-dev` route ([remote-play.md](remote-play.md)): both phones open `https://play-dev.lballard.com`, the guest with `?corruptChecksumAt=120`; start a battle.
   - Expected: both phones stop near frame 120 with the called-off message and are back before the battle; the server's `battles` row says FAILED.

| Check                          | Result |
| ------------------------------ | ------ |
| 1. Win together                |        |
| 2. A loss                      |        |
| 3. A disconnect past the grace |        |
| 4. A forced mismatch           |        |
