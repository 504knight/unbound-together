package gateway

import (
	"bytes"
	"context"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"unbound-together/server/internal/db/dbtest"
	pb "unbound-together/server/internal/pb/unbound/v1"
)

func battleStatus(e *pb.Envelope) *pb.BattleStatus     { return e.GetBattleStatus() }
func battlePrepare(e *pb.Envelope) *pb.BattlePrepare   { return e.GetBattlePrepare() }
func battleStartMsg(e *pb.Envelope) *pb.BattleStart    { return e.GetBattleStart() }
func battleInput(e *pb.Envelope) *pb.BattleInput       { return e.GetBattleInput() }
func battleChecksum(e *pb.Envelope) *pb.BattleChecksum { return e.GetBattleChecksum() }
func errorMsg(e *pb.Envelope) *pb.Error                { return e.GetError() }

// clock is a gateway clock the test can move forward.
type clock struct {
	mu  sync.Mutex
	off time.Duration
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return time.Now().Add(c.off)
}

func (c *clock) advance(d time.Duration) {
	c.mu.Lock()
	c.off += d
	c.mu.Unlock()
}

func waitState(t *testing.T, c *client, want pb.BattleState) *pb.BattleStatus {
	t.Helper()
	for {
		if st := next(t, c, battleStatus); st.State == want {
			return st
		}
	}
}

func env[T any](p T) *pb.Envelope {
	e := &pb.Envelope{}
	switch v := any(p).(type) {
	case *pb.BattleRequest:
		e.Payload = &pb.Envelope_BattleRequest{BattleRequest: v}
	case *pb.BattleAccept:
		e.Payload = &pb.Envelope_BattleAccept{BattleAccept: v}
	case *pb.BattlePrepare:
		e.Payload = &pb.Envelope_BattlePrepare{BattlePrepare: v}
	case *pb.BattleStart:
		e.Payload = &pb.Envelope_BattleStart{BattleStart: v}
	case *pb.BattleInput:
		e.Payload = &pb.Envelope_BattleInput{BattleInput: v}
	case *pb.BattleChecksum:
		e.Payload = &pb.Envelope_BattleChecksum{BattleChecksum: v}
	case *pb.BattleResult:
		e.Payload = &pb.Envelope_BattleResult{BattleResult: v}
	case *pb.BattleAbort:
		e.Payload = &pb.Envelope_BattleAbort{BattleAbort: v}
	case *pb.BattleResume:
		e.Payload = &pb.Envelope_BattleResume{BattleResume: v}
	default:
		panic("unknown battle message")
	}
	return e
}

var (
	monBytes = bytes.Repeat([]byte{7}, 100)
	startSum = bytes.Repeat([]byte{9}, 32)
	slotsSum = bytes.Repeat([]byte{1}, 32)
)

type duel struct {
	host, guest *client
	id          string
	guestID     string
	guestAck    *pb.HelloAck
	url         string
	pool        *pgxpool.Pool
	g           *Gateway
	clock       *clock
}

// requested starts a gym 1 battle from host a to guest b, in REQUESTED.
func requested(t *testing.T) *duel {
	t.Helper()
	pool := dbtest.New(t)
	clk := &clock{}
	url, g := serveGatewayAt(t, pool, clk.now)
	a, b, _, bAck, _ := pairAcks(t, url)
	a.send(env(&pb.BattleRequest{TrainerId: 0x006}))
	st := waitState(t, a, pb.BattleState_BATTLE_STATE_REQUESTED)
	if st.Gym != 1 {
		t.Fatalf("gym %d", st.Gym)
	}
	waitState(t, b, pb.BattleState_BATTLE_STATE_REQUESTED)
	return &duel{host: a, guest: b, id: st.BattleId, guestID: bAck.UserId, guestAck: bAck, url: url, pool: pool, g: g, clock: clk}
}

// active takes a requested battle to ACTIVE with a two-chunk start.
func active(t *testing.T) *duel {
	t.Helper()
	d := requested(t)
	d.guest.send(env(&pb.BattleAccept{BattleId: d.id}))
	d.guest.send(env(&pb.BattlePrepare{BattleId: d.id, Mons: [][]byte{monBytes}, Rules: &pb.GuestRules{LevelCap: 20}}))
	if got := next(t, d.host, battlePrepare); !bytes.Equal(got.Mons[0], monBytes) {
		t.Fatal("prepare relayed with other bytes")
	}
	for i, data := range [][]byte{{1, 2, 3}, {4, 5}} {
		d.host.send(env(&pb.BattleStart{BattleId: d.id, Index: uint32(i), Count: 2, TotalSize: 5, Sha256: startSum,
			EpochMs: 1767225600000, Data: data}))
	}
	for i := uint32(0); i < 2; i++ {
		if got := next(t, d.guest, battleStartMsg); got.Index != i {
			t.Fatalf("chunk %d arrived as %d", i, got.Index)
		}
	}
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_ACTIVE)
	waitState(t, d.guest, pb.BattleState_BATTLE_STATE_ACTIVE)
	return d
}

// play sends host frames 0-99 and guest frames 100-149, and checksums at 60, 120 and 150.
func (d *duel) play(t *testing.T) {
	t.Helper()
	d.host.send(env(&pb.BattleInput{BattleId: d.id, FirstFrame: 0, Keys: make([]uint32, 100)}))
	if got := next(t, d.guest, battleInput); got.FirstFrame != 0 || len(got.Keys) != 100 {
		t.Fatalf("guest got input %v", got)
	}
	d.guest.send(env(&pb.BattleInput{BattleId: d.id, FirstFrame: 100, Keys: make([]uint32, 50)}))
	if got := next(t, d.host, battleInput); got.FirstFrame != 100 {
		t.Fatalf("host got input %v", got)
	}
	for _, f := range []uint32{60, 120, 150} {
		for _, c := range []*client{d.host, d.guest} {
			c.send(env(&pb.BattleChecksum{BattleId: d.id, Frame: f, Sha1: bytes.Repeat([]byte{3}, 20)}))
		}
	}
	next(t, d.host, battleChecksum)
}

func (d *duel) results(hostOutcome, guestOutcome uint32, guestSlots []byte) {
	d.host.send(env(&pb.BattleResult{BattleId: d.id, Outcome: hostOutcome, TrainerId: 0x006, EndFrame: 150, SlotsSha256: slotsSum}))
	d.guest.send(env(&pb.BattleResult{BattleId: d.id, Outcome: guestOutcome, TrainerId: 0x006, EndFrame: 150, SlotsSha256: guestSlots}))
}

func (d *duel) row(t *testing.T) string {
	t.Helper()
	var state string
	if err := d.pool.QueryRow(context.Background(), "SELECT state FROM battles WHERE id = $1", d.id).Scan(&state); err != nil {
		t.Fatal(err)
	}
	return state
}

// noCampaignEvent drains c for a moment and fails on any CampaignEvent.
func noCampaignEvent(t *testing.T, c *client) {
	t.Helper()
	for e := c.recv(300 * time.Millisecond); e != nil; e = c.recv(300 * time.Millisecond) {
		if e.GetCampaignEvent() != nil {
			t.Fatalf("unexpected campaign event %v", e.GetCampaignEvent())
		}
	}
}

func TestBattleRequestForANonGymTrainerIsRefused(t *testing.T) {
	a, _, _, _ := pair(t, startServer(t))
	a.send(env(&pb.BattleRequest{TrainerId: 0x123}))
	if code := next(t, a, errorMsg).Code; code != pb.ErrorCode_ERROR_CODE_BAD_MESSAGE {
		t.Fatalf("code %v", code)
	}
}

func TestBattleRequestWithThePartnerOfflineIsRefused(t *testing.T) {
	a, b, _, _ := pair(t, startServer(t))
	b.ws.CloseNow()
	for {
		if p := a.must(2 * time.Second).GetMemberPresence(); p != nil && !p.Online {
			break
		}
	}
	a.send(env(&pb.BattleRequest{TrainerId: 0x006}))
	if code := next(t, a, errorMsg).Code; code != pb.ErrorCode_ERROR_CODE_BAD_MESSAGE {
		t.Fatalf("code %v", code)
	}
}

func TestFullBattleRelaysAndEmitsTheGym(t *testing.T) {
	d := active(t)
	d.play(t)
	d.results(1, 1, slotsSum)
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_COMPLETED)
	waitState(t, d.guest, pb.BattleState_BATTLE_STATE_COMPLETED)
	for _, c := range []*client{d.host, d.guest} {
		if e := next(t, c, campaignEvent); e.RecipeId != "gym-1" || e.EventId != "gym:1" {
			t.Fatalf("event %v", e)
		}
	}
	if s := d.row(t); s != "BATTLE_STATE_COMPLETED" {
		t.Fatalf("row %s", s)
	}
}

func TestALostBattleEmitsNothing(t *testing.T) {
	d := active(t)
	d.play(t)
	d.results(2, 2, slotsSum)
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_COMPLETED)
	noCampaignEvent(t, d.host)
}

func TestMismatchedResultsFailAndEmitNothing(t *testing.T) {
	d := active(t)
	d.play(t)
	d.results(1, 1, bytes.Repeat([]byte{2}, 32))
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_FAILED)
	waitState(t, d.guest, pb.BattleState_BATTLE_STATE_FAILED)
	noCampaignEvent(t, d.host)
	if s := d.row(t); s != "BATTLE_STATE_FAILED" {
		t.Fatalf("row %s", s)
	}
}

func TestBattleInputsAreNotInTheResumeRing(t *testing.T) {
	d := active(t)
	// 300 frames, in batches of 10 as a client sends them.
	for i := 0; i < 30; i++ {
		d.host.send(env(&pb.BattleInput{BattleId: d.id, FirstFrame: uint32(i * 10), Keys: make([]uint32, 10)}))
	}
	for i := 0; i < 30; i++ {
		next(t, d.guest, battleInput)
	}
	sess, ok := d.g.sessions.ByUser(d.guestID)
	if !ok {
		t.Fatal("no guest session")
	}
	msgs, _ := sess.Ring.Since(0)
	for _, m := range msgs {
		if m.GetBattleInput() != nil || m.GetBattleChecksum() != nil || m.GetBattleStart() != nil {
			t.Fatalf("ring holds %T", m.Payload)
		}
	}
}

func TestBattleInputRateAllowsSixtyPerSecond(t *testing.T) {
	d := active(t)
	for i := 0; i < 120; i++ {
		d.host.send(env(&pb.BattleInput{BattleId: d.id, FirstFrame: uint32(i), Keys: []uint32{1}}))
	}
	for i := 0; i < 120; i++ {
		next(t, d.guest, battleInput)
	}
	for e := d.host.recv(200 * time.Millisecond); e != nil; e = d.host.recv(200 * time.Millisecond) {
		if e.GetError().GetCode() == pb.ErrorCode_ERROR_CODE_RATE_LIMITED {
			t.Fatal("rate limited")
		}
	}
}

func TestPromptTimeoutCancels(t *testing.T) {
	d := requested(t)
	d.clock.advance(31 * time.Second)
	d.g.TickBattles(context.Background())
	if st := waitState(t, d.host, pb.BattleState_BATTLE_STATE_CANCELLED); st.Reason != "no answer" {
		t.Fatalf("reason %q", st.Reason)
	}
	waitState(t, d.guest, pb.BattleState_BATTLE_STATE_CANCELLED)
}

func TestABattleMessageForAnotherBattleIsRefused(t *testing.T) {
	d := requested(t)
	d.guest.send(env(&pb.BattleAccept{BattleId: "not-this-one"}))
	if code := next(t, d.guest, errorMsg).Code; code != pb.ErrorCode_ERROR_CODE_NO_BATTLE {
		t.Fatalf("code %v", code)
	}
}

// waitGrace returns the next status whose partner_grace_ms satisfies ok.
func waitGrace(t *testing.T, c *client, ok func(uint32) bool) *pb.BattleStatus {
	t.Helper()
	for {
		if st := next(t, c, battleStatus); ok(st.PartnerGraceMs) {
			return st
		}
	}
}

// resumeGuest reconnects the guest's session on a new socket.
func (d *duel) resumeGuest(t *testing.T) *client {
	t.Helper()
	g2 := dial(t, d.url)
	g2.send(&pb.Envelope{Payload: &pb.Envelope_SessionResume{SessionResume: &pb.SessionResume{
		ResumeToken: d.guestAck.ResumeToken, LastSeq: d.guest.lastSeq}}})
	if g2.must(2*time.Second).GetResumeAck() == nil {
		t.Fatal("expected ResumeAck")
	}
	return g2
}

func TestPartnerDropDuringActiveStartsGraceThenDisconnects(t *testing.T) {
	d := active(t)
	d.guest.ws.CloseNow()
	if st := waitGrace(t, d.host, func(ms uint32) bool { return ms > 0 }); st.PartnerGraceMs < 24000 {
		t.Fatalf("grace %d ms", st.PartnerGraceMs)
	}
	d.clock.advance(26 * time.Second)
	d.g.TickBattles(context.Background())
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_DISCONNECTED)
	waitState(t, d.resumeGuest(t), pb.BattleState_BATTLE_STATE_DISCONNECTED)
	if s := d.row(t); s != "BATTLE_STATE_DISCONNECTED" {
		t.Fatalf("row %s", s)
	}
}

func TestResumeWithinGraceReplaysThePartnersInputs(t *testing.T) {
	d := active(t)
	d.guest.ws.CloseNow()
	waitGrace(t, d.host, func(ms uint32) bool { return ms > 0 })
	d.host.send(env(&pb.BattleInput{BattleId: d.id, FirstFrame: 0, Keys: make([]uint32, 100)}))
	g2 := d.resumeGuest(t)
	waitGrace(t, d.host, func(ms uint32) bool { return ms == 0 })
	g2.send(env(&pb.BattleResume{BattleId: d.id, NextFrame: 40}))
	got := next(t, g2, battleInput)
	if got.FirstFrame != 40 || got.FirstFrame+uint32(len(got.Keys))-1 != 99 {
		t.Fatalf("replayed %d..+%d", got.FirstFrame, len(got.Keys))
	}
}

// A reloaded page has no emulator state to resume from: it learns of the battle from the
// status pushed after Hello, and aborts it.
func TestAReconnectWithNoBattleInMemoryAbortsIt(t *testing.T) {
	d := active(t)
	g2, _ := helloAs(t, d.url, "Misty", d.guestAck.UserToken)
	st := waitState(t, g2, pb.BattleState_BATTLE_STATE_ACTIVE)
	g2.send(env(&pb.BattleAbort{BattleId: st.BattleId, Reason: "reloaded"}))
	if st := waitState(t, d.host, pb.BattleState_BATTLE_STATE_FAILED); st.Reason != "reloaded" {
		t.Fatalf("reason %q", st.Reason)
	}
	waitState(t, g2, pb.BattleState_BATTLE_STATE_FAILED)
}

func TestOfflineBeforeActiveCancels(t *testing.T) {
	d := requested(t)
	d.guest.send(env(&pb.BattleAccept{BattleId: d.id}))
	waitState(t, d.host, pb.BattleState_BATTLE_STATE_ACCEPTED)
	d.guest.ws.CloseNow()
	if st := waitState(t, d.host, pb.BattleState_BATTLE_STATE_CANCELLED); st.Reason != "guest went offline" {
		t.Fatalf("reason %q", st.Reason)
	}
}

func TestLeavingTheRoomEndsItsBattle(t *testing.T) {
	d := active(t)
	d.guest.send(&pb.Envelope{Payload: &pb.Envelope_RoomLeave{RoomLeave: &pb.RoomLeave{}}})
	if st := waitState(t, d.host, pb.BattleState_BATTLE_STATE_FAILED); st.Reason != "guest left the room" {
		t.Fatalf("reason %q", st.Reason)
	}
	waitState(t, d.guest, pb.BattleState_BATTLE_STATE_FAILED)
	if s := d.row(t); s != "BATTLE_STATE_FAILED" {
		t.Fatalf("row %s", s)
	}
}
