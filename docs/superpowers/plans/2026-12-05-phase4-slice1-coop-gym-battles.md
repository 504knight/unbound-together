# Phase 4 Slice 1: Co-op Gym Battles Over the Network — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two players on different networks fight a gym leader together, each with their own Pokémon, and a win the server has checked is shared through the gym recipe.

**Architecture:**

- **Lockstep.** Two emulators run the host's start state in turn-aware lockstep. Each phone works out the frame's owner from its own memory (`routeKeys`). The owner plays at once and streams its keys. The other phone replays them.
- **Server.** A Go server owns the battle state machine, relays battle messages between the two players only, keeps the input log for resume, compares checksums and results, and emits the campaign event.
- **Clients.** The host's client detects a gym leader, pauses and asks. The guest's client stashes its own game, picks its Pokémon, loads the host's state and writes back its Pokémon after a confirmed result.
- **Memory writes:** exactly ADR 0006 (writes 1–7), with write 4 as amendment 1's bank 2 routing.

**Tech Stack:**

- Go 1.x server (`apps/server`, coder/websocket, pgx, Postgres).
- Protobuf (`packages/protocol`, buf-generated TS + Go).
- SvelteKit 2 + Svelte 5 + TypeScript (`apps/web`), Vitest.
- mGBA WASM (`readBytes`, `peekBytes`, `writeBytes`, stepped mode, save states).

**Spec:** `docs/superpowers/specs/2026-12-04-phase4-coop-gym-battles-design.md`, read with `docs/adr/0006-coop-battle-memory-writes.md` (including amendment 1) and `docs/research/battle-spike.md` (E1–E11, E9b, E9c).

## Global Constraints

- **The repo is public.** Never commit ROMs, BIOS, saves, save states, fixtures, certificates or screenshots of game graphics. Fixtures stay in `~/.unbound-fixtures`.
- **No claims without evidence.** Every address, offset, trainer ID or game behaviour the code relies on gets a row in `docs/research/address-verification.md`.
- **Never trust client data.** The server validates every battle message against the battle's state and the sender's role. Each client validates what its partner sends (structs, start-state hash, input contiguity).
- **Memory writes: ADR 0006 only.**
  - Writes 1–3, 5 and 6–7 as accepted.
  - Write 4 is amendment 1 (bank 2 routing), which is **proposed**. **Task 9 must not start until the owner has agreed amendment 1.** If they decline it, Task 9 builds write 4 as accepted instead: E9b's `replacementStep` plus the hand-over, faint only.
  - Nothing else writes emulator memory.
- **Deciding reads use `readBytes`; cosmetic per-frame reads use `peekBytes`** (ADR 0005).
- **Host never keeps guest data. Guest never writes host data.**
  - The host's start state goes to the guest through server memory only. It is never stored, and the guest drops it when the battle ends.
  - The ROM never leaves the device.
- **Owner's rules:**
  - Gym leaders only.
  - The host's first 3 Pokémon, in party order.
  - The guest picks 1–3, always leaving at least one healthy Pokémon at home. A guest with only one healthy Pokémon can't join, and the prompt says why.
  - Shared host bag.
  - The guest's EXP follows the guest's own rules, except that Exp. Share follows the host's setting.
  - The guest picks every forced replacement.
- **Rollback:**
  - Before the outcome frame, a disconnect or a mismatch puts both games back to just before the battle, and nothing counts.
  - After the outcome frame the host is never rolled back. If the result isn't `COMPLETED`, it counts as the host's solo battle and the guest writes nothing.
- **Numbers:**
  - prompt timeout 30 s;
  - grace period 25 s;
  - `HASH_EVERY` = 60;
  - battle input rate 240 msg/s;
  - WebSocket read limit 64 KiB (`gateway.ReadLimit`);
  - a party struct is 100 bytes;
  - a start-state chunk is at most 48 KiB, and the whole state at most 1 MiB.
- **Speed checkpoint:** the catch-up cap (Task 7) defaults to 4 frames per display frame. If the owner's iPhone bench (backlog) shows p95 over 16.7 ms per step, stop and bring the numbers to the owner before tuning.
- **Checks before a PR:** `pnpm lint && pnpm lint:go && pnpm check && pnpm test && pnpm ci:generated`. Protobuf changes: `pnpm --filter @unbound/protocol gen`, and commit the generated TS and Go.

## Review Focus

1. **A battle that doesn't go co-op must not ask again.** After "Fight alone", a decline, a timeout or a rollback, the same trainer setup must run as a normal solo battle with no second prompt. Pinned by `host flow: a declined or rolled-back battle is never offered again` (Task 12).
2. **Both active Pokémon faint on the same turn.** The host's replacement menu and the guest's parked request are pending together. The guest's pick has to wait for a guest-owned frame, and the battle must not freeze. Pinned by `battle writes: a pick sent on a host-owned frame is ignored and the request keeps waiting` (Task 9) and `turn lockstep: the pick bits travel only in the guest's own frames` (Task 7).
3. **A damaged start state.** A missing chunk, chunks out of order, or a size or hash mismatch must make the guest refuse and cancel, never load. Pinned by `start chunks: refuses a missing chunk, a duplicate, a size or hash mismatch` (Task 10).
4. **Inputs before the guest is ready.** The host starts lockstep as soon as it sends the state, so its inputs reach the guest while the guest is still assembling and loading. They must be buffered, not dropped or treated as a desync. Pinned by `battle session: inputs received before begin() are kept` (Task 8).
5. **A reload mid-battle.** iOS kills the tab, or the player reloads. The client has no emulator state to resume from. It must abort the battle, not hang or resume blind. The partner must see "<name> left the battle" and both games restore. Pinned by `TestAReconnectWithNoBattleInMemoryAbortsIt` (Task 6) and `both: a reload with a battle but no session aborts it` (Task 12).

---

## File map

| File | Responsibility |
| --- | --- |
| `packages/protocol/proto/unbound/v1/battle.proto` | Battle messages and `BattleState` |
| `apps/server/internal/battle/machine.go` | Pure state machine for one battle: transitions, timeouts, input ranges, checksum and result comparison |
| `apps/server/internal/battle/gyms.go` | The server's gym leader table (it decides) |
| `apps/server/internal/battle/store.go`, `internal/db/migrations/0002_battles.sql` | The `battles` table |
| `apps/server/internal/gateway/battle.go` | Dispatching battle messages to machines; relay; status broadcast; grace; resume |
| `apps/web/src/lib/coop/turn-lockstep.ts` | Frame ownership bookkeeping and input streams (replaces `lockstep.ts`) |
| `apps/web/src/lib/coop/battle-session.ts` | One phone's lockstep battle over a transport (replaces `session.ts`) |
| `apps/web/src/lib/coop/battle-frame.ts` | One batched read of the battle state per frame |
| `apps/web/src/lib/coop/battle-writes.ts` | ADR 0006 writes 1–5, per frame |
| `apps/web/src/lib/coop/after-battle.ts` | Writes 6–7, write-back, and the restore decision |
| `apps/web/src/lib/coop/guest-mons.ts` | Struct validation (host side) and picker eligibility (guest side) |
| `apps/web/src/lib/coop/start-chunks.ts` | Splitting and assembling the start state |
| `apps/web/src/lib/coop/battle-client.svelte.ts` | Host and guest flows: server messages, emulator, UI state |
| `apps/web/src/lib/ui/Battle*.svelte` | Prompt, picker, banner, switch picker |
| `apps/web/src/routes/+page.svelte` | Wiring into the app |
| `apps/web/src/routes/dev/coop/*` | The lab, moved onto the new session and libs |

---

### Task 1: Evidence for detection (lab, no product code)

The host's app runs the emulator free, not stepped. It sees the trainer setup a few frames late: it watches with `peekBytes` once per display frame, then pauses. E1 converted on the first TRAINER frame (f181), and the party is built around f285. Prove that conversion a few frames late still works, and verify the trainer ID read.

**Files:**

- Modify: `apps/web/src/routes/dev/coop/+page.svelte` (lab param `?convertLate=<frames>`)
- Modify: `docs/research/battle-spike.md` (new section "E12: late conversion and the trainer ID")
- Modify: `docs/research/address-verification.md` (`gTrainerBattleOpponent_A` row)

**Interfaces:**

- Produces: an evidence row saying how late conversion may be. Task 13 relies on it.

- [ ] **Step 1: Add `?convertLate=k` to the solo path.** `tryConvertToTag` is skipped until k frames after the first frame with TRAINER set. Log the first-TRAINER frame, the conversion frame and `gTrainerBattleOpponent_A` (0x20386AE, u16) at conversion.
- [ ] **Step 2: Run solo** on `trainer-battle.state` (Kelly) with k = 0, 5, 30 and 80.
  - Expected for each: E1's checks (flags 0x40000D, 4 battlers, guest in bank 2) and E2's (host party clean after the battle).
  - Record the largest passing k, and the first k that fails if any.
- [ ] **Step 3: Check the trainer ID.** Compare the logged `gTrainerBattleOpponent_A` with Kelly's `gTrainers` row (ROM 0x0823EAC8, name and class decoded as in `gym-leaders.md`).
  - Expected: they match → row status **verified (runtime, 1 trainer)**.
- [ ] **Step 4: Write E12 and the rows, then commit.**

```bash
git add apps/web/src/routes/dev/coop/+page.svelte docs/research
git commit -m "research: E12 late tag conversion and the trainer ID read"
```

If k = 5 fails, stop: the app needs stepped mode in the overworld while a partner is online. Bring that to the owner before Task 13.

---

### Task 2: Battle protocol

**Files:**

- Create: `packages/protocol/proto/unbound/v1/battle.proto`
- Modify: `packages/protocol/proto/unbound/v1/envelope.proto` (oneof fields 50–62)
- Modify: `packages/protocol/proto/unbound/v1/session.proto` (`ERROR_CODE_NO_BATTLE = 11`)
- Generated: `apps/web/src/lib/net/gen/**`, `apps/server/internal/pb/unbound/v1/**`
- Modify: `docs/protocol/v1.md` (new "Battles" section)
- Test: `apps/web/src/lib/net/codec.spec.ts`, `apps/server/internal/pb/codec_test.go`

**Interfaces:**

- Produces: the messages below, as `pb.BattleXxx` (Go) and the generated TS types. All are reliable. Direction is in each comment.

```proto
syntax = "proto3";
package unbound.v1;

enum BattleState {
  BATTLE_STATE_UNSPECIFIED = 0;
  BATTLE_STATE_REQUESTED = 1;
  BATTLE_STATE_ACCEPTED = 2;
  BATTLE_STATE_PREPARING = 3;
  BATTLE_STATE_ACTIVE = 4;
  BATTLE_STATE_RESOLVING = 5;
  BATTLE_STATE_COMPLETED = 6;
  BATTLE_STATE_CANCELLED = 7;
  BATTLE_STATE_FAILED = 8;
  BATTLE_STATE_DISCONNECTED = 9;
}

// host → server. The server derives the gym from its own table and refuses any other trainer.
message BattleRequest { uint32 trainer_id = 1; }
// guest → server
message BattleAccept { string battle_id = 1; }
message BattleDecline { string battle_id = 1; }
// either player, before ACTIVE
message BattleCancel { string battle_id = 1; string reason = 2; }
message GuestRules {
  uint32 level_cap = 1;  // 0 = no cap
  bool game_clear = 2;
}
// guest → server → host. mons: 1-3 party structs of 100 bytes.
message BattlePrepare { string battle_id = 1; repeated bytes mons = 2; GuestRules rules = 3; }
// host → server → guest, one per chunk; index 0 first. data ≤ 48 KiB, total_size ≤ 1 MiB.
message BattleStart {
  string battle_id = 1;
  uint32 index = 2;
  uint32 count = 3;
  uint32 total_size = 4;
  bytes sha256 = 5;
  int64 epoch_ms = 6;
  bytes data = 7;
}
// owner of these frames → server → partner. keys[i] is frame first_frame + i.
message BattleInput { string battle_id = 1; uint32 first_frame = 2; repeated uint32 keys = 3; }
// either → server → partner
message BattleChecksum { string battle_id = 1; uint32 frame = 2; bytes sha1 = 3; }
// either → server. slots_sha256: SHA-256 of party slots 3-5 (300 bytes) at end_frame.
message BattleResult {
  string battle_id = 1;
  uint32 outcome = 2;
  uint32 trainer_id = 3;
  uint32 end_frame = 4;
  bytes slots_sha256 = 5;
}
// either, during ACTIVE: a local desync, or the player quit
message BattleAbort { string battle_id = 1; string reason = 2; }
// either, after a reconnect: send me the partner's inputs and checksums from next_frame on
message BattleResume { string battle_id = 1; uint32 next_frame = 2; }
// server → both, on every state change and on a grace-period start
message BattleStatus {
  string battle_id = 1;
  BattleState state = 2;
  uint32 trainer_id = 3;
  uint32 gym = 4;
  string host_user_id = 5;
  string guest_user_id = 6;
  string reason = 7;
  uint32 partner_grace_ms = 8;  // > 0 while the partner is disconnected
}
```

- Envelope oneof:
  - `battle_request = 50`, `battle_accept = 51`, `battle_decline = 52`, `battle_cancel = 53`;
  - `battle_prepare = 54`, `battle_start = 55`, `battle_input = 56`, `battle_checksum = 57`;
  - `battle_result = 58`, `battle_abort = 59`, `battle_resume = 60`, `battle_status = 61`.

- [ ] **Step 1: Write the failing round-trip tests.**
  - TS: `codec: a BattleInput and a BattleStart round-trip`. Encode an Envelope with `battleInput {battleId:'b1', firstFrame:120, keys:[1,0,0x10001]}`, decode, and expect deep equality. Same for a `battleStart` with 3 data bytes.
  - Go: `TestBattleMessagesRoundTrip`, the same two cases, with `proto.Equal`.
- [ ] **Step 2: Run** `pnpm --filter web test -- codec` and `cd apps/server && go test ./internal/pb/`.
  - Expected: FAIL (unknown fields or types).
- [ ] **Step 3: Write `battle.proto`, the envelope fields and `ERROR_CODE_NO_BATTLE`.** Run `pnpm --filter @unbound/protocol gen`.
- [ ] **Step 4: Run both tests.** Expected: PASS. Run `pnpm ci:generated`. Expected: PASS.
- [ ] **Step 5: Document "Battles" in `docs/protocol/v1.md`.**
  - Each message with its direction.
  - The state diagram from system design §7.
  - The 240 msg/s class.
  - Inputs and checksums aren't in the resume ring: they are resumed by `BattleResume`.
- [ ] **Step 6: Commit.**

```bash
git add packages/protocol apps/web/src/lib/net apps/server/internal/pb docs/protocol/v1.md
git commit -m "feat(protocol): battle messages"
```

---

### Task 3: Server battle state machine

**Files:**

- Create: `apps/server/internal/battle/machine.go`, `apps/server/internal/battle/gyms.go`
- Test: `apps/server/internal/battle/machine_test.go`, `apps/server/internal/battle/gyms_test.go`

**Interfaces:**

- Consumes: `pb.*` from Task 2.
- Produces:

```go
package battle

const (
    PromptTimeout  = 30 * time.Second  // REQUESTED
    PickTimeout    = 120 * time.Second // ACCEPTED: guest reaches a safe point and picks
    PrepareTimeout = 60 * time.Second  // PREPARING: host sets up and sends the start
    Grace          = 25 * time.Second  // a player offline during ACTIVE
    ResultTimeout  = 30 * time.Second  // RESOLVING: the second result
    HashEvery      = 60
    MaxStartSize   = 1 << 20
    MaxChunk       = 48 << 10
    MonSize        = 100
)

type Role int // RoleHost, RoleGuest
type Battle struct {
    ID, RoomID, HostID, GuestID string
    TrainerID uint32
    Gym       int
    State     pb.BattleState
    Reason    string
    Outcome   uint32
    // unexported: deadlines, input ranges per role, checksums per role,
    // results per role, chunk count, input log
}
// New returns a REQUESTED battle, or ErrNotAGym.
func New(id, roomID, hostID, guestID string, trainerID uint32, now time.Time) (*Battle, error)
func (b *Battle) RoleOf(userID string) (Role, bool)
// Each Handle* validates role and state, applies the message and returns what to send.
// An invalid message returns ErrBadMessage and changes nothing.
func (b *Battle) Accept(userID string, now time.Time) (Effects, error)
func (b *Battle) Decline(userID string) (Effects, error)
func (b *Battle) Cancel(userID, reason string) (Effects, error)
func (b *Battle) Prepare(userID string, m *pb.BattlePrepare, now time.Time) (Effects, error)
func (b *Battle) Start(userID string, m *pb.BattleStart, now time.Time) (Effects, error)
func (b *Battle) Input(userID string, m *pb.BattleInput) (Effects, error)
func (b *Battle) Checksum(userID string, m *pb.BattleChecksum) (Effects, error)
func (b *Battle) Result(userID string, m *pb.BattleResult, now time.Time) (Effects, error)
func (b *Battle) Abort(userID, reason string) (Effects, error)
func (b *Battle) Offline(userID string, now time.Time) Effects // grace starts (ACTIVE) or CANCELLED (before ACTIVE)
func (b *Battle) Online(userID string) Effects                 // grace ends
func (b *Battle) Tick(now time.Time) Effects                   // timeouts
// Resume returns the partner's inputs and checksums from nextFrame on.
func (b *Battle) Resume(userID string, nextFrame uint32) ([]*pb.Envelope, error)
func (b *Battle) Ended() bool // COMPLETED, CANCELLED, FAILED or DISCONNECTED

type Effects struct {
    ToHost, ToGuest []*pb.Envelope // relayed messages
    Status          bool           // the state or grace changed: broadcast BattleStatus to both
    Won             bool           // just COMPLETED with outcome 1: emit the gym's campaign event
}

var ErrNotAGym, ErrBadMessage = errors.New("not a gym leader"), errors.New("bad battle message")

// gyms.go
func GymForTrainer(trainerID uint32) (int, bool)
```

**Rules to implement (from spec §3; the tests pin them):**

- Prepare:
  - only the guest, only in ACCEPTED;
  - 1–3 mons of exactly 100 bytes;
  - `level_cap` 0 or 1–100.
  - → PREPARING, relayed to the host.
- Start:
  - only the host, only in PREPARING;
  - chunks in index order from 0;
  - every chunk has the same `count`, `total_size`, `sha256` and `epoch_ms` as chunk 0;
  - `len(data)` ≤ `MaxChunk`, `total_size` ≤ `MaxStartSize`, and the data sum stays ≤ `total_size`.
  - Each chunk is relayed to the guest. The last chunk (with the right sum) → ACTIVE. The server never keeps chunk data.
- Input:
  - only in ACTIVE;
  - `first_frame` is above the sender's last frame;
  - 1–600 keys, each ≤ 0x7FFFF (10 key bits, plus pick bits 16–18);
  - the range overlaps no range the other role has sent.
  - Logged, then relayed.
- Checksum:
  - ACTIVE or RESOLVING;
  - `frame` is above the sender's previous checksum frame. The end-frame checksum arrives before that side's result, so the server can't yet check that it is the end frame; the result check below does.
  - A frame both sides have reported with different hashes → FAILED, reason "checksum mismatch at frame N". Relayed.
- Result:
  - ACTIVE → RESOLVING on the first; one per role.
  - Both in → COMPLETED iff all hold:
    - the results are equal field by field and `trainer_id` = `b.TrainerID`;
    - both sides sent checksums for every multiple of `HashEvery` ≤ `end_frame`, and for `end_frame` itself;
    - all of those checksums match.
  - Otherwise FAILED.
- Abort during ACTIVE → FAILED with the reason. Cancel before ACTIVE → CANCELLED. Decline in REQUESTED → CANCELLED.
- Offline:
  - before ACTIVE → CANCELLED ("<role> went offline");
  - in ACTIVE, the grace deadline starts and `Status` is set;
  - a `Tick` past the deadline → DISCONNECTED.

- [ ] **Step 1: Write the failing tests** (table-driven where the shape allows):
  - `TestNewRefusesATrainerThatIsNotAGymLeader`: `New(…, 0x123, …)` → `ErrNotAGym`. `New(…, 0x006, …)` → `Gym == 1`, `State == REQUESTED`.
  - `TestHappyPathReachesCompletedAndWon`:
    - accept → prepare → 2 start chunks → inputs from both sides on disjoint ranges;
    - checksums at 60, 120 and the end frame 150 from both, equal results.
    - Expect states in order ACCEPTED, PREPARING, ACTIVE, RESOLVING, COMPLETED, with `Won` true on the last step.
  - `TestOnlyTheRightRoleMaySendEachMessage`: the host sends Accept or Prepare; the guest sends Start → `ErrBadMessage`, state unchanged.
  - `TestPrepareRejectsWrongSizes`: 0 or 4 mons, a 99-byte mon, `level_cap` 101 → `ErrBadMessage`.
  - `TestStartRejectsBadChunks`: index 1 first; a changed `sha256`; data over 48 KiB; a sum over `total_size` → `ErrBadMessage`. The guest received nothing for the rejected chunk.
  - `TestInputsMustNotOverlapThePartnerOrGoBackwards`:
    - host 0–9, guest 10–12, host 13–20: ok;
    - guest 15–16 (overlaps the host's) → `ErrBadMessage`;
    - host 5 (backwards) → `ErrBadMessage`.
  - `TestChecksumMismatchFails`: different sha1 at frame 60 → FAILED, `Reason` contains "60".
  - `TestChecksumFramesMustIncrease`: 60, then 60 again → `ErrBadMessage`.
  - `TestResultNeedsEveryChecksumUpToTheEnd`: equal results but the guest skipped frame 120 → FAILED.
  - `TestResultsThatDifferFail`: `slots_sha256` differs → FAILED, `Won` false.
  - `TestALossCompletesButIsNotWon`: outcome 2 on both → COMPLETED, `Won` false.
  - `TestTimeoutsBeforeActiveCancel`:
    - `Tick` at +31 s in REQUESTED → CANCELLED "no answer";
    - +121 s in ACCEPTED → CANCELLED;
    - +61 s in PREPARING → CANCELLED.
  - `TestOfflineBeforeActiveCancelsAndDuringActiveStartsGrace`:
    - in ACTIVE, `Offline(guest)` → `Status` true, still ACTIVE;
    - `Tick` at +24 s → still ACTIVE; at +26 s → DISCONNECTED;
    - with `Online(guest)` at +10 s → still ACTIVE at +30 s.
  - `TestResumeReturnsThePartnersInputsFromNextFrame`: host batches 0–9 and 20–29. Guest `Resume(5)` → two `BattleInput` envelopes, the first starting at frame 5 with 5 keys. Checksums ≥ 5 are included.
  - `TestGymTableMatchesTheWebTable` (`gyms_test.go`):
    - read `../../../web/src/lib/campaign/gym-leaders.ts`;
    - regexp `leader\((\d), '[^']+', \[([^\]]+)\]`;
    - expect every ID to map to its gym through `GymForTrainer`, and 32 IDs in all.
- [ ] **Step 2: Run** `cd apps/server && go test ./internal/battle/`. Expected: FAIL (package missing).
- [ ] **Step 3: Implement `machine.go` and `gyms.go`.**
  - Input ranges are two slices of `[lo, hi]`, one per role.
  - Overlap is checked against the other role's slice; batches are strictly increasing, so a linear check from the end is enough.
  - The input log keeps the relayed envelopes per role, for `Resume`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Run `pnpm lint:go`. Expected: clean.
- [ ] **Step 5: Commit.**

```bash
git add apps/server/internal/battle
git commit -m "feat(server): battle state machine and gym table"
```

---

### Task 4: The battles table

**Files:**

- Create: `apps/server/internal/db/migrations/0002_battles.sql`, `apps/server/internal/battle/store.go`
- Test: `apps/server/internal/battle/store_test.go` (uses `internal/db/dbtest`, like `campaign/log_test.go`)
- Modify: `docs/architecture/system-design.md` §8 ("As built" line for `battles`)

**Interfaces:**

- Produces:

```go
type Store struct{ /* pool */ }
func NewStore(pool *pgxpool.Pool) *Store
// Save inserts the battle or updates its state, outcome, reason and ended_at.
func (s *Store) Save(ctx context.Context, b *Battle, now time.Time) error
```

```sql
CREATE TABLE battles (
  id uuid PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  trainer_id integer NOT NULL,
  gym smallint NOT NULL,
  host_user_id uuid NOT NULL,
  guest_user_id uuid NOT NULL,
  state text NOT NULL,
  outcome smallint,
  reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);
CREATE INDEX battles_room ON battles(room_id, created_at);
```

(Match the column types of `0001_init.sql`'s `rooms.id` and `users.id`. If they aren't `uuid`, use theirs.)

- [ ] **Step 1: Write the failing test.** `TestSaveInsertsThenUpdates`:
  - `Save` a REQUESTED battle;
  - set `State = COMPLETED`, `Outcome = 1`, then `Save` again;
  - query the row: state `BATTLE_STATE_COMPLETED`, outcome 1, `ended_at` not null, exactly one row.
- [ ] **Step 2: Run** `go test ./internal/battle/ -run Save`. Expected: FAIL.
- [ ] **Step 3: Write the migration and `Save`** (`INSERT … ON CONFLICT (id) DO UPDATE`; `ended_at` is set when `b.Ended()`).
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Update the system design "As built" note, then commit.**

```bash
git add apps/server/internal/db/migrations apps/server/internal/battle/store* docs/architecture/system-design.md
git commit -m "feat(server): battles table"
```

---

### Task 5: Gateway: battles, relay, campaign event

**Files:**

- Create: `apps/server/internal/gateway/battle.go`
- Modify:
  - `apps/server/internal/gateway/gateway.go`: dispatch cases, a rate class, `New` takes the store;
  - `apps/server/internal/room/rooms.go`: `MembersOf(userID) (roomID, campaignID string, ids []string, ok bool)`, if `StateFor` and `CampaignFor` can't serve;
  - `apps/server/cmd/server/main.go`: store, and a 1 s battle ticker.
- Test: `apps/server/internal/gateway/battle_test.go` (uses the helpers in `gateway_test.go`: `pairAcks`, `next`)

**Interfaces:**

- Consumes: Task 3's `Battle` and `Effects`, Task 4's `Store.Save`.
- Produces:
  - `Gateway.TickBattles(ctx)`, called every second from `main.go`;
  - the battle rate class (`battleRate, battleBurst = 240, 240`) for `BattleInput` and `BattleChecksum`;
  - `func (g *Gateway) emitTo(ctx, campaignID string, members []string, eventID, recipeID string)`, extracted from `Emit`, which now calls it.

**Behaviour:**

- One active battle per room (`map[roomID]*battle.Battle` under its own mutex).
- `BattleRequest`:
  - Refused with `BAD_MESSAGE` if the sender is in no room, has no partner, the partner is offline, or the room already has a battle that hasn't ended.
  - `ErrNotAGym` → `BAD_MESSAGE` "not a gym leader".
  - Otherwise a new battle with a fresh UUID, then `BattleStatus` to both.
- Every other battle message names a `battle_id`. A mismatch, or no battle → `ERROR_CODE_NO_BATTLE`.
- Relayed envelopes go to the partner through `enqueue(…, mustDeliver=true)` **without** the session ring (`sendReliable` is not used for `BattleInput`, `BattleChecksum` or `BattleStart`). `BattleStatus` and the relayed `BattlePrepare` use `sendReliable`.
- After every `Effects` with `Status`: `Store.Save`, then `BattleStatus` to both.
- `Won` → `emitTo(ctx, campaignID, members, fmt.Sprintf("gym:%d", gym), fmt.Sprintf("gym-%d", gym))`.
  - Ruling: event ID `gym:N`, the convention already in `campaign.proto`. It makes a retry, and a second shared win of the same gym, a no-op. The spec asks only that a retry be a no-op.
- An ended battle is removed from the map after its final status is sent.

- [ ] **Step 1: Write the failing integration tests:**
  - `TestBattleRequestForANonGymTrainerIsRefused`: `BattleRequest{trainer_id: 0x123}` → `Error` `BAD_MESSAGE`.
  - `TestBattleRequestWithThePartnerOfflineIsRefused`.
  - `TestFullBattleRelaysAndEmitsTheGym`:
    - host requests 0x006 → both get `BattleStatus` REQUESTED with gym 1;
    - guest accepts and prepares → the host receives the `BattlePrepare` with the same bytes;
    - host sends 2 start chunks → the guest receives both in order;
    - inputs and checksums are relayed both ways;
    - equal results → both get COMPLETED;
    - both get a `CampaignEvent` with recipe `gym-1`;
    - the `battles` row is COMPLETED.
  - `TestALostBattleEmitsNothing` (outcome 2 on both).
  - `TestMismatchedResultsFailAndEmitNothing`.
  - `TestBattleInputsAreNotInTheResumeRing`: after 300 relayed inputs, the guest's session ring (`sess.Ring`) holds no `BattleInput`.
  - `TestBattleInputRateAllowsSixtyPerSecond`: 120 inputs in 1 s (fake clock) are all relayed, with no `RATE_LIMITED`.
  - `TestPromptTimeoutCancels`: `TickBattles` with the clock past 30 s → both get CANCELLED.
- [ ] **Step 2: Run** `go test ./internal/gateway/ -run Battle`. Expected: FAIL.
- [ ] **Step 3: Implement `battle.go`, the dispatch cases, the rate class, `emitTo` and the ticker.**
- [ ] **Step 4: Run** `go test ./...` in `apps/server`. Expected: PASS, including the old gateway tests.
- [ ] **Step 5: Commit.**

```bash
git add apps/server
git commit -m "feat(server): battle dispatch, relay and the gym campaign event"
```

---

### Task 6: Gateway: disconnects and resume

**Files:**

- Modify: `apps/server/internal/gateway/battle.go`, `gateway.go` (`disconnect` and the resume path call the battle hooks)
- Test: `apps/server/internal/gateway/battle_test.go`

**Interfaces:**

- Consumes: `Battle.Offline`, `Online`, `Resume` and `Tick` (Task 3).
- Produces:
  - while a player is offline in ACTIVE, the partner gets `BattleStatus{partner_grace_ms > 0}`;
  - on their return, a status with `partner_grace_ms = 0`;
  - `BattleResume` answers with the partner's logged inputs and checksums from `next_frame`.

- [ ] **Step 1: Write the failing tests:**
  - `TestPartnerDropDuringActiveStartsGraceThenDisconnects`:
    - close the guest's socket → the host gets a status with `partner_grace_ms` ≈ 25000;
    - tick past 25 s → both sessions' last status is DISCONNECTED (the guest's from its ring after it resumes);
    - the row says DISCONNECTED.
  - `TestResumeWithinGraceReplaysThePartnersInputs`:
    - the host sends inputs 0–99 while the guest is offline;
    - the guest resumes the session and sends `BattleResume{next_frame: 40}`;
    - it receives inputs starting at 40 and ending at 99;
    - the host gets `partner_grace_ms = 0`.
  - `TestAReconnectWithNoBattleInMemoryAbortsIt`: the guest reconnects and sends `BattleAbort{reason: "reloaded"}` → both get FAILED "reloaded"; the host gets it as a status. (Review Focus 5: the client side is in Task 12.)
  - `TestOfflineBeforeActiveCancels`: the guest drops in ACCEPTED → CANCELLED.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `disconnect` (when `current`) → `Offline`.
  - A successful resume or Hello of a battle member → `Online`.
  - The `BattleResume` dispatch case.
- [ ] **Step 4: Run** `go test ./...`. Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add apps/server
git commit -m "feat(server): battle grace period and input resume"
```

---

### Task 7: Turn-aware lockstep

**Files:**

- Create: `apps/web/src/lib/coop/turn-lockstep.ts`
- Test: `apps/web/src/lib/coop/turn-lockstep.spec.ts`
- Delete (Task 8, once nothing imports them): `lockstep.ts`, `lockstep.spec.ts`

**Interfaces:**

- Consumes: `routeKeys`' rule (`routing.ts`): the guest owns a frame iff bit 2 of `gBattleExecBuffer` is set and bit 0 clear.
- Produces:

```ts
export type Side = 'host' | 'guest';
export const KEY_BITS = 0x3ff;
/** The guest's replacement pick (slot 3-5) rides in its own key words, bits 16-18. */
export const PICK_SHIFT = 16;
export const MAX_KEYS_PER_BATCH = 600;
export function ownerOf(execBuffer: number): Side;
export function packKeys(keys: number, pick: number | null): number; // RangeError if pick ∉ {3,4,5}
export function unpackKeys(word: number): { keys: number; pick: number | null };

export class TurnLockstep {
	constructor(me: Side, startFrame: number);
	get frame(): number;
	/** Frame `frame` is mine: record my word, return it to run. */
	playLocal(word: number): number;
	/** The word for `frame` when the partner owns it, or null while it hasn't arrived. Throws on a lie. */
	remoteWord(): number | null;
	advance(): void;
	/** Validates and stores a partner batch. Throws on a gap-free violation (overlap, backwards, too long, bad word). */
	addRemote(firstFrame: number, words: readonly number[]): void;
	/** My words since the last flush, as one contiguous batch, or null. */
	takeOutgoing(): { firstFrame: number; words: number[] } | null;
	/** Frames received from the partner that this phone hasn't run yet (for catch-up). */
	get backlog(): number;
}
export const CATCH_UP_MAX = 4;
/** Frames to run this display frame: 1, or up to CATCH_UP_MAX while behind. */
export function framesThisTick(backlog: number): number;
```

- [ ] **Step 1: Write the failing tests** (`describe('turn lockstep')`):
  - `ownerOf follows the routing rule`: 0x4 → guest; 0x5, 0x1, 0x0, 0x7 → host.
  - `the owner plays at once and its words are batched`:
    - `playLocal(1)`, `advance`, `playLocal(2)`, `advance`;
    - `takeOutgoing()` → `{firstFrame:0, words:[1,2]}`;
    - then `null`.
  - `a hand-off: the batch after a gap starts at the new frame`: me = host plays 0–1, the guest owns 2–3 (`addRemote(2,[5,6])`), then the host plays 4. Outgoing batches are `{0,[…2]}` then `{4,[…1]}`.
  - `the non-owner waits, then replays`: `remoteWord()` is null before `addRemote(0,[7])`, and 7 after.
  - `rejects overlap, going backwards, and over-long batches`:
    - `addRemote(0,[1,2])` then `addRemote(1,[3])` → throws;
    - `addRemote(700, Array(601).fill(0))` → throws;
    - a word with bits above 18 → throws.
  - `a partner who skipped a frame it owned is caught`:
    - `addRemote(5,[1])` while waiting at frame 3, and the partner owns frame 3 → `remoteWord()` throws `/skipped frame 3/`.
  - `the pick bits travel only in the guest's own frames`:
    - `packKeys(0x1, 4)` round-trips through `unpackKeys`;
    - `packKeys(0, 6)` throws;
    - a host-owned word with pick bits → `addRemote` throws.
  - `catch-up runs at most CATCH_UP_MAX frames per tick`: `framesThisTick(0)` = 1, `framesThisTick(2)` = 2, `framesThisTick(50)` = 4.
  - `backlog counts received frames not yet run`.

  Note: `addRemote` can't know frame ownership in advance. It checks increasing order, length and the word format, plus the pick bits on a host's word (the host never sends pick bits). The ownership lie is caught in `remoteWord()`.

- [ ] **Step 2: Run** `pnpm --filter web exec vitest run src/lib/coop/turn-lockstep.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use a `Map<number, number>` for remote words, plus the highest remote frame seen.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add apps/web/src/lib/coop/turn-lockstep*
git commit -m "feat(coop): turn-aware lockstep bookkeeping"
```

---

### Task 8: Battle session over a transport

**Files:**

- Create: `apps/web/src/lib/coop/battle-session.ts`
- Test: `apps/web/src/lib/coop/battle-session.spec.ts` (fake `EmulatorDebug`, as in `session.spec.ts`)
- Modify: `apps/web/src/routes/dev/coop/+page.svelte` and `messages.ts`. The lab's two windows drive `BattleSession` through a BroadcastChannel transport that carries the same shapes as the protocol.
- Delete: `session.ts`, `session.spec.ts`, `lockstep.ts`, `lockstep.spec.ts`

**Interfaces:**

- Consumes: Task 7's `TurnLockstep`, `ownerOf`, `framesThisTick`, `unpackKeys`; `hashMemory` (`game/replay`); `readSlots` (`tag-battle.ts`).
- Produces:

```ts
export interface BattleTransport {
	sendInput(firstFrame: number, words: number[]): void;
	sendChecksum(frame: number, sha1: string): void;
	sendResult(r: { outcome: number; endFrame: number; slotsSha256: string }): void;
}
export interface BattleSessionDeps {
	emu: EmulatorDebug;
	transport: BattleTransport;
	now(): number;
	/** Runs after each frame on both phones with the frame's word (identical memory → identical writes). */
	afterFrame?(frame: number, word: number): void;
	/** This phone's keys and pending pick, sampled when it owns a frame. */
	localWord(): number;
	/** Dev flag: corrupt this phone's checksum at this frame (forced-mismatch exit criterion). */
	corruptChecksumAt?: number;
}
export type BattlePhase = 'ready' | 'battling' | 'ended' | 'stopped';
export class BattleSession {
	constructor(me: Side, deps: BattleSessionDeps);
	phase: BattlePhase;
	error: string;
	endFrame: number;
	outcome: number;
	endSlots: Uint8Array[];
	get frame(): number;
	get waitingForPartner(): boolean;
	receiveInput(firstFrame: number, words: number[]): void;
	receiveChecksum(frame: number, sha1: string): void;
	begin(): void;
	/** One display frame: runs framesThisTick() emulator frames at most, flushes outgoing words. */
	tick(): Promise<void>;
	stop(reason: string): void;
}
```

**Behaviour:**

- Before each frame, read `gBattleExecBuffer` with `readBytes`, then `ownerOf`.
- Owner: `playLocal(localWord())`. Non-owner: `remoteWord()`, or wait.
- `setKeys(unpackKeys(word).keys)`, `stepFrames(1)`, `afterFrame(frame, word)`.
- Hash every `HASH_EVERY` frames, and at the end frame.
- At the first frame with `gBattleOutcome` ≠ 0, the session reads slots 3–5 at that frame, hashes them (SHA-256, hex) and sends the result. The phase becomes `ended`, and nothing more runs.
- A checksum mismatch, a remote lie, or reaching the partner's end frame without ending: `stop()`, and the phase becomes `stopped`. A stop is final. (The server is told separately by the client, Task 12.)

- [ ] **Step 1: Write the failing tests** (`describe('battle session')`):
  - `the frame owner runs without waiting and streams its words`: fake exec buffer 0x1 (host). The host session ticks 3 times → 3 frames run; the transport got inputs covering 0–2.
  - `the non-owner waits for the partner's word, then runs it`: guest session, exec 0x1. A tick runs nothing and `waitingForPartner` is true; after `receiveInput(0,[0x10])` a tick runs frame 0 with keys 0x10.
  - `inputs received before begin() are kept` (Review Focus 4): `receiveInput` before `begin()`, then `begin`, then a tick runs that frame.
  - `catches up to CATCH_UP_MAX frames per tick when behind`.
  - `afterFrame sees the frame's word, including the guest's pick bits`.
  - `hashes every 60 frames and stops on a mismatch`.
  - `ends at the first outcome frame with slots and a result`: the outcome becomes 1 at frame 75. `sendResult` gets `{outcome:1, endFrame:75, slotsSha256: sha256 of the 300 slot bytes}`. The phase is `ended`; further ticks run nothing.
  - `the partner's end frame passed without an end is a desync`.
  - `corruptChecksumAt sends a wrong hash at that frame`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `BattleSession`.** Move the lab onto it: the lab transport serialises `{t:'input'|'hash'|'result', …}` over the BroadcastChannel. `parseMessage` validates these new shapes, and its tests are updated. Delete the old session and lockstep files.
- [ ] **Step 4: Run** `pnpm test` and `pnpm check`. Expected: PASS.
- [ ] **Step 5: Lab check.** Two windows, `?role=host&walk=down&auto=1&guestN=3&weak=2&heal=0&route=4,5` (close old guest windows first, E9c "Not covered"). Expected:
  - the battle completes;
  - the end frames are equal on both sides;
  - the host's party is clean;
  - the guest is written back;
  - 0 desyncs.

  Record the frame count and checksum count in the PR.
- [ ] **Step 6: Commit.**

```bash
git add apps/web/src/lib/coop apps/web/src/routes/dev/coop
git commit -m "feat(coop): turn-aware battle session; lab moved onto it"
```

---

### Task 9: In-battle memory writes (ADR 0006 writes 1–5)

**Gate:** the owner has agreed ADR 0006 amendment 1. If they haven't, stop and ask. If they declined it, write 4 is E9b's `replacementStep` plus the hand-over, faint only.

**Files:**

- Create: `apps/web/src/lib/coop/battle-frame.ts`, `apps/web/src/lib/coop/battle-writes.ts`
- Move into lib, out of the lab: the E7 step logic from `routes/dev/coop/e7.ts` (into `battle-writes.ts`), and `encodeName` and `patchDisplayedName` from `e10.ts` (into `battle-writes.ts`). The lab files keep only their lab-only helpers and import the rest.
- Test: `apps/web/src/lib/coop/battle-frame.spec.ts`, `apps/web/src/lib/coop/battle-writes.spec.ts`
- Modify: `docs/research/address-verification.md` (the `encodeName` charset table, if not already a row)

**Interfaces:**

- Consumes: `routeBank2`, `routingStarted` (`bank2-router.ts`); `pickByte`, `replacementOptions` (`replacement.ts`); `expLoopAction` (`exp-loop.ts`); `guestExpGain`, `GuestExpRules` (`guest-exp.ts`); `giveBank2ToHuman` (`tag-battle.ts`); `unpackKeys` (Task 7).
- Produces:

```ts
/** One readBytes of EWRAM 0x2022BC4..0x2023FEC and one of gBattlerControllerFuncs, sliced. */
export interface BattleFrame {
	bufferA(bank: number): Uint8Array; // gBattleBufferA[bank], 0x200 bytes
	execBuffer: number;
	outcome: number;
	partyIndex(bank: number): number;
	battleMon(bank: number): Uint8Array;
	controller(bank: number): number;
	battleStructPtr: number;
}
export function readBattleFrame(read: Read): BattleFrame;

export interface BattleWritesConfig {
	read: Read;
	write: Write;
	rules: GuestExpRules;
	guestCount: number;
	/** Game-charset bytes of the guest's name for write 5, or null to skip it. */
	guestName: number[] | null;
	/** The name the host's save prints for the partner (E10 partnerNames), or null. */
	partnerName: number[] | null;
}
export interface BattleWritesReport {
	/** A forced replacement is waiting for the guest's pick (show the guest's picker). */
	needsPick: boolean;
	/** The guest's options for that pick: slots 3-5. */
	pickOptions: number[];
}
export function createBattleWrites(cfg: BattleWritesConfig): {
	/** Call from BattleSession.afterFrame on both phones. */
	afterFrame(frame: number, word: number): BattleWritesReport;
};
export function encodeName(s: string): number[] | null; // null if any character is outside the charset
```

**Behaviour, in order each frame:**

1. Read one `BattleFrame`.
2. Until `routingStarted`, run `giveBank2ToHuman`. After it, run `routeBank2`.
   - The pick is `unpackKeys(word).pick`, used only on a frame the guest owns (`ownerOf(execBuffer) === 'guest'`), validated with `pickByte` against `replacementOptions`.
   - An invalid pick is ignored, and the request keeps waiting.
3. E7, writes 1–3, from the lab's `createE7`.
4. Write 5: when both names are set.

- [ ] **Step 1: Write the failing tests** (fake bus: a `Uint8Array` of EWRAM and IWRAM with `read`/`write` over it, as in `tag-battle.spec.ts`):
  - `battle frame: one frame costs at most two readBytes calls` (count the fake's calls).
  - `battle frame: slices match the separate reads` for `bufferA(2)`, `execBuffer`, `outcome`, `partyIndex(2)` and `controller(2)`.
  - `battle writes: before the first action choice, bank 2 is handed over as in ADR 0001`.
  - `battle writes: a forced replacement waits and reports needsPick until the guest's pick arrives`.
    - Bank 2 is parked, with a CHOOSEPOKEMON case-1 command pending; exec 0x4.
    - A word with no pick → `needsPick` true, no writes.
    - Then `packKeys(0, 4)` → `switchoutIndex[0]` = 4 and controller = partner idle.
  - `battle writes: a pick sent on a host-owned frame is ignored and the request keeps waiting` (Review Focus 2): exec 0x5 (bank 0 pending as well), word with pick 4 → no writes, `needsPick` true.
  - `battle writes: an invalid pick is ignored`: pick 3 while slot 3 is the active one → no writes.
  - `battle writes: at the outcome frame bank 2 goes back to the player controller`.
  - `battle writes: the guest's EXP amount replaces the engine's for slots 3-5`. Port the E7 assertions from the lab's existing checks: the amount written equals `guestExpGain(…)` for the guest's rules.
  - `battle writes: write 5 rewrites the partner's name only when both names are known`.
  - `encodeName: maps letters, digits and spaces; null for anything else`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Move the code out of the lab. The lab's `?route`, `?pick` and `e7` paths call `createBattleWrites`, so the lab exercises the shipped code.
- [ ] **Step 4: Run** `pnpm test` and `pnpm check`. Expected: PASS.
- [ ] **Step 5: Lab checks**, two windows over BroadcastChannel (the guest's pick comes from the URL list through `packKeys`):
  - (a) `route=4,5&weak=2&heal=0`: two faints;
  - (b) `move1=0x1BA&route=5,4&heal=0`: U-turn;
  - (c) `e7=1&guestN=3`: guest EXP.

  Expected:
  - same end frames on both sides, 0 desyncs, host party clean;
  - in (c), the guest's EXP equals the E7 log's amounts.

  Record the results in `battle-spike.md` E9c and E7 as "rerun on the shipped code".
- [ ] **Step 6: Commit.**

```bash
git add apps/web/src/lib/coop apps/web/src/routes/dev/coop docs/research
git commit -m "feat(coop): ADR 0006 in-battle writes, one batched read per frame"
```

---

### Task 10: Guest Pokémon checks and the start-state chunks

**Files:**

- Create: `apps/web/src/lib/coop/guest-mons.ts`, `apps/web/src/lib/coop/start-chunks.ts`
- Test: `apps/web/src/lib/coop/guest-mons.spec.ts`, `apps/web/src/lib/coop/start-chunks.spec.ts`

**Interfaces:**

- Consumes: `decodePartyMon` and `PARTY_MON_SIZE` (`game/pokemon.ts`).
- Produces:

```ts
// guest-mons.ts
export const MAX_SPECIES: number; // from the ROM profile's species count; cite the source in a comment
export const MAX_MOVE: number;
export interface MonCheck { ok: boolean; reason: string }
/** Host side: a guest struct the host may inject. */
export function checkGuestMon(bytes: Uint8Array): MonCheck;
export function checkGuestRules(r: { levelCap: number; gameClear: boolean }): MonCheck;
/** Guest side: which party slots may be picked, and why the guest can't join if none. */
export function pickable(party: readonly (Uint8Array | null)[]): { slots: number[]; maxPick: number; reason: string };
// start-chunks.ts
export const CHUNK = 48 * 1024;
export const MAX_STATE = 1024 * 1024;
export interface StartChunk { index: number; count: number; totalSize: number; sha256: Uint8Array; epochMs: number; data: Uint8Array }
export async function splitStart(state: Uint8Array, epochMs: number): Promise<StartChunk[]>;
export class StartAssembler {
	/** Returns the state once complete and verified. Throws on any inconsistency. */
	add(c: StartChunk): Promise<{ state: Uint8Array; epochMs: number } | null>;
}
```

**Rules:**

- `checkGuestMon` checks:
  - length 100;
  - personality ≠ 0;
  - species 1..`MAX_SPECIES`;
  - level (+0x54) 1–100;
  - each move 0..`MAX_MOVE`;
  - current HP (+0x56) ≤ max HP (+0x58).
  - It is a structural check; the host still never keeps the struct.
- `pickable`:
  - healthy means species ≠ 0, not an egg, HP > 0;
  - `maxPick = min(3, healthy − 1)`;
  - with 1 or 0 healthy, `slots` is empty, `maxPick` is 0, and the reason reads "You need at least two healthy Pokémon: one stays home."

- [ ] **Step 1: Write the failing tests:**
  - `guest mons: accepts a real struct`. Use a struct built in the test with the offsets above. Never use a fixture or save bytes.
  - `guest mons: refuses wrong length, zero personality, species 0, level 0 or 101, a move past MAX_MOVE, hp above max`.
  - `guest mons: rules accept cap 0 or 1-100, refuse 101`.
  - `pickable: 3 healthy → maxPick 2; 4 healthy → 3; 1 healthy → none, with the reason; an egg and a fainted mon never count`.
  - `start chunks: split then assemble returns the same bytes and epoch`.
  - `start chunks: refuses a missing chunk, a duplicate, a size or hash mismatch` (Review Focus 3): each case throws and returns no state.
  - `start chunks: refuses a total over 1 MiB`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Use `crypto.subtle.digest('SHA-256', …)` for the hash.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add apps/web/src/lib/coop/guest-mons* apps/web/src/lib/coop/start-chunks*
git commit -m "feat(coop): guest struct checks, picker rule, start-state chunks"
```

---

### Task 11: After the battle (ADR 0006 writes 6–7)

**Files:**

- Create: `apps/web/src/lib/coop/after-battle.ts` (moves `clearGuestLevelUps`, `levelEvolution` and `triggerEvolution` out of `routes/dev/coop/e8.ts`)
- Test: `apps/web/src/lib/coop/after-battle.spec.ts`
- Modify: `apps/web/src/lib/saves/backups.ts` (`BackupReason` gains `'before-battle'`)

**Interfaces:**

- Consumes: `writeBack` (`write-back.ts`).
- Produces:

```ts
export type Ending = 'completed' | 'not-completed';
/** What each side does once the session has stopped or ended. */
export function afterBattleAction(
	side: Side,
	reachedOutcome: boolean,
	ending: Ending
):
	| { kind: 'host-continue' } // keep the host's own game, clear guest level-ups until the battle exits
	| { kind: 'host-rollback' } // load the pre-conversion state
	| { kind: 'guest-restore-only' } // load the stash, write nothing
	| { kind: 'guest-restore-and-write-back' };
export function clearGuestLevelUps(read: Read, write: Write): number;
/** Guest, after restore + write-back: the slots whose Pokémon levelled up and can evolve by level. */
export function evolutionsToRun(before: Uint8Array[], after: Uint8Array[], read: Read): { slot: number; target: number }[];
export function triggerEvolution(read: Read, write: Write, slot: number, target: number): void;
```

**The decision table** (the spec's rollback rules):

| Side | Reached outcome? | Ending | Action |
| --- | --- | --- | --- |
| host | yes | any | `host-continue` |
| host | no | any | `host-rollback` |
| guest | – | `completed` | `guest-restore-and-write-back` |
| guest | – | `not-completed` | `guest-restore-only` |

- [ ] **Step 1: Write the failing tests:**
  - `after battle: the decision table`: all six rows above (host with yes/completed, yes/not-completed, no/completed, no/not-completed; guest completed; guest not-completed).
  - `after battle: clears bits 3-5 of gLeveledUpInBattle and keeps 0-2`: 0b111111 → 0b000111.
  - `after battle: evolutionsToRun lists a slot whose level crossed its level-evolution and skips one that didn't`. Use a fake evolution table at `EVOLUTION_TABLE` with a method-4 (level) entry.
  - `after battle: triggerEvolution writes the task, the after-callback and callback2 as E8 did`. Assert the three addresses and values the E8 lab code writes.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.** Move the lab code; `e8.ts` imports it back.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add apps/web/src/lib/coop/after-battle* apps/web/src/lib/saves apps/web/src/routes/dev/coop/e8.ts
git commit -m "feat(coop): after-battle decisions, level-up clear and guest evolution"
```

---

### Task 12: The battle client (host and guest flows)

**Files:**

- Create: `apps/web/src/lib/coop/battle-client.svelte.ts`
- Test: `apps/web/src/lib/coop/battle-client.spec.ts` (fake emulator, fake net, fake clock)

**Interfaces:**

- Consumes:
  - `NetClient.send` / `on` (`net/client.ts`);
  - `BattleSession` (Task 8), `createBattleWrites` (Task 9);
  - `checkGuestMon`, `checkGuestRules`, `pickable`, `splitStart`, `StartAssembler` (Task 10);
  - `afterBattleAction`, `clearGuestLevelUps`, `evolutionsToRun`, `triggerEvolution` (Task 11);
  - `armTagConversion`, `tryConvertToTag`, `injectGuestMons`, `checkGuestFighting`, `readSlots` (`tag-battle.ts`);
  - `gymForTrainer`, `GYM_LEADERS` (`gym-leaders.ts`); `isSafePoint`; `addBackup`; `writeBack`; `guestLevelCap` (`guest-exp.ts`).
- Produces:

```ts
export type BattleUi =
	| { kind: 'none' }
	| { kind: 'host-waiting'; partner: string; leader: string } // "Waiting for <partner>… (Fight alone)"
	| { kind: 'guest-prompt'; host: string; leader: string; canJoin: boolean; reason: string }
	| { kind: 'guest-picking'; slots: number[]; maxPick: number }
	| { kind: 'loading'; text: string }
	| { kind: 'battling'; turn: 'me' | 'partner'; partner: string; bagOwner: string; partnerGraceS: number; behind: boolean }
	| { kind: 'switch-pick'; options: number[] } // guest only, a forced replacement
	| { kind: 'ended'; text: string };
export class BattleClient {
	ui: BattleUi; // $state
	constructor(deps: {
		emu: EmulatorDebug & EmulatorCore;
		net: NetClient;
		me: () => { userId: string; name: string };
		partner: () => { userId: string; name: string; online: boolean } | null;
		now(): number;
		/** Dev flag forwarded to BattleSession. */
		corruptChecksumAt?: number;
	});
	/** Free-running display frame: host detection by peekBytes; guest prompt at a safe point. */
	onDisplayFrame(): void;
	/** Stepped display frame while a battle runs. */
	tickBattle(): Promise<void>;
	fightAlone(): void;
	accept(): void;
	decline(): void;
	pick(slots: number[]): void;
	switchPick(slot: number): void;
	get running(): boolean; // the app hands the frame loop to tickBattle while true
}
```

**Host flow** (spec §1, §4):

1. **Detect.**
   - Each display frame, `peekBytes` `gBattleTypeFlags`.
   - When TRAINER is set, the tag bits aren't, `callback2` ≠ `BattleMainCB2`, the trainer (`gTrainerBattleOpponent_A`, read with `readBytes` after `pause()`) is a gym leader, the partner is online, and this setup hasn't been offered before:
     - `pause()`;
     - save the pre-battle state;
     - send `BattleRequest`;
     - the UI shows `host-waiting`.
   - For any other trainer, do nothing.
2. **Fight alone, decline, cancel or timeout:** `resume()`, and set `offered`.
   - `offered` blocks any request while TRAINER stays set in `gBattleTypeFlags`.
   - It clears on the first display frame with `callback2` = `CB2_Overworld` (0x080565B5, E8 row) and TRAINER clear.
3. **On the guest's `BattlePrepare`:**
   - `checkGuestMon` on each struct and `checkGuestRules`. Any failure → `BattleCancel` with the reason.
   - `setStepped(true)`, `armTagConversion`, `tryConvertToTag` (within Task 1's proven lateness).
   - Step to the first `BattleMainCB2` frame, `injectGuestMons`, step until bank 2's battler is loaded while handing it over (the lab's `hostSetup`), `checkGuestFighting`.
   - `saveStateBytes`, `splitStart`, send every chunk, `begin()`.
4. **Battle:** `BattleSession` with `createBattleWrites`.
   - The guest's name is `encodeName(partner.name)`; the partner's name in the host's save comes from E10's `partnerNames`.
   - The rules are the guest's `GuestRules`.
5. **End:** send the result and wait for the final status.
   - `host-continue`: step solo, calling `clearGuestLevelUps` each frame, until `callback2` leaves `BattleMainCB2`; then `setStepped(false)` and resume.
   - `host-rollback`: load the pre-battle state, mark the setup as offered, resume (a solo battle follows).

**Guest flow:**

1. **`BattleStatus` REQUESTED naming me as guest:** compute `pickable` from my party. The UI shows `guest-prompt`, with `canJoin` and the reason.
2. **Accept:** at the next display frame where `isSafePoint`:
   - `pause()`, stash = `saveStateBytes()`, `addBackup(exportSave(), 'before-battle')`;
   - send `BattleAccept`; the UI shows `guest-picking`.
   - (Accept is sent only once stashed. Before that the UI says "Finishing what you're doing…".)
3. **Pick:**
   - send `BattlePrepare` with the picked structs;
   - the rules come from my game: `guestLevelCap(...)` and the game-clear flag 0x82C, as `readGuestRules` does in the lab;
   - the UI shows `loading`.
4. **Start chunks** → `StartAssembler`. On a throw: `BattleCancel("start state damaged")`, restore the stash.
5. **Complete:** `setStepped(true)`, `loadStateBytes`, `setRtcFakeEpoch(epochMs)`, `begin()`.
6. **During the battle:** `needsPick` → the UI shows `switch-pick` with the options. The chosen slot rides in `localWord()` through `packKeys`.
7. **End:** send the result, wait for the final status, then `afterBattleAction`:
   - load the stash, clear the stash and the start state from memory;
   - on `completed`, `writeBack` the end slots by personality and OT ID, then `evolutionsToRun` → `triggerEvolution` for the first one. (Others run on later frames, after `callback2` returns to the overworld.)
   - `setStepped(false)`, `resume()`.

**Both sides:**

- Any local stop → `BattleAbort(reason)`.
- A `BattleStatus` with `partner_grace_ms` → the UI's `partnerGraceS`.
- `DISCONNECTED`, `FAILED` or `CANCELLED` → `afterBattleAction` with `not-completed`.
- On reconnect during ACTIVE with a live session: `BattleResume{next_frame}`.
- On load, with a battle in a status but no session in memory: `BattleAbort("reloaded")`.

- [ ] **Step 1: Write the failing tests** (`describe('battle client')`). The fake emulator exposes the bytes the flows read. The fake net records sent payloads and lets the test push envelopes.
  - `host flow: a gym leader with the partner online pauses and requests`.
  - `host flow: a non-gym trainer, or the partner offline, changes nothing`.
  - `host flow: a declined or rolled-back battle is never offered again` (Review Focus 1). Decline → resume; the same setup is seen on the next frames → no second request. After the battle exits to the overworld, a new setup is offered again.
  - `host flow: a bad guest struct cancels with the reason and resumes solo`.
  - `host flow: a valid prepare converts, injects and sends the start in chunks, then begins`.
  - `host flow: after the outcome the host continues and is never rolled back, whatever the final status`.
  - `host flow: a disconnect before the outcome rolls back to the pre-battle state`.
  - `guest flow: a guest with one healthy Pokémon sees why it can't join`.
  - `guest flow: accept waits for a safe point, stashes and backs up before sending BattleAccept`.
  - `guest flow: a damaged start is refused, cancelled, and the stash restored`.
  - `guest flow: a forced replacement shows the switch picker and the pick rides in the next own word`.
  - `guest flow: completed → restore, write back, run the evolution; failed → restore only`.
  - `both: a reload with a battle but no session aborts it` (Review Focus 5).
  - `both: a reconnect during the battle sends BattleResume from the current frame`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement `BattleClient`.**
- [ ] **Step 4: Run** `pnpm test` and `pnpm check`. Expected: PASS.
- [ ] **Step 5: Commit.**

```bash
git add apps/web/src/lib/coop/battle-client*
git commit -m "feat(coop): host and guest battle flows"
```

---

### Task 13: Screens and app wiring

**Files:**

- Create:
  - `apps/web/src/lib/ui/BattlePrompt.svelte` (guest Join / Not now; host "Waiting for <partner>… (Fight alone)");
  - `apps/web/src/lib/ui/BattlePicker.svelte` (pick 1–`maxPick`, healthy only);
  - `apps/web/src/lib/ui/BattleBanner.svelte` (turn, bag, waiting, grace countdown);
  - `apps/web/src/lib/ui/SwitchPicker.svelte`.
- Modify: `apps/web/src/routes/+page.svelte`.
- Modify: `docs/testing/iphone.md` (a "Co-op gym battle" check list for Task 15).

**Interfaces:**

- Consumes: `BattleClient` and `BattleUi` (Task 12).

**Copy** (follow the existing look of `RoomPanel` and `CampaignPanel`):

- Host waiting: "Waiting for {partner}… " plus a "Fight alone" button.
- Guest prompt: "{host} wants to fight {leader} together." with "Join" and "Not now". When it can't join, the reason instead of "Join".
- Picker: "Pick up to {maxPick}. One healthy Pokémon stays home."
- Banner:
  - "Your turn" / "Waiting for {partner}…";
  - always: "Items come from {host}'s bag";
  - while behind: "Catching up…";
  - grace: "{partner} disconnected — waiting ({n} s)…".
- Switch picker: "Choose who goes in".
- Ended:
  - win: "Won together!";
  - loss: "Lost. Your Pokémon are home.";
  - not counted: "The battle was called off. Your game is back to just before it."

- [ ] **Step 1: Wire it into `+page.svelte`.**
  - A `BattleClient` is created once the net client and room exist.
  - The display-frame loop calls `onDisplayFrame()` while free-running, and `tickBattle()` instead while `running`.
  - Keyboard and touch input reach `BattleSession` through `localWord()`, not `core.press`, while `running`.
  - The partner overlay and presence sending are off while `running` (ADR 0005: nothing cosmetic during the battle).
- [ ] **Step 2: Run** `pnpm check` and `pnpm lint`. Expected: clean.
- [ ] **Step 3: Write the iPhone check list** in `docs/testing/iphone.md`: the four exit criteria of the spec as numbered steps, each with the expected result.
- [ ] **Step 4: Commit.**

```bash
git add apps/web/src/lib/ui apps/web/src/routes/+page.svelte docs/testing/iphone.md
git commit -m "feat(app): co-op gym battle screens"
```

---

### Task 14: Desktop run over the real server

**Files:**

- Modify: `apps/web/src/routes/+page.svelte`: a dev-only `?corruptChecksumAt=<frame>`, read only under `import.meta.env.DEV` and passed to `BattleClient`.
- Modify: `docs/research/battle-spike.md` (new section "Slice 1 desktop run"), `docs/backlog.md`

- [ ] **Step 1: Two browser profiles on `localhost:5173`** (two users), in one room, server and Postgres running locally (`docs/testing/remote-play.md` for the setup). The host uses `host-trainer.state`'s save. It doesn't have to be a gym leader: for this run only, use a dev-only `?anyTrainer=1`, which makes detection accept Kelly. Gate it on `import.meta.env.DEV`, and the server's gym check on a dev env var `UT_DEV_ANY_TRAINER=1`, with the gym number 0 and no campaign event.
- [ ] **Step 2: Win:** a full battle won. Expected:
  - COMPLETED for both;
  - the guest's Pokémon written back with their new EXP;
  - the host's party clean;
  - a `battles` row;
  - no campaign event with gym 0.

  Record the frames, the checksums and the worst hand-off wait.
- [ ] **Step 3: Disconnect:** close the guest's tab mid-battle.
  - Expected: the host shows the countdown, then DISCONNECTED and a rollback to before the battle. The guest, on reopening, has its stash restored (its backup is in the ring).
  - Then reopen within the grace period in a second run. Expected: "reloaded" FAILED for both (Review Focus 5).
- [ ] **Step 4: Forced mismatch:** `?corruptChecksumAt=120` on the guest. Expected: both stop at 120, the server marks FAILED, and both restore.
- [ ] **Step 5: Record everything in `battle-spike.md`.** Backlog items for anything not passing. Commit.

```bash
git add apps/web/src/routes/+page.svelte apps/server docs
git commit -m "test: slice 1 desktop run over the real server"
```

---

### Task 15: Owner run: phones over Tailscale, and the gym 1 recipe (owner)

The owner and their brother do this; the agent prepares the steps and records the results. It is the spec's exit criteria.

- [ ] **Step 1:** Before the fight, the host saves a state just before talking to gym 1's leader: `gym1-before.state`, in `~/.unbound-fixtures`.
- [ ] **Step 2:** Fight gym 1's leader together over Tailscale (`docs/testing/iphone.md` "Co-op gym battle").
  - Expected: 0 desyncs; the host's badge from its own script; the guest's Pokémon with new EXP.
  - Afterwards, the host saves `gym1-after.state`.
- [ ] **Step 3:** With those two states, verify the gym 1 recipe as `docs/research/gym-recipes.md` describes, and set `gym-1` to `verified` in `recipes.ts` with its evidence row. The guest's badge then arrives in a production build.
- [ ] **Step 4:** The loss, disconnect and forced-mismatch criteria on the phones, as in `iphone.md`.
- [ ] **Step 5:** Record the results in `docs/testing/iphone.md`. Tick the backlog items. Update the roadmap's Phase 4.

---

## Self-review notes

- **Spec coverage:**
  - §1 flow: Tasks 12–13.
  - §2 lockstep: Tasks 7–8.
  - §3 server: Tasks 3–6.
  - §4 clients: Tasks 9–13.
  - §5 spikes: already done; Task 1 adds the one the app's free-running detection needs.
  - §6 protocol: Task 2.
  - Exit criteria: Tasks 14–15.
- **Spec items deliberately not built:**
  - The guest-gone fallback (the AI picks): any disconnect ends the battle before the outcome, so it can't arise in slice 1.
  - Parallel choosing, the guest's own bag, non-gym trainers (non-goals).
- **Calls made here, for the owner to check:**
  - event ID `gym:N`;
  - timeouts: accept/pick 120 s, prepare 60 s, result 30 s;
  - a grace period of 25 s;
  - a catch-up cap of 4;
  - the pick riding in the guest's key word;
  - the dev-only `anyTrainer` flag for the desktop run.
