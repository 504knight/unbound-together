# System Design (proposed, pending approval)

Status: **proposal**. Items marked ⚖ need the owner's approval (collected in `implementation-roadmap.md` § Decisions).

## 1. Shape

```
┌──────────────────────── iPhone Safari / PWA ────────────────────────┐
│ SvelteKit SPA (static)                                              │
│  ├─ ui/            lobby, touch controls, battle prompts, campaign  │
│  ├─ net/           WebSocket client, reconnect, protobuf codec      │
│  ├─ emulator/      EmulatorCore interface + mgba-wasm adapter       │
│  ├─ game/unbound/  ROM profile, readers/writers, recipes, battle    │
│  ├─ coop/          presence, lockstep battle driver, campaign apply │
│  └─ storage/       IndexedDB: ROM (local only), saves, backups      │
│ mGBA WASM (pthreads; needs COOP/COEP)                               │
└──────────────────────────────┬──────────────────────────────────────┘
                               │ WSS, binary protobuf frames
┌──────────────────────────────▼──────────────────────────────────────┐
│ Go service (one binary)                                             │
│  ├─ static file server (sets COOP/COEP/CSP headers)                 │
│  ├─ ws gateway: hello/auth/resume, heartbeats, rate limits          │
│  ├─ rooms: membership, presence fan-out (in-memory)                 │
│  ├─ battles: state machine, input relay, checkpoints                │
│  └─ campaign: event log, projections, acks                          │
└──────────────────────────────┬──────────────────────────────────────┘
                         PostgreSQL
```

There is one Go process and one Postgres instance, and no Redis or queue. Presence and battle input relay are in-memory. Only durable facts are written to Postgres: users, rooms, campaign events, battle records, and save metadata.

## 2. Repository layout (trimmed from the proposal)

```
apps/web/             SvelteKit SPA + PWA (adapter-static)
apps/server/          Go service
packages/protocol/    *.proto + buf config; generates Go and TS (protobuf-es)
third_party/mgba-wasm/  git submodule pinned to thenick775/mgba feature/wasm + patches/ (MPL-2.0)
docs/                 research, architecture, protocol, decisions (ADRs), reverse-engineering
scripts/              build-wasm.sh, gen-proto.sh, rom-hash.ts
```

**Changed from the proposal:** no separate `shared-types`, `emulator`, `emulator-mgba`, `game-adapter`, or `game-adapter-unbound` packages yet. They each have exactly one consumer (`apps/web`), so they start as folders under `apps/web/src/lib/` with hard import boundaries (ESLint `no-restricted-imports`). We extract them into packages when a second consumer appears. `packages/protocol` *is* shared (Go + TS), so it is a package from day one.

## 3. Emulator layer

Adjusted from the proposed interface to match what the WASM core actually provides and what lockstep needs:

```ts
export interface EmulatorCore {
  init(canvas: HTMLCanvasElement): Promise<void>;
  loadRom(rom: Uint8Array): Promise<void>;          // bytes never leave the device
  loadSave(save: Uint8Array): Promise<void>;
  exportSave(): Uint8Array;                          // battery save (.sav)
  saveState(): Uint8Array;                           // full snapshot (lockstep checkpoints)
  loadState(state: Uint8Array): void;

  mode(m: 'free' | 'stepped'): void;                 // free = core's own 60 Hz loop
  setKeys(mask: number): void;                       // free mode
  stepFrame(mask: number): void;                     // stepped mode: run exactly one frame
  frameCount(): number;

  read(addr: number, len: number): Uint8Array;       // synchronous; GBA bus address
  write(addr: number, bytes: Uint8Array): void;      // only via game/ writers

  onFrame(cb: (frame: number) => void): () => void;  // after each frame
  pause(): void; resume(): void;
  setRtc(source: 'wallclock' | { fixedEpochMs: number }): void; // determinism in battles
  dispose(): void;
}
```

`getFrame()` was dropped because the core renders straight to the canvas via WebGL2, so pixel readback is unnecessary.
The functions `read`, `write`, `stepFrame`, `saveState` (to buffer), and `setRtc` are **our patch set** on the WASM fork (see audit §3).

## 4. Game adapter (Unbound)

```ts
interface RomProfile {
  id: 'unbound-2.1.1.1-en';
  sha1: 'b4776b82a4c7915d0fadeaa27e013523f99dfd94';
  baseSha1: '41cb23d8dccc8ebd7c649cd8fbb58eeace6e2fdc';
  symbols: Record<SymbolName, { addr: number; size: number; status: 'candidate' | 'verified'; evidence: string }>;
}
```

- The code refuses to *write* through any symbol whose status is not `verified`. Reads of `candidate` symbols are allowed only in dev/probe builds.
- Readers: `PlayerState` (map, x, y, facing, movement mode), `Party` (raw slot bytes + parsed species/level/HP for UI), `BattleState` (type flags, active battler, outcome), `ScriptIdle` (safe-to-apply check).
- Writers: party slot write-back (by personality+OTID), recipe application, battle hook writes.
- `ProgressionRecipe { id, kind: 'badge'|'boss'|'milestone', detect: Predicate, apply: Op[], marker: FlagOrVar }`, empirically derived (feasibility §5).

## 5. Backend

- Go 1.22+, `github.com/coder/websocket`, `pgx`, `log/slog` JSON logs, config from env.
- **Auth (v1 private beta) ⚖:** the user picks a display name and the server issues a random 256-bit session token (stored hashed). Rooms are joined by invite code or link. No passwords. Upgrade later to passkeys or Google if needed. Every message is authorized against room membership on the server.
- **Rooms:** exactly 2 members per co-op room in v1. Room ↔ shared campaign is 1:1.
- **Resume:** each connection gets `session_id` + `resume_token`. Within a 2-minute grace period a reconnecting client sends `SESSION_RESUME{last_seq}` and gets missed reliable messages replayed from a per-session ring buffer. Campaign catch-up is always available via `CAMPAIGN_SYNC{since_version}`.

## 6. Protocol (v1 sketch; full spec goes in `docs/protocol/` in Phase 2)

Envelope: `{ protocol_version, seq, ack, sent_at_ms, oneof payload }`. Binary protobuf over WSS. The server rejects a mismatched major version in `HELLO`.

| Group | Messages | Delivery |
|---|---|---|
| Session | `Hello/HelloAck`, `Auth`, `SessionResume/ResumeAck`, `Ping/Pong`, `Error` | reliable |
| Room | `RoomCreate`, `RoomJoin`, `RoomLeave`, `RoomState`, `MemberPresence` | reliable |
| Overworld | `PlayerStateUpdate{map, x, y, facing, movement, frame, sprite?}` (client sends on change, ≤10 Hz). `sprite` is the frame's ROM address plus the player's 16 colours (ADR 0003); the receiver validates it and reads the pixels from its own ROM | latest-wins, droppable |
| Battle | `BattleRequest`, `BattleAccept/Decline`, `BattlePrepare{party_slots}`, `BattleStart{state_blob, rng, input_delay}`, `BattleInput{frame, keys}` (batched), `BattleChecksum{frame, hash}`, `BattleResult{outcome, slots}`, `BattleAbort{reason}` | reliable, ordered |
| Campaign | `CampaignEvent` (server → clients), `CampaignSync{since}`, `CampaignAck{version}` | reliable |

Rate limits are per connection and per message type: token bucket, ~20 msg/s presence, 240 msg/s battle inputs, 5 msg/s everything else.

## 7. Battle state machine (server-owned)

```
REQUESTED ──accept──▶ ACCEPTED ──both parties sent──▶ PREPARING ──host BattleStart──▶ ACTIVE
    │decline/timeout      │cancel                         │fail/timeout                 │
    ▼                     ▼                               ▼                             ├─ both results agree ─▶ RESOLVING ─▶ COMPLETED
 CANCELLED             CANCELLED                        FAILED                          ├─ checksum mismatch ─▶ FAILED
                                                                                        └─ peer gone > grace ─▶ DISCONNECTED
```

- Both clients report `BattleResult` independently. They ran the same deterministic simulation, so the server **requires the two reports to match** (outcome + hash of slot bytes). That match is our outcome validation. A mismatch means `FAILED`, and nothing is applied.
- `COMPLETED` triggers campaign events (`BOSS_DEFEATED`, `BADGE_EARNED`) generated **by the server** from the battle's trainer ID mapping, never from client claims.
- The guest writes back its own mons only after `COMPLETED` arrives. The host never writes guest data, and the guest never writes host data.

## 8. Campaign model

```sql
users(id, display_name, created_at)
sessions(token_hash, user_id, expires_at)
rooms(id, invite_code, campaign_id, created_by, created_at)
room_members(room_id, user_id, role, joined_at)
campaigns(id, rom_profile_id, version, created_at)
campaign_events(campaign_id, version, event_id UNIQUE, type, payload jsonb, source_battle_id, created_at,
                PRIMARY KEY(campaign_id, version))
campaign_acks(campaign_id, user_id, applied_version, updated_at)
battles(id, room_id, trainer_id, host_user_id, guest_user_id, state, outcome, created_at, ended_at)
save_metadata(user_id, campaign_id, save_hash, play_time, badges_mask, updated_at)   -- metadata only
```

- Idempotency: `event_id` is UNIQUE (derived deterministically, e.g. `boss:<trainerId>`). A duplicate insert is a no-op and returns the existing version.
- Versioning: `campaigns.version` increments in the same transaction as the event insert.
- Catch-up: on connect the client sends its last applied version, and the server streams `version > n`. The client applies recipes at a safe point, then `CampaignAck`.
- Players progressing at different times works naturally: events persist, and acks are per user.
- **As built in Phase 3** (`apps/server/internal/db/migrations/0001_init.sql`):
  - `event_id` is unique per campaign (`UNIQUE(campaign_id, event_id)`), not globally: the same gym is a separate event in each room's campaign.
  - Events carry a `recipe_id` instead of `type`/`payload`; the recipe says what to write.
  - The client does not send its version on connect. The server keeps each player's ack and sends `CampaignStatus{head, acked}` plus every event after `acked`.
  - Not built yet: `sessions` (still in memory) and `save_metadata`.
- **As built in Phase 4 slice 1** (`0002_battles.sql`): `battles(id, room_id, trainer_id, gym, host_user_id, guest_user_id, state, outcome, reason, created_at, ended_at)`. `state` holds the `BattleState` name; `gym` and `reason` are added; inputs, checksums and the start state stay in memory (`internal/battle`). `room_members` has no `role`, and `rooms`/`campaigns` carry `rom_sha1` instead of `rom_profile_id`.

## 9. Saves

- Local-first: ROM and saves are stored in IndexedDB (OPFS where available). The ROM never leaves the device.
- Auto-backup ring: last N in-game saves, plus a snapshot before every co-op battle and every recipe application.
- `.sav` import/export is mandatory UX on iOS because of storage eviction.
- Cloud backup is out of scope for v1 ⚖.

## 10. Hosting

- **Ship one Docker image; no Terraform.** A multi-stage `Dockerfile` builds the SPA with Node, builds the Go binary, and copies both into a small distroless runtime image. `docker-compose.yml` runs it locally (Postgres gets added in Phase 3, when the campaign layer first needs it).
- Deploy the same image to any single-container host (a small VPS with Docker, or Fly.io/Render/Railway) plus managed Postgres. Terraform/IaC only becomes worth it if we outgrow one host and one database.
- HTTPS is required: `SharedArrayBuffer` needs a secure context. `localhost` qualifies, but an iPhone hitting a LAN IP over plain HTTP does not, so on-device testing needs a local HTTPS cert (mkcert) or an HTTPS tunnel.
- The Go binary serves the SPA with `COOP: same-origin`, `COEP: require-corp`, and a CSP. One VM/container plus managed Postgres. No CDN until needed, because cross-origin assets would require CORP headers anyway.
- **Not Vercel-style serverless:** long-lived WebSockets and in-memory battle relay fit a single stateful process better.
