# Playing with someone on another network (Tailscale)

How to play overworld co-op with a partner who isn't on your Wi-Fi, before there is a hosted server. Your Mac runs the server, and [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) gives it an HTTPS address that only you and your partner can reach. Nothing is put on the public internet.

**What works this way (2026-12-04):**

- an invite-code room;
- seeing each other move;
- each player on their own save.

**What doesn't yet:**

- **Shared gym wins:** a gym event comes from a server-coordinated battle, which is Phase 4.
- **Co-op battles over a network:** they need the battle relay, also Phase 4.

**Limits:**

- The game only works while your Mac is awake and running the server.
- ROMs and saves never pass through it: each player loads their own files on their own phone.

## What each player needs

- **You (host):** a Mac with this repo, Docker, Node/pnpm and Go (see the README).
- **You and your partner:** an iPhone with Safari, and a free Tailscale account (sign in with Apple, Google, etc.).
- **Each player, their own copy of the game,** either:
  - Pokémon FireRed (USA) 1.0 plus the Unbound 2.1.1.1 patch;
  - or an already-patched Unbound 2.1.1.1.
    The app checks the files when they are loaded. This project never shares ROMs.

## One-time setup

### 1. Tailscale on your Mac

1. Install Tailscale from <https://tailscale.com/download> and sign in.
2. Enable the command line: Tailscale menu-bar icon → Settings → **Install CLI**.
   - With the standalone app, the CLI is also at `/Applications/Tailscale.app/Contents/MacOS/Tailscale`.
3. In the [admin console](https://login.tailscale.com/admin/dns), under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**. Serve needs both. If they are off, the first `tailscale serve` explains how to enable them.
4. Note your Mac's name: the first line of `tailscale status`, or the Machines page.
   - Your HTTPS address will be `https://<mac-name>.<tailnet-name>.ts.net`.
   - The tailnet name is shown under DNS in the admin console.

### 2. Share your Mac with your partner

1. Have your partner install **Tailscale** from the App Store and sign in with their own account. It's free.
2. In the [Machines page](https://login.tailscale.com/admin/machines), open your Mac's **⋯** menu → **Share**, and send your partner the invite (email or link).
3. Your partner accepts it on their phone. Your Mac now shows up in their Tailscale app.

Sharing gives your partner this one machine only, not the rest of your network. It is quarantined, so your Mac can't reach their devices. See [Tailscale: sharing](https://tailscale.com/docs/features/sharing).

> **Not yet tried with this app:** does the `ts.net` HTTPS address from step 4 open for a partner who reaches your Mac through a **share**? If it doesn't load for them, invite them to your tailnet as a user instead: admin console → Users → Invite. That makes them a member of your tailnet, with access to your other devices under the default policy. Record which one worked in this file.

### 3. Your partner's phone

1. Turn Tailscale on (the VPN toggle in the app).
2. Open Safari at `https://<mac-name>.<tailnet-name>.ts.net`.
3. Optional: Share → **Add to Home Screen** for full screen.
4. Load their own ROM in the app, and their save if they have one. Their save stays on their phone, like yours.

## Each time you play

From the repo root on your Mac:

```sh
git pull && pnpm install && pnpm build       # build what's on main
docker compose up -d db                       # Postgres; rooms and players are kept between sessions
caffeinate -dims &                            # keep the Mac awake while you play; `kill %1` afterwards

cd apps/server
DATABASE_URL='postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable' \
  PORT=8080 WEB_DIR=../web/build \
  WS_ORIGINS='<mac-name>.<tailnet-name>.ts.net' \
  go run ./cmd/server
```

In a second terminal:

```sh
tailscale serve --bg 8080      # HTTPS on your ts.net name → the server on port 8080
tailscale serve status         # shows the address being served
```

Then:

1. Both phones: Tailscale on, open the `ts.net` address in Safari.
2. One player creates a room in the app and reads out the invite code; the other joins with it.
3. When you're done:
   - `tailscale serve --https=443 off` (with `--bg`, Serve otherwise starts again after a reboot);
   - Ctrl-C the server;
   - `kill %1` to stop `caffeinate`.

**Notes:**

- **`WS_ORIGINS`** lets the game's live connection (`/ws`) through Tailscale's proxy. Without it, the server may reject the connection from the `ts.net` page. Leave out `https://`: it is the host name only.
- **Leave `UT_DEV_EVENTS` unset.** It turns on the dev-only event endpoint.
- **Unprotected port:** the server listens on port 8080 on all of the Mac's network interfaces, without HTTPS. Only the `ts.net` address gives the game the secure context it needs, so use that; macOS may ask whether to allow incoming connections, and you can decline.

## If something goes wrong

| Symptom                                                         | Check                                                                                                                                 |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Page doesn't load on the partner's phone                        | Tailscale is on in their app; your Mac appears in it; `tailscale serve status` on the Mac; the server is still running                |
| Page loads but the emulator says it isn't supported or isolated | You opened an `http://` or IP address. Use the `https://…ts.net` address                                                              |
| "Reconnecting…" that never clears                               | The server log shows a rejected `/ws`: check `WS_ORIGINS` matches the address in Safari exactly                                       |
| Partner not visible                                             | You're both in the same room (same code) and on the same map. The partner is hidden during menus, conversations and battles by design |
| Everything stops when you step away                             | The Mac slept: keep `caffeinate` running and the lid open (or on power with an external display)                                      |

## What to record

Use the pending rows in [iphone.md](iphone.md): the two-device checks for Phase 2B and Phase 3, smooth movement, night tint and hiding. Note that they were done over Tailscale and where each player was (Wi-Fi or cellular). Remote latency is new information for Phase 4's battles.
