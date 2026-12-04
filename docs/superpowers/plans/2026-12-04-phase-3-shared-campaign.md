# Phase 3: Saves + Shared Campaign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the campaign records progress, such as a gym badge, the other player's game receives it too. It arrives at a safe moment, with a backup first, and reaches every player even if they were offline when it happened.

**Architecture:**
- **Server.** Postgres becomes the durable store for users (persistent device identity), rooms and their membership, and a per-room campaign event log with per-user acks. Sessions, resume and presence stay in memory as in Plan B.
  - Events are idempotent: `event_id` is unique per campaign. They are versioned in the same transaction as the insert.
  - When a member connects or joins, the server pushes `CampaignStatus` and every event after that member's ack.
  - Events are created **only inside the server**. In this phase a dev-only HTTP emitter calls the server's internal emit function; Phase 4 battle outcomes will call the same function.
- **Client.**
  - A verified flag/var reader-writer and a safe-point check, both from emulator memory.
  - Gym recipes derived by static analysis of the player's own ROM, verified with before/after save states where available.
  - A `CampaignApplier` that applies events in order at a safe point, backs up first, and acks only after the next in-game save.

**Tech Stack:** Go 1.26, `github.com/jackc/pgx/v5` (pgxpool), Postgres 17 via `docker compose`, embedded SQL migrations; protobuf v1 additions (buf, as in Plan B); SvelteKit + TS, Vitest; REA/Ghidra for the ROM script search.

**Spec:**
- `docs/architecture/implementation-roadmap.md`, Phase 3: "Postgres schema, campaign event log, idempotent events, acks, catch-up sync, recipe engine with safe-point application, gym recipes (8 badges) derived and tested from save fixtures. Tests: duplicate events, version ordering, offline catch-up."
- `docs/architecture/system-design.md`: §4 Game adapter, §5 Backend, §8 Campaign model, §9 Saves, §10 Hosting.
- `docs/research/technical-feasibility.md` §5 Shared campaign progression.

## Global Constraints

- **Trust:** "Never trust client-submitted campaign progression." "Progression events originate from validated battle outcomes (server-coordinated battle → server emits `BOSS_DEFEATED`), never from a client claiming it set a flag."
  - No client message can create an event.
  - A client's `CampaignAck` only moves that user's own ack, never past the campaign head and never backwards.
- **Saves:** "Do not allow one client to overwrite another player's save." Each player's client writes only its own emulator's memory, and only the ops of a known recipe.
- **Assets:** "Do not distribute Pokémon Unbound ROMs. Do not bundle copyrighted game assets." Recipe data is numbers (flag and var IDs) found in the player's own ROM, never ROM bytes.
- **Addresses:** "Do not claim a memory address … is confirmed unless you have evidence." The code refuses to *write* through any layout or recipe whose status is not `verified`. A DEV-only override (`?recipes=candidate`) exists for testing.
- **Applying:** "only when the player is idle in the overworld (no script running, not in battle/menu)… backup before apply… Recipes are idempotent."
- **Idempotency:** "`event_id` is UNIQUE (derived deterministically, e.g. `boss:<trainerId>`). A duplicate insert is a no-op and returns the existing version. `campaigns.version` increments in the same transaction as the event insert."
- **Hosting:** one Docker image, no Terraform; `docker-compose.yml` gains Postgres. The server needs `DATABASE_URL`.
- **Repo practice:** TDD for logic; feature branch `feat/phase3-campaign`; small commits; push and open a PR at the end.

## Review Focus

1. **Duplicate event.** The emitter fires twice for the same win, for example a retry. The second call returns the first event's version. Nothing is broadcast twice and the version does not move. (Task 4 and Task 5 tests.)
2. **A player is offline while the partner progresses** and comes back days later, after a server restart. Their reload restores the room automatically, the missed events arrive in version order, and each is applied once. (Task 3 restart test, Task 5 catch-up test, Task 8 order test.)
3. **An event arrives mid-script, in a menu, in battle, or while saving.** Nothing is written until a safe point. If the game leaves the safe point during the async backup, the write waits. (Task 8 tests.)
4. **The player already has the badge,** or reloads without saving, so the event is delivered again. With the marker already set there are no writes and no backup, and the ack still follows the next save. If the marker is not set, it is re-applied. (Task 8 tests.)
5. **An unknown or unverified recipe reaches a player.** It blocks at that version with a visible message. Nothing is written, later events wait, and no ack passes it. (Task 8 test.)

## Decisions this plan makes (owner: confirm or change at review)

- **Owner-chosen (2026-12-04):**
  - a dev-only emitter is the event source until Phase 4;
  - recipes come from static RE, with fixtures verifying the gyms the owner can reach;
  - identity is a persistent device token;
  - the partner sprite is a separate small plan after Phase 3.
- **`event_id` is unique per campaign,** not globally: every campaign can win gym 1. Event IDs are `gym:<n>`.
- **Sessions stay in memory.** Only users, rooms, campaigns, events and acks are durable. The `sessions`, `battles` and `save_metadata` tables from §8 wait for the phases that need them.
- **One live session per user.** A second tab or device with the same user token takes over, and the older connection is closed with "Opened elsewhere".
- **The campaign belongs to the room.** Someone who later joins a room with free space inherits its campaign and catches up on its events.
- **Acks follow the in-game save.** A player who quits without saving gets the event again next time. Re-applying is idempotent.
- **No item rewards in Phase 3.** TM gifts need a verified bag layout (Unbound's bag is not vanilla). Recipes record the item they skip, so a later plan can add `giveItem`.

## Owner prerequisites

- Docker Desktop, already used.
- The number of badges in the save behind `overworld.state`, for the probe check in Task 6.
- **Optional:** a save state just before and just after the first gym you can reach (`gym1-before.state`, `gym1-after.state` in `~/.unbound-fixtures/`). Without these every recipe stays `candidate`, and only DEV builds can apply them.
- A second device for the Task 10 check.

## File structure

- `docker-compose.yml` (modify): `db` service.
- `apps/server/internal/db/` (create): pool, embedded migrations, `dbtest` helper.
- `apps/server/internal/users/` (create): persistent identity.
- `apps/server/internal/room/` (modify): Postgres-backed, keyed by user.
- `apps/server/internal/campaign/` (create): event log and acks.
- `apps/server/internal/gateway/` (modify): identity, room restore, campaign push, acks, emit.
- `apps/server/internal/devapi/` (create): dev-only emitter.
- `packages/protocol/proto/unbound/v1/{session,room,campaign,envelope}.proto` (modify/create).
- `apps/web/src/lib/game/{flags,safe-point}.ts` (create).
- `apps/web/src/lib/campaign/{recipes,applier,diff}.ts` (create).
- `apps/web/src/lib/net/client.ts`, `lib/coop/room.svelte.ts`, `lib/ui/CampaignPanel.svelte`, `routes/+page.svelte`, the probe page (modify/create).
- `docs/research/gym-recipes.md` and `docs/protocol/v1.md` (create/modify).

---

### Task 1: Postgres foundation

**Files:**
- Modify: `docker-compose.yml`, `apps/server/go.mod`.
- Create:
  - `apps/server/internal/db/{db.go,migrate.go,migrations/0001_init.sql,migrate_test.go}`
  - `apps/server/internal/db/dbtest/dbtest.go`

**Interfaces:**
```go
func Open(ctx context.Context, url string) (*pgxpool.Pool, error)
func Migrate(ctx context.Context, pool *pgxpool.Pool) error // embedded migrations/*.sql in name order; table schema_migrations(version int primary key, applied_at timestamptz); pg_advisory_lock(7300101) while running
// dbtest
func New(t *testing.T) *pgxpool.Pool // needs UT_TEST_DATABASE_URL (t.Skip with that name if unset); creates schema t_<8 random hex>, search_path set via pool RuntimeParams, runs Migrate, drops the schema in t.Cleanup
```

- **Compose:**
  - `db: postgres:17-alpine`, `127.0.0.1:5433:5432`, `POSTGRES_USER/PASSWORD/DB = ut` (local only), with a named volume.
  - `app` gets `DATABASE_URL=postgres://ut:ut@db:5432/ut?sslmode=disable` and `depends_on: db`.
- **Test URL:** `UT_TEST_DATABASE_URL=postgres://ut:ut@127.0.0.1:5433/ut?sslmode=disable`. Every Go test command in this plan sets it.
- **`0001_init.sql`** creates (ids `uuid default gen_random_uuid()`, `created_at timestamptz default now()`):
  - `users(id, token_hash bytea unique not null, display_name text not null, created_at, last_seen_at)`
  - `campaigns(id, rom_sha1 text not null, version bigint not null default 0, created_at)`
  - `rooms(id, invite_code text unique not null, campaign_id uuid unique not null references campaigns, rom_sha1 text not null, created_by uuid references users, created_at)`
  - `room_members(room_id references rooms on delete cascade, user_id references users, joined_at, primary key(room_id,user_id), unique(user_id))`
  - `campaign_events(campaign_id references campaigns, version bigint, event_id text not null, recipe_id text not null, created_at, primary key(campaign_id,version), unique(campaign_id,event_id))`
  - `campaign_acks(campaign_id, user_id, applied_version bigint not null, updated_at, primary key(campaign_id,user_id))`

- [ ] **Step 1: Failing tests.**
  - `TestMigrateIsIdempotent`: run `Migrate` twice; `schema_migrations` has 1 row.
  - `TestSchemaHasCampaignTables`: insert a campaign and an event; a second event with the same `(campaign_id, event_id)` fails with unique violation `23505`.
- [ ] **Step 2:** `docker compose up -d db`. Then:
  - Without the env var: SKIP.
  - With it: FAIL first, then implement, then PASS.
  - Commit: `feat(server): add Postgres with embedded migrations`.

### Task 2: Persistent identity

**Files:**
- Create: `apps/server/internal/users/{users.go,users_test.go}`.
- Modify:
  - `session.proto`, `room.proto`, regenerate.
  - `internal/session/store.go` (+test).
  - `internal/gateway/gateway.go` (+test).
  - `docs/protocol/v1.md`.

**Interfaces:**
```go
type User struct{ ID, DisplayName string }
func NewStore(pool *pgxpool.Pool) *Store
// token "" or unknown → creates a user with a fresh 256-bit base64url token (only its SHA-256 stored) and returns it in newToken;
// a known token → updates display_name and last_seen_at, newToken "".
func (s *Store) Ensure(ctx context.Context, token, displayName string) (u User, newToken string, err error)
```

- **Protocol:**
  - `Hello.user_token = 4`.
  - `HelloAck.user_id = 4` and `HelloAck.user_token = 5` (set only when new).
  - Rename `Member.session_id` → `user_id` and `MemberPresence.session_id` → `user_id`. The field numbers stay, so the wire format is compatible.
- **Session store:** `session.Store.Create(userID, displayName, romSHA1)`; `Session.UserID`; `ByUser(userID) (*Session, bool)` returns the newest session.
- **Gateway:** Hello → `users.Ensure` → session. A user who already has a live session has the old one removed, and its connection is closed with `StatusPolicyViolation`, "Opened elsewhere".
- [ ] **Step 1: Failing tests.**
  - `Ensure("")` creates a user and returns a token.
  - `Ensure(token)` returns the same ID and the new name.
  - An unknown token makes a new user.
  - Gateway: two Hellos with the same `user_token` give the same `user_id`, and the first connection is closed.
- [ ] **Step 2:** FAIL, then implement, then PASS (`go test -race`). Commit: `feat(server): add persistent player identity`.

### Task 3: Rooms in Postgres

**Files:** Modify `apps/server/internal/room/{rooms.go,rooms_test.go}`, `internal/gateway/gateway.go` (+test).

**Interfaces:**
```go
type Member struct{ UserID, Name, RomSHA1 string }
func New(pool *pgxpool.Pool, now func() time.Time, rand io.Reader) *Rooms
func (r *Rooms) Create(ctx context.Context, m Member) (*Room, error)               // one tx: campaign + room + member; leaves any previous room
func (r *Rooms) Join(ctx context.Context, m Member, code string) (*Room, error)   // ErrNotFound, ErrFull (2 rows in room_members), ErrRomMismatch
func (r *Rooms) Leave(ctx context.Context, userID string) error                   // deletes the membership row; room and campaign remain
func (r *Rooms) Restore(ctx context.Context, m Member) (*Room, bool, error)        // the user's room from memory or DB, member marked online; ErrRomMismatch if the ROM differs
func (r *Rooms) Partner(userID string) (string, bool)
func (r *Rooms) SetOnline(userID string, online bool) []string
func (r *Rooms) StateFor(userID string) (*pb.RoomState, []string, bool)
func (r *Rooms) CampaignFor(userID string) (string, bool)
func (r *Rooms) Sweep()                                                           // evicts from memory only: rooms with no online member for EmptyRoomTTL
```
- `Room` gains `CampaignID`. The gateway keys connections and partners by **user ID**, and after Hello calls `Restore`. A restored room gets `RoomState` sent to both members.
- [ ] **Step 1: Failing tests.** Keep Plan B's room cases (now on Postgres). Add:
  - `TestRestoreAfterRestart`: a new `Rooms` on the same pool restores the user's room with both members.
  - `TestLeaveKeepsCampaign`.
  - Gateway `TestReloadRejoinsRoomAutomatically`: a Hello with an existing `user_token` gets `RoomState` with 2 members and no Join.
  - Gateway `TestServerRestartKeepsRooms`: a new gateway on the same DB gives the same result.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(server): persist rooms and restore them on reconnect`.

### Task 4: Campaign log

**Files:** Create `apps/server/internal/campaign/{log.go,log_test.go}`.

**Interfaces:**
```go
type Event struct{ Version uint64; EventID, RecipeID string }
var KnownRecipes = map[string]bool{"gym-1": true, /* … */ "gym-8": true}
var ErrUnknownRecipe, ErrAckAhead error
func NewLog(pool *pgxpool.Pool) *Log
func (l *Log) Append(ctx context.Context, campaignID, eventID, recipeID string) (e Event, created bool, err error)
func (l *Log) Since(ctx context.Context, campaignID string, after uint64) ([]Event, error) // version order
func (l *Log) Status(ctx context.Context, campaignID, userID string) (head, acked uint64, err error)
func (l *Log) Ack(ctx context.Context, campaignID, userID string, version uint64) error    // ErrAckAhead if > head; a lower version is a no-op
```
- **`Append` runs in one transaction:**
  1. `SELECT version FROM campaigns WHERE id=$1 FOR UPDATE`;
  2. an existing `(campaign_id, event_id)` returns that event with `created=false`;
  3. otherwise `UPDATE … version+1 RETURNING`, then insert.
- [ ] **Step 1: Failing tests** (Review Focus 1):
  - Two appends of `gym:1` give the same version, `created` true then false, and head 1.
  - 20 concurrent appends of distinct IDs give versions 1..20 with no gaps.
  - `Since(0)` comes back in order.
  - `Ack` above head gives `ErrAckAhead`; `Ack(3)` then `Ack(2)` leaves 3.
  - An unknown recipe gives `ErrUnknownRecipe`.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(server): add the campaign event log with acks`.

### Task 5: Campaign protocol, push, acks and the dev emitter

**Files:**
- Create: `packages/protocol/proto/unbound/v1/campaign.proto`, `apps/server/internal/devapi/{devapi.go,devapi_test.go}`.
- Modify: `envelope.proto` (regenerate), `internal/gateway/*`, `cmd/server/main.go`, `docs/protocol/v1.md`.

**Interfaces:**
- **Protocol (envelope fields):**
  - `CampaignStatus{head_version, acked_version}` = 40, S→C reliable.
  - `CampaignEvent{version, event_id, recipe_id}` = 41, S→C reliable.
  - `CampaignAck{applied_version}` = 42, C→S, rate class "other".
- **Gateway:**
  ```go
  // Emit appends and, if created, sends CampaignEvent to every member of the room (online or in the ring).
  func (g *Gateway) Emit(ctx context.Context, roomCode, eventID, recipeID string) (campaign.Event, bool, error)
  ```
  - After `Restore` or `Join`, the gateway pushes `CampaignStatus` and then every event after the member's ack.
  - `CampaignAck` from a user in no room gets `NOT_IN_ROOM`. `ErrAckAhead` gets `BAD_MESSAGE`.
- **devapi:** `Handler(emit func(ctx, code, eventID, recipeID) (campaign.Event, bool, error)) http.Handler`.
  - `POST /dev/campaign/events`, JSON `{"invite_code","event_id","recipe_id"}`, answers `{"version","created"}`.
  - Loopback callers only (else 404). Mounted only when `UT_DEV_EVENTS=1`.
- [ ] **Step 1: Failing tests:**
  - Gateway `TestOfflineMemberCatchesUp` (Review Focus 2): B disconnects beyond grace, `Emit` `gym:1` and `gym:2`, then B says Hello. B receives `CampaignStatus{2,0}` and then events 1 and 2, in order.
  - `TestDuplicateEmitBroadcastsOnce`.
  - `TestAckMovesOnlyOwnAck`: A acks 1; A's status shows acked 1 and B's still 0.
  - `TestAckAheadRejected`.
  - devapi: a non-loopback caller gets 404; an unknown recipe gets 400.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(server): push campaign events and accept acks`.

### Task 6: Flags, vars and the safe point (client, probe-verified)

**Files:**
- Create: `apps/web/src/lib/game/{flags.ts,flags.spec.ts,safe-point.ts,safe-point.spec.ts}`.
- Modify: `symbols.ts`, `checks.ts` (+spec), the probe page, `docs/research/address-verification.md`.

**Interfaces:**
```ts
export const FLAGS_OFFSET = 0x0ee0;     // SaveBlock1.flags (CFRU include/global.h), 288 bytes → flags 0x000–0x8ff
export const VARS_OFFSET = 0x1000;      // SaveBlock1.vars, u16 × 256 → vars 0x4000–0x40ff
export const LAYOUT_STATUS: 'candidate' | 'verified';
export const FLAG_BADGE = (n: number) => 0x81f + n; // FLAG_BADGE01_GET = SYS_FLAGS + 0x20 (CFRU flags.h); unverified for Unbound
export const FLAG_SYS_POKEMON_GET = 0x828;
export function readFlag(read: Read, flag: number): boolean;
export function readVar(read: Read, id: number): number;
export interface WriteOptions { allowCandidate?: boolean } // DEV override only
export function writeFlag(read: Read, write: Write, flag: number, opts?: WriteOptions): void;  // RangeError out of range; Error unless LAYOUT_STATUS === 'verified' or opts.allowCandidate
export function writeVar(read: Read, write: Write, id: number, value: number, opts?: WriteOptions): void;
export function isSafePoint(read: Read): boolean; // gMain.callback2 === CB2_Overworld && sScriptContext2Enabled === 0
```
- Both follow the `gSaveBlock1` pointer on **every** call.
- New candidates:
  - `sScriptContext2Enabled` 0x3000F9C (u8, `BPRE.ld`);
  - code anchor `CB2_Overworld` 0x080565B5 (`BPRE.ld`).
- [ ] **Step 1: Failing tests (fake bus):**
  - Flag 0x828 sits at byte 0x105 bit 0.
  - Var 0x4001 sits at +0x1002 little-endian.
  - `writeFlag` sets one bit only.
  - Out-of-range values throw.
  - Writing a candidate layout throws.
  - `isSafePoint` is true only for overworld CB2 with context 2 disabled.
- [ ] **Step 2:** FAIL, then implement, then PASS.
- [ ] **Step 3: Probe checks** on `overworld.state`:
  - `FLAG_SYS_POKEMON_GET` is set.
  - The number of set badge flags equals the owner's badge count.
  - `isSafePoint` is true when idle.
  - It is false 30 frames after pressing Start (menu).
  - On `host-trainer.state` with Down held, it is false once the trainer's script starts.
  - Record each check in `address-verification.md`. If every check passes, set `LAYOUT_STATUS = 'verified'`. If not, stop and record a ruling: the layout may be relocated in Unbound.
  - Commit: `feat(game): read and write flags and vars, detect safe points`.

### Task 7: Gym recipes from the ROM (research)

**Files:**
- Create:
  - `docs/research/gym-recipes.md`
  - `apps/web/src/lib/campaign/{recipes.ts,recipes.spec.ts,diff.ts,diff.spec.ts}`
- Modify: the probe page.

**Interfaces:**
```ts
export type Op = { op: 'setFlag'; flag: number } | { op: 'setVar'; id: number; value: number };
export interface Recipe { id: string; label: string; marker: number; ops: Op[]; status: 'candidate' | 'verified'; evidence: string; skipped: string[] }
export const GYM_RECIPES: ReadonlyMap<string, Recipe>; // ids gym-1 … gym-8, labels "Gym 1 badge" …
export function diffProgress(before: Read, after: Read): { flagsSet: number[]; flagsCleared: number[]; vars: { id: number; before: number; after: number }[] };
```
- [ ] **Step 1: Static search** (REA `search_bytes` on the owner's ROM):
  - Find `setflag` (script opcode `0x29`) for each badge flag: `29 20 08` … `29 27 08`.
  - For each hit, decode the surrounding script:
    - `setflag` / `clearflag` (`0x2A`)
    - `setvar` (`0x16`)
    - the preceding `trainerbattle` (`0x5C`) trainer ID, from which the leader's trainer flag follows
    - item gifts
  - Write one table per gym in `gym-recipes.md`:
    - script offset
    - marker = the badge flag
    - ops
    - skipped items
  - Hits that don't decode cleanly stay "not found". If badge flags are not `0x820+`, follow the evidence and record a ruling.
- [ ] **Step 2: Failing tests.**
  - `recipes.spec`: every recipe's marker is among its own `setFlag` ops; IDs are `gym-1..8`; every recipe is `candidate` until Step 4 has evidence.
  - `diff.spec`: the fake buses give exactly the set and changed flags and vars.
- [ ] **Step 3:** FAIL, then implement, then PASS. Add a probe *Diff states* tool (two fixture names → `diffProgress` table).
- [ ] **Step 4: Owner stop (optional fixtures).**
  - For each gym with `gymN-before/after.state`: the diff must contain the recipe's ops. Extra diff entries are listed and judged in the doc.
  - Then load *before*, apply the recipe (DEV override), and check the trainer card shows the badge (screenshot kept locally, not committed).
  - Matching gyms become `verified`, with the evidence written into the recipe.
  - Commit: `feat(campaign): derive gym recipes from the ROM`.

### Task 8: Campaign applier (client, pure)

**Files:** Create `apps/web/src/lib/campaign/{applier.ts,applier.spec.ts}`; modify `lib/saves/backups.ts` (`BackupReason` adds `'before-recipe'`).

**Interfaces:**
```ts
export interface ApplierDeps {
  read: Read; write: Write; isSafe(): boolean; backup(): Promise<void>;
  sendAck(version: number): void; recipes: ReadonlyMap<string, Recipe>; allowCandidates: boolean;
}
export interface ApplierState { head: number; acked: number; applied: number; blocked: { version: number; label: string; reason: 'unknown-recipe' | 'unverified' } | null }
export class CampaignApplier {
  constructor(deps: ApplierDeps);
  status(s: { head: number; acked: number }): void;
  receive(e: { version: number; eventId: string; recipeId: string }): void;   // duplicates and versions ≤ applied are ignored
  tick(): Promise<'idle' | 'waiting' | 'applied' | 'blocked'>;            // at most one event per call, next version only
  saveWritten(): void;    // acks the highest contiguous applied version whose markers are still set
  readonly state: ApplierState;
}
```
- **Apply sequence:**
  1. The marker is already set → applied, with no backup and no writes.
  2. Otherwise `await backup()`.
  3. Then re-check `isSafe()`. If it is no longer safe, stay waiting with nothing written.
  4. Otherwise write the ops in order.
- [ ] **Step 1: Failing tests** (Review Focus 2–5):
  - Applies in version order even when events are received out of order.
  - Not safe → `waiting`, no writes.
  - Safe during the backup but unsafe after it → no writes.
  - Marker already set → no backup and no writes; ack after `saveWritten`.
  - Unknown recipe → `blocked`; event 3 waits behind blocked event 2.
  - A candidate recipe with `allowCandidates=false` → `blocked: unverified`.
  - No ack before `saveWritten`.
  - `status` with `acked` 2 skips versions 1–2.
- [ ] **Step 2:** FAIL, then implement, then PASS. Commit: `feat(campaign): apply shared progress at safe points`.

### Task 9: Wire it into the app

**Files:**
- Create: `apps/web/src/lib/ui/CampaignPanel.svelte`.
- Modify:
  - `lib/net/client.ts` (+spec)
  - `lib/coop/room.svelte.ts` (+spec)
  - `routes/+page.svelte`
  - `docs/protocol/v1.md`

**Interfaces:**
- **`NetClient`:**
  - Sends `Hello.user_token` from localStorage `ut-user` and stores `HelloAck.user_token` when it is set.
  - `RoomController` compares members with `HelloAck.user_id`.
- **`RoomController`:**
  - Forwards `campaignStatus` and `campaignEvent` to an attached `CampaignApplier` (`attachApplier(a)`).
  - Applier acks go out as `campaignAck`.
- **Page:**
  - Creates the applier when a room exists, with:
    - `backup` = `addBackup(core.exportSave(), 'before-recipe')`;
    - `allowCandidates` = `import.meta.env.DEV && ?recipes=candidate`.
  - Calls `tick()` every 30 frames while playing and `saveWritten()` from `core.onSaveWritten`.
  - Toast on apply: "{label} from your shared campaign was added. Save in the game to keep it."
- **`CampaignPanel`** (menu, under Play together) shows:
  - "Shared progress: {applied} of {head}";
  - the blocked message "{label} is waiting for an app update";
  - "Save in the game to finish" while applied > acked.
- [ ] **Step 1: Failing tests:**
  - `NetClient` sends the stored user token in Hello and stores a new one.
  - `RoomController` forwards campaign messages to the applier and sends its acks.
- [ ] **Step 2:** FAIL, then implement, then PASS; `pnpm check`.
- [ ] **Step 3: Desktop check** (two windows, `docker compose up -d db`, server with `UT_DEV_EVENTS=1`):
  1. Join both windows.
  2. `curl` emit `gym:1`/`gym-1` with `?recipes=candidate` if unverified.
  3. Partner window: not applied while the Start menu is open; applied after closing it; the badge flag is set.
  4. In-game save → `campaign_acks` row = 1 (`psql`).
  5. Reload → the room returns without a Join, and there is no re-apply.
  6. Restart the server → same result.
  7. Commit: `feat(web): receive shared progress and show it`.

### Task 10: Owner check and wrap-up

**Files:** Modify `docs/testing/iphone.md`, `docs/architecture/implementation-roadmap.md` (Phase 3 outcome), `docs/backlog.md`, `docs/architecture/system-design.md` (§8 notes on per-campaign event IDs and deferred tables).

- [ ] **Step 1: Owner check** (two devices, HTTPS server with Postgres and `UT_DEV_EVENTS=1` on the Mac):
  - Reload a phone and it is back in the room.
  - Emit `gym:1`; the phone applies it at a safe point; save in-game; the ack is recorded.
  - Lock a phone, emit `gym:2`, unlock: it catches up.
  - Record the results.
- [ ] **Step 2:** Run `pnpm test && pnpm check && (cd apps/server && UT_TEST_DATABASE_URL=… go test -race ./...)`. Push and open the PR.
