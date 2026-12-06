# Playing with someone on another network (Cloudflare Tunnel)

How to play co-op with a partner who isn't on your Wi-Fi, before there is a hosted server.

Your Mac runs the game server. A Cloudflare Tunnel named `unbound-together-dev` gives it a stable HTTPS address:

**https://play.lballard.com**

- Your partner opens that address in iPhone Safari. They don't need Tailscale, a VPN or a Cloudflare account.
- Cloudflare Access guards the address with an email one-time PIN. Only approved email addresses get in.
- No inbound port is opened on your router: `cloudflared` makes an outbound connection from your Mac to Cloudflare.

**What works this way:**

- an invite-code room;
- seeing each other move;
- each player on their own save;
- co-op gym battles (Phase 4 slice 1). Check them with the "Co-op gym battle" list in [iphone.md](iphone.md).

**What doesn't yet:**

- **The shared gym badge on a production build:** a won co-op gym battle records the gym event, but production builds apply a gym's recipe only once it is verified ([gym-recipes.md](../research/gym-recipes.md)). Until then the partner's phone shows the badge as waiting and changes nothing.

**Limits:**

- The game only works while your Mac is awake and running both the server and the tunnel.
- ROMs and saves never pass through the server: each player loads their own files on their own phone.
- Only the email addresses in the Cloudflare Access policy can open the game.

## What each player needs

- **You (host):**
  - a Mac with this repo, Docker, Node/pnpm and Go (see the README);
  - a Cloudflare account with `lballard.com` as an active zone;
  - `cloudflared` on the Mac.
- **Your partner:** an iPhone with Safari, and an email address you have approved.
- **Each player, their own copy of the game,** either:
  - Pokémon FireRed (USA) 1.0 plus the Unbound 2.1.1.1 patch;
  - or an already-patched Unbound 2.1.1.1.

  The app checks the files when they are loaded. This project never shares ROMs.

## One-time setup

### 1. Cloudflare DNS

1. Sign in at <https://dash.cloudflare.com/>.
2. Add `lballard.com` if it isn't already an active zone.
3. Before changing nameservers, check that the domain's existing website and email records were copied into Cloudflare.
4. If needed, change the registrar's nameservers to the two Cloudflare gives you.
5. Wait until Cloudflare shows the domain as active.

### 2. cloudflared

```sh
brew install cloudflared
cloudflared --version
```

### 3. The tunnel

1. Cloudflare dashboard → Networking → Tunnels → **Create a tunnel**.
2. Choose `cloudflared` as the connector type, and name it `unbound-together-dev`.
3. Choose macOS. The page shows an install command that contains the tunnel token.

**Don't run the `cloudflared service install` command it shows.** That installs the connector as a service that starts at every boot, so the address would stay connected whenever the Mac is on. Keep the tunnel to the sessions when you play: copy only the token (the long string after `install`), and store it in the macOS Keychain:

```sh
security add-generic-password -a "$USER" -s unbound-together-dev-tunnel -w
# paste the token at the prompt; it isn't echoed or kept in your shell history
```

The token is a password for the tunnel: never commit it, paste it into a chat, or put it in a `.env` file or a script in this repo.

This is a remotely managed tunnel: Cloudflare keeps its configuration and the Mac only runs the connector.

### 4. The published route

Open the `unbound-together-dev` tunnel → **Published application routes** → add:

| Setting      | Value                   |
| ------------ | ----------------------- |
| Subdomain    | `play`                  |
| Domain       | `lballard.com`          |
| Service type | HTTP                    |
| URL          | `http://localhost:8080` |

Cloudflare creates the DNS record for `play.lballard.com`. HTTPS ends at Cloudflare, which forwards traffic to the Go server through the tunnel. The page is served over HTTPS, so the game gets the secure context and cross-origin isolation it needs; the server's isolation headers pass through Cloudflare unchanged.

**Optional, for dev-only checks on a phone** (`/dev/bench`, the forced-mismatch battle check): a second route, subdomain `play-dev`, URL `http://localhost:5173`, to the Vite dev server. It only answers while you run `pnpm --filter web dev` with `UT_DEV_HOST=play-dev.lballard.com`. Even through the tunnel, the dev server's `/__dev/*` routes refuse every request that isn't from a browser on the Mac itself, so your ROM and fixtures never leave it.

### 5. Cloudflare Access

Access is what keeps strangers out. The address is public in DNS, and an invite code alone is not enough protection for a development server.

1. Zero Trust → Access → Applications → **Add an application** → **Self-hosted**.
2. Hostname: `play.lballard.com`. If you added the optional route, add `play-dev.lballard.com` to the same application.
3. Add an **Allow** policy with **Emails**: yours and your partner's.
4. Login methods: **One-time PIN**.
5. Save.

Access denies everyone who doesn't match an Allow policy. Your partner enters their approved email and receives a PIN; they don't need a Cloudflare account. The PIN email can take a few minutes to arrive the first time; check spam, then wait before asking for another.

Before sharing the address, test it twice: once with an approved email, and once with an email that isn't on the list (it must be refused).

## Each time you play

From the repo root on your Mac:

```sh
git pull && pnpm install && pnpm build       # build the branch you are testing
docker compose up -d db                       # Postgres; rooms and players are kept between sessions
caffeinate -dims &                            # keep the Mac awake while you play; `kill %1` afterwards

cd apps/server
DATABASE_URL='postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable' \
  PORT=8080 WEB_DIR=../web/build \
  WS_ORIGINS='play.lballard.com' \
  go run ./cmd/server
```

In a second terminal, start the tunnel with the token from the Keychain. Passing it as `TUNNEL_TOKEN` keeps it out of the process list and your shell history:

```sh
TUNNEL_TOKEN="$(security find-generic-password -s unbound-together-dev-tunnel -w)" cloudflared tunnel run
```

The tunnel shows as **Healthy** in the dashboard once it is connected. Then:

1. Both players open Safari at `https://play.lballard.com` and sign in to Access with their email and PIN.
2. Each player loads their own ROM, and their save if they have one.
3. One player creates a room and reads out the invite code; the other joins with it.
4. Optional: Share → **Add to Home Screen** for full screen. The Home Screen app keeps its own storage, separate from Safari: it signs in to Access again and loads its own ROM and save.

When you're done:

- Ctrl-C `cloudflared`;
- Ctrl-C the server;
- `kill %1` to stop `caffeinate`.

The route, the DNS record and the Access application stay in Cloudflare for next time.

## Notes

- **`WS_ORIGINS`** is the address's host name, without `https://`. The server accepts the game's live connection (`/ws`) from pages on that host.
- **Access and `/ws`:** after signing in, the browser holds an Access cookie for `play.lballard.com` and sends it with the `/ws` upgrade, so the live connection goes through Access like the page. When the Access session expires (24 hours by default), reconnecting fails until the page is reloaded and the player signs in again.
- **Port 8080 is open on your network:** the server listens on all of the Mac's network interfaces, without HTTPS, and there is no setting yet to bind it to `127.0.0.1` only. People on your Wi-Fi could reach it at `http://<mac-ip>:8080`, bypassing Access (the game itself won't run there, without HTTPS). macOS may ask whether to allow incoming connections: decline. A loopback-only option is in the backlog.
- **Postgres stays local.** Never route its port through the tunnel.
- **Leave `UT_DEV_EVENTS` and `UT_DEV_ANY_TRAINER` unset.** They turn on dev-only behaviour.

## If something goes wrong

| Symptom                                                         | Check                                                                                                                                                        |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Page doesn't load                                               | The Mac is awake; the server and `cloudflared` are both running; the tunnel is Healthy in the dashboard                                                      |
| Cloudflare shows a 502 error page                               | The tunnel is up but can't reach the server: is it running on port 8080, and does the route's URL say `http://localhost:8080`?                               |
| Access refuses your partner                                     | Their exact email is in the Allow policy, and One-time PIN is a login method of the application                                                              |
| Page loads but the emulator says it isn't supported or isolated | Open `https://play.lballard.com`, not an IP address. If it still fails, turn off Rocket Loader for the zone (Speed settings): it rewrites the page's scripts |
| "Reconnecting…" that never clears                               | Reload the page (the Access session may have expired). Otherwise the server log shows a rejected `/ws`: check `WS_ORIGINS` is `play.lballard.com`            |
| Partner not visible                                             | You're both in the same room (same code) and on the same map. The partner is hidden during menus, conversations and battles by design                        |
| Everything stops when you step away                             | The Mac slept: keep `caffeinate` running and the lid open (or on power with an external display)                                                             |

## What to record

Use the pending rows in [iphone.md](iphone.md): the two-device checks for Phase 2B and Phase 3, smooth movement, night tint, hiding, and the co-op gym battle list. With each, note:

- where each player was (Wi-Fi or cellular);
- that Access let both of you in and refused an unlisted email;
- whether the live connection stayed up, and how it recovered after a drop;
- how laggy it felt. Remote latency is new information for the battles.

## References

- Cloudflare Tunnel: <https://developers.cloudflare.com/tunnel/>
- Getting started with a tunnel: <https://developers.cloudflare.com/tunnel/get-started/>
- Access applications: <https://developers.cloudflare.com/cloudflare-one/access-controls/applications/>
- One-time PIN: <https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/>
- WebSockets through Cloudflare: <https://developers.cloudflare.com/network/websockets/>
