package gateway

import (
	"context"
	"crypto/rand"
	"fmt"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/protobuf/proto"

	"unbound-together/server/internal/battle"
	"unbound-together/server/internal/campaign"
	"unbound-together/server/internal/db/dbtest"
	pb "unbound-together/server/internal/pb/unbound/v1"
	"unbound-together/server/internal/room"
	"unbound-together/server/internal/session"
	"unbound-together/server/internal/users"
)

const rom = "b4776b82a4c7915d0fadeaa27e013523f99dfd94"

type client struct {
	t       *testing.T
	ws      *websocket.Conn
	lastSeq uint64
}

func startServer(t *testing.T) string {
	t.Helper()
	return serve(t, dbtest.New(t))
}

// serve starts a fresh server (new sessions and room cache) on an existing database.
func serve(t *testing.T, pool *pgxpool.Pool) string {
	url, _ := serveGateway(t, pool)
	return url
}

func serveGateway(t *testing.T, pool *pgxpool.Pool) (string, *Gateway) {
	return serveGatewayAt(t, pool, time.Now)
}

// serveGatewayAt runs the gateway on a clock the test can move (sessions and rooms keep real time).
func serveGatewayAt(t *testing.T, pool *pgxpool.Pool, now func() time.Time) (string, *Gateway) {
	t.Helper()
	sessions := session.NewStore(time.Now)
	rooms := room.New(pool, time.Now, rand.Reader)
	g := New(slog.New(slog.NewTextHandler(io.Discard, nil)), users.NewStore(pool), sessions, rooms, campaign.NewLog(pool),
		battle.NewStore(pool), now, nil)
	srv := httptest.NewServer(g)
	t.Cleanup(srv.Close)
	return "ws" + strings.TrimPrefix(srv.URL, "http"), g
}

func dial(t *testing.T, url string) *client {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.CloseNow() })
	return &client{t: t, ws: ws}
}

func (c *client) send(env *pb.Envelope) {
	c.t.Helper()
	if env.ProtocolVersion == 0 {
		env.ProtocolVersion = 1
	}
	b, _ := proto.Marshal(env)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.ws.Write(ctx, websocket.MessageBinary, b); err != nil {
		c.t.Fatal(err)
	}
}

// recv returns the next envelope, or nil if none arrives within d.
func (c *client) recv(d time.Duration) *pb.Envelope {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), d)
	defer cancel()
	_, b, err := c.ws.Read(ctx)
	if err != nil {
		return nil
	}
	env := &pb.Envelope{}
	if err := proto.Unmarshal(b, env); err != nil {
		c.t.Fatal(err)
	}
	if env.Seq > c.lastSeq {
		c.lastSeq = env.Seq
	}
	return env
}

func (c *client) must(d time.Duration) *pb.Envelope {
	c.t.Helper()
	env := c.recv(d)
	if env == nil {
		c.t.Fatal("expected a message, got none")
	}
	return env
}

func hello(t *testing.T, url, name string) (*client, *pb.HelloAck) {
	return helloAs(t, url, name, "")
}

// helloAs says Hello with a persistent user token ("" for a new player).
func helloAs(t *testing.T, url, name, userToken string) (*client, *pb.HelloAck) {
	t.Helper()
	c := dial(t, url)
	c.send(&pb.Envelope{Payload: &pb.Envelope_Hello{Hello: &pb.Hello{DisplayName: name, RomSha1: rom, UserToken: userToken}}})
	ack := c.must(2 * time.Second).GetHelloAck()
	if ack == nil {
		t.Fatal("expected HelloAck")
	}
	return c, ack
}

// pair returns two clients in one room.
func pair(t *testing.T, url string) (a, b *client, aAck *pb.HelloAck, code string) {
	a, b, aAck, _, code = pairAcks(t, url)
	return a, b, aAck, code
}

func pairAcks(t *testing.T, url string) (a, b *client, aAck, bAck *pb.HelloAck, code string) {
	a, aAck = hello(t, url, "Ash")
	b, bAck = hello(t, url, "Misty")
	a.send(&pb.Envelope{Payload: &pb.Envelope_RoomCreate{RoomCreate: &pb.RoomCreate{}}})
	code = roomStateOf(t, a).GetInviteCode()
	// The creator's CampaignStatus follows its RoomState after two database reads. Wait for
	// it here, or it can land after the join's RoomState and be read by the test as its
	// next message (TestPresenceFloodIsRateLimited failed so in CI, 2026-12-05).
	next(t, a, campaignStatus)
	b.send(&pb.Envelope{Payload: &pb.Envelope_RoomJoin{RoomJoin: &pb.RoomJoin{InviteCode: code}}})
	if n := len(roomStateOf(t, b).GetMembers()); n != 2 {
		t.Fatalf("B sees %d members", n)
	}
	next(t, b, campaignStatus) // a joiner gets the campaign after the room
	if n := len(roomStateOf(t, a).GetMembers()); n != 2 {
		t.Fatalf("A sees %d members", n)
	}
	return a, b, aAck, bAck, code
}

func state(x int32) *pb.Envelope {
	return &pb.Envelope{Payload: &pb.Envelope_PlayerState{PlayerState: &pb.PlayerStateUpdate{MapGroup: 3, MapNum: 1, X: x, Y: 9}}}
}

func TestPresenceGoesToThePartnerOnly(t *testing.T) {
	a, b, _, _ := pair(t, startServer(t))
	a.send(state(12))
	if got := b.must(2 * time.Second).GetPlayerState(); got.GetX() != 12 {
		t.Fatalf("B got %v", got)
	}
	if env := a.recv(200 * time.Millisecond); env != nil {
		t.Fatalf("A got its own presence back: %v", env)
	}
}

func TestPresenceFromSomeoneInNoRoomIsNotRelayed(t *testing.T) {
	url := startServer(t)
	_, b, _, _ := pair(t, url)
	loner, _ := hello(t, url, "Brock")
	loner.send(state(5))
	if env := b.recv(200 * time.Millisecond); env != nil {
		t.Fatalf("B got %v from a non-member", env)
	}
}

func TestWrongMajorVersionIsRejected(t *testing.T) {
	c := dial(t, startServer(t))
	c.send(&pb.Envelope{ProtocolVersion: 2, Payload: &pb.Envelope_Hello{Hello: &pb.Hello{DisplayName: "Ash", RomSha1: rom}}})
	if code := c.must(2 * time.Second).GetError().GetCode(); code != pb.ErrorCode_ERROR_CODE_BAD_VERSION {
		t.Fatalf("code = %v", code)
	}
}

func TestFirstMessageMustAuthenticate(t *testing.T) {
	c := dial(t, startServer(t))
	c.send(&pb.Envelope{Payload: &pb.Envelope_RoomJoin{RoomJoin: &pb.RoomJoin{InviteCode: "ABCDEF"}}})
	if code := c.must(2 * time.Second).GetError().GetCode(); code != pb.ErrorCode_ERROR_CODE_UNAUTHENTICATED {
		t.Fatalf("code = %v", code)
	}
}

func TestPresenceFloodIsRateLimited(t *testing.T) {
	a, b, _, _ := pair(t, startServer(t))
	for i := 0; i < 60; i++ {
		a.send(state(int32(i)))
	}
	got := 0
	for b.recv(300*time.Millisecond) != nil {
		got++
	}
	if got < 15 || got > 22 {
		t.Fatalf("B received %d of 60 updates, want about 20", got)
	}
	if code := a.must(time.Second).GetError().GetCode(); code != pb.ErrorCode_ERROR_CODE_RATE_LIMITED {
		t.Fatalf("A got %v, want RATE_LIMITED", code)
	}
}

func TestResumeKeepsTheRoomAndReplaysMissedMessages(t *testing.T) {
	url := startServer(t)
	a, b, aAck, code := pair(t, url)
	a.ws.Close(websocket.StatusNormalClosure, "phone asleep")
	if p := b.must(2 * time.Second).GetMemberPresence(); p == nil || p.Online {
		t.Fatalf("B should see A go offline, got %v", p)
	}
	// While A is away, B leaves and comes back: A misses two RoomStates.
	b.send(&pb.Envelope{Payload: &pb.Envelope_RoomLeave{RoomLeave: &pb.RoomLeave{}}})
	b.must(2 * time.Second)
	b.send(&pb.Envelope{Payload: &pb.Envelope_RoomJoin{RoomJoin: &pb.RoomJoin{InviteCode: code}}})
	b.must(2 * time.Second)
	next(t, b, campaignStatus)

	a2 := dial(t, url)
	a2.send(&pb.Envelope{Payload: &pb.Envelope_SessionResume{SessionResume: &pb.SessionResume{
		ResumeToken: aAck.ResumeToken, LastSeq: a.lastSeq}}})
	if a2.must(2*time.Second).GetResumeAck() == nil {
		t.Fatal("expected ResumeAck")
	}
	first, second := a2.must(2*time.Second), a2.must(2*time.Second)
	if len(first.GetRoomState().GetMembers()) != 1 || len(second.GetRoomState().GetMembers()) != 2 || second.Seq != first.Seq+1 {
		t.Fatalf("replay = %v then %v", first, second)
	}
	if p := b.must(2 * time.Second).GetMemberPresence(); p == nil || !p.Online {
		t.Fatalf("B should see A come back, got %v", p)
	}
	a2.send(state(7))
	if got := b.must(2 * time.Second).GetPlayerState(); got.GetX() != 7 {
		t.Fatalf("after resume B got %v", got)
	}
}

// A phone that switched network leaves its old socket half-open: never read, never closed.
// The resume must still be answered at once, with replay and live messages in seq order.
func TestResumeOverAHalfOpenConnectionIsPromptAndInOrder(t *testing.T) {
	url := startServer(t)
	a, b, aAck, code := pair(t, url)
	leave := &pb.Envelope{Payload: &pb.Envelope_RoomLeave{RoomLeave: &pb.RoomLeave{}}}
	join := &pb.Envelope{Payload: &pb.Envelope_RoomJoin{RoomJoin: &pb.RoomJoin{InviteCode: code}}}
	b.send(leave) // A misses these two on its dead socket
	b.must(2 * time.Second)
	b.send(join)
	b.must(2 * time.Second)

	a2 := dial(t, url)
	start := time.Now()
	a2.send(&pb.Envelope{Payload: &pb.Envelope_SessionResume{SessionResume: &pb.SessionResume{
		ResumeToken: aAck.ResumeToken, LastSeq: a.lastSeq}}})
	b.send(leave) // a live RoomState racing the replay

	first := a2.must(2 * time.Second)
	if first.GetResumeAck() == nil || time.Since(start) > time.Second {
		t.Fatalf("first message %v after %v; want ResumeAck within 1 s", first, time.Since(start))
	}
	want := a.lastSeq + 1
	for env := a2.recv(500 * time.Millisecond); env != nil; env = a2.recv(500 * time.Millisecond) {
		if env.Seq == 0 {
			continue
		}
		if env.Seq != want {
			t.Fatalf("got seq %d, want %d (replay and live messages out of order)", env.Seq, want)
		}
		want++
	}
	if want != a.lastSeq+4 {
		t.Fatalf("received reliable seqs up to %d, want 3 after %d", want-1, a.lastSeq)
	}
}

func TestSameUserTokenIsOneUserAndTheOldConnectionCloses(t *testing.T) {
	url := startServer(t)
	first, ack := hello(t, url, "Ash")
	if ack.UserId == "" || ack.UserToken == "" {
		t.Fatalf("a new player gets a user id and token: %+v", ack)
	}
	_, again := helloAs(t, url, "Ash", ack.UserToken)
	if again.UserId != ack.UserId || again.UserToken != "" {
		t.Fatalf("same token: user %q token %q, want user %q and no new token", again.UserId, again.UserToken, ack.UserId)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	var err error
	for err == nil {
		_, _, err = first.ws.Read(ctx)
	}
	if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("older connection: err = %v, want close %v (opened elsewhere)", err, websocket.StatusPolicyViolation)
	}
}

// A device that was asleep when the player opened the game elsewhere must not take the
// session back: its resume is answered SESSION_REPLACED, not "unknown session".
func TestResumeOfAReplacedSessionSaysReplaced(t *testing.T) {
	url := startServer(t)
	first, ack := hello(t, url, "Ash")
	first.ws.Close(websocket.StatusNormalClosure, "phone asleep")
	helloAs(t, url, "Ash", ack.UserToken)

	stale := dial(t, url)
	stale.send(&pb.Envelope{Payload: &pb.Envelope_SessionResume{SessionResume: &pb.SessionResume{ResumeToken: ack.ResumeToken}}})
	if e := stale.must(2 * time.Second).GetError(); e.GetCode() != pb.ErrorCode_ERROR_CODE_SESSION_REPLACED {
		t.Fatalf("stale resume: got %v, want SESSION_REPLACED", e)
	}
}

func roomStateOf(t *testing.T, c *client) *pb.RoomState {
	t.Helper()
	for {
		env := c.must(2 * time.Second)
		if st := env.GetRoomState(); st != nil {
			return st
		}
	}
}

func TestReloadRejoinsRoomAutomatically(t *testing.T) {
	url := startServer(t)
	a, _, aAck, code := pair(t, url)
	a.ws.Close(websocket.StatusNormalClosure, "reload")
	again, _ := helloAs(t, url, "Ash", aAck.UserToken)
	st := roomStateOf(t, again)
	if st.InviteCode != code || len(st.Members) != 2 {
		t.Fatalf("after reload: %v; want room %s with 2 members", st, code)
	}
}

// Renaming is a fresh Hello with the same user token and a new name: the partner's
// member list shows the new name, and the player stays in the room.
func TestHelloWithANewNameRenamesForThePartner(t *testing.T) {
	url := startServer(t)
	a, b, aAck, code := pair(t, url)
	a.ws.Close(websocket.StatusNormalClosure, "rename")
	again, _ := helloAs(t, url, "Ashley", aAck.UserToken)
	if st := roomStateOf(t, again); st.InviteCode != code {
		t.Fatalf("renamed player: room %q, want %q", st.InviteCode, code)
	}
	name := ""
	for _, m := range roomStateOf(t, b).Members {
		if m.UserId == aAck.UserId {
			name = m.DisplayName
		}
	}
	if name != "Ashley" {
		t.Fatalf("partner sees %q, want %q", name, "Ashley")
	}
}

func TestServerRestartKeepsRooms(t *testing.T) {
	pool := dbtest.New(t)
	_, _, aAck, code := pair(t, serve(t, pool))
	again, _ := helloAs(t, serve(t, pool), "Ash", aAck.UserToken)
	st := roomStateOf(t, again)
	online := map[string]bool{}
	for _, m := range st.Members {
		online[m.DisplayName] = m.Online
	}
	if st.InviteCode != code || len(online) != 2 || !online["Ash"] || online["Misty"] {
		t.Fatalf("after restart: %v; want room %s, Ash online, Misty offline", st, code)
	}
}

// next returns the next message for which pick is non-nil, skipping others.
func next[T any](t *testing.T, c *client, pick func(*pb.Envelope) T) T {
	t.Helper()
	var zero T
	for {
		env := c.recv(2 * time.Second)
		if env == nil {
			t.Fatalf("no %T arrived", zero)
		}
		if v := pick(env); any(v) != any(zero) {
			return v
		}
	}
}

func campaignEvent(e *pb.Envelope) *pb.CampaignEvent   { return e.GetCampaignEvent() }
func campaignStatus(e *pb.Envelope) *pb.CampaignStatus { return e.GetCampaignStatus() }

func TestOfflineMemberCatchesUp(t *testing.T) {
	url, g := serveGateway(t, dbtest.New(t))
	_, b, _, bAck, code := pairAcks(t, url)
	b.ws.Close(websocket.StatusNormalClosure, "gone for days")
	for i, recipe := range []string{"gym-1", "gym-2"} {
		if _, created, err := g.Emit(context.Background(), code, "gym:"+recipe[4:], recipe); err != nil || !created {
			t.Fatalf("emit %d: created %v, err %v", i, created, err)
		}
	}
	back, _ := helloAs(t, url, "Misty", bAck.UserToken)
	st := next(t, back, campaignStatus)
	if st.HeadVersion != 2 || st.AckedVersion != 0 {
		t.Fatalf("status %v; want head 2, acked 0", st)
	}
	for want := uint64(1); want <= 2; want++ {
		if e := next(t, back, campaignEvent); e.Version != want || e.RecipeId != fmt.Sprintf("gym-%d", want) {
			t.Fatalf("event %v; want version %d", e, want)
		}
	}
}

func TestDuplicateEmitBroadcastsOnce(t *testing.T) {
	url, g := serveGateway(t, dbtest.New(t))
	a, _, _, code := pair(t, url)
	first, _, _ := g.Emit(context.Background(), code, "gym:1", "gym-1")
	again, created, err := g.Emit(context.Background(), code, "gym:1", "gym-1")
	if err != nil || created || again.Version != first.Version {
		t.Fatalf("duplicate emit = %+v, created %v, %v", again, created, err)
	}
	events := 0
	for env := a.recv(500 * time.Millisecond); env != nil; env = a.recv(500 * time.Millisecond) {
		if env.GetCampaignEvent() != nil {
			events++
		}
	}
	if events != 1 {
		t.Fatalf("A received %d CampaignEvents, want 1", events)
	}
}

func TestAckMovesOnlyOwnAck(t *testing.T) {
	url, g := serveGateway(t, dbtest.New(t))
	a, _, aAck, bAck, code := pairAcks(t, url)
	g.Emit(context.Background(), code, "gym:1", "gym-1")
	next(t, a, campaignEvent)
	a.send(&pb.Envelope{Payload: &pb.Envelope_CampaignAck{CampaignAck: &pb.CampaignAck{AppliedVersion: 1}}})
	campaignID, _, _ := g.rooms.CampaignByCode(context.Background(), code)
	deadline := time.Now().Add(2 * time.Second)
	for {
		_, acked, _ := g.campaigns.Status(context.Background(), campaignID, aAck.UserId)
		if acked == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("A's ack was not recorded")
		}
		time.Sleep(20 * time.Millisecond)
	}
	if _, acked, _ := g.campaigns.Status(context.Background(), campaignID, bAck.UserId); acked != 0 {
		t.Fatalf("B's ack = %d, want 0", acked)
	}
}

func TestAckAheadRejected(t *testing.T) {
	a, _, _, _ := pair(t, startServer(t))
	a.send(&pb.Envelope{Payload: &pb.Envelope_CampaignAck{CampaignAck: &pb.CampaignAck{AppliedVersion: 5}}})
	if e := next(t, a, func(e *pb.Envelope) *pb.Error { return e.GetError() }); e.Code != pb.ErrorCode_ERROR_CODE_BAD_MESSAGE {
		t.Fatalf("error %v; want BAD_MESSAGE", e)
	}
}

func TestAckOutsideARoomIsRejected(t *testing.T) {
	a, _ := hello(t, startServer(t), "Ash")
	a.send(&pb.Envelope{Payload: &pb.Envelope_CampaignAck{CampaignAck: &pb.CampaignAck{AppliedVersion: 0}}})
	if e := next(t, a, func(e *pb.Envelope) *pb.Error { return e.GetError() }); e.Code != pb.ErrorCode_ERROR_CODE_NOT_IN_ROOM {
		t.Fatalf("error %v; want NOT_IN_ROOM", e)
	}
}
