package room

import (
	"context"
	"crypto/rand"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"unbound-together/server/internal/db/dbtest"
	"unbound-together/server/internal/users"
)

const rom = "b4776b82a4c7915d0fadeaa27e013523f99dfd94"

var ctx = context.Background()

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

type fixture struct {
	r    *Rooms
	c    *clock
	pool *pgxpool.Pool
	us   *users.Store
}

func setup(t *testing.T) *fixture {
	pool := dbtest.New(t)
	c := &clock{time.Unix(0, 0)}
	return &fixture{r: New(pool, c.now, rand.Reader), c: c, pool: pool, us: users.NewStore(pool)}
}

func (f *fixture) member(t *testing.T, name, romSHA1 string) Member {
	t.Helper()
	u, _, err := f.us.Ensure(ctx, "", name)
	if err != nil {
		t.Fatal(err)
	}
	return Member{UserID: u.ID, Name: name, RomSHA1: romSHA1}
}

func TestCreateAndJoinByCaseInsensitiveCode(t *testing.T) {
	f := setup(t)
	ash, misty := f.member(t, "Ash", rom), f.member(t, "Misty", rom)
	room, err := f.r.Create(ctx, ash)
	if err != nil {
		t.Fatal(err)
	}
	if len(room.Code) != 6 || strings.ContainsAny(room.Code, "01OIL") || room.CampaignID == "" {
		t.Fatalf("room %+v", room)
	}
	if _, err := f.r.Join(ctx, misty, strings.ToLower(room.Code)); err != nil {
		t.Fatal(err)
	}
	state, ids, ok := f.r.StateFor(ash.UserID)
	if !ok || len(state.Members) != 2 || len(ids) != 2 {
		t.Fatalf("state %v ids %v", state, ids)
	}
	if p, ok := f.r.Partner(ash.UserID); !ok || p != misty.UserID {
		t.Fatalf("Partner = %q, %v", p, ok)
	}
	if id, ok := f.r.CampaignFor(misty.UserID); !ok || id != room.CampaignID {
		t.Fatalf("CampaignFor = %q, %v; want %q", id, ok, room.CampaignID)
	}
}

func TestJoinRejections(t *testing.T) {
	f := setup(t)
	room, _ := f.r.Create(ctx, f.member(t, "Ash", rom))
	if _, err := f.r.Join(ctx, f.member(t, "Misty", rom), room.Code); err != nil {
		t.Fatal(err)
	}
	if _, err := f.r.Join(ctx, f.member(t, "Brock", rom), room.Code); !errors.Is(err, ErrFull) {
		t.Fatalf("third join err = %v, want ErrFull", err)
	}
	other, _ := f.r.Create(ctx, f.member(t, "Gary", rom))
	odd := f.member(t, "Odd", strings.Repeat("a", 40))
	if _, err := f.r.Join(ctx, odd, other.Code); !errors.Is(err, ErrRomMismatch) {
		t.Fatalf("rom mismatch err = %v", err)
	}
	if _, err := f.r.Join(ctx, odd, "ZZZZZZ"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown code err = %v", err)
	}
}

func TestConcurrentJoinsNeverMakeThree(t *testing.T) {
	f := setup(t)
	room, _ := f.r.Create(ctx, f.member(t, "Ash", rom))
	joiners := []Member{f.member(t, "Misty", rom), f.member(t, "Brock", rom), f.member(t, "Gary", rom)}
	errs := make(chan error, len(joiners))
	for _, m := range joiners {
		go func() { _, err := f.r.Join(ctx, m, room.Code); errs <- err }()
	}
	ok := 0
	for range joiners {
		if <-errs == nil {
			ok++
		}
	}
	var n int
	f.pool.QueryRow(ctx, "SELECT count(*) FROM room_members").Scan(&n)
	if ok != 1 || n != 2 {
		t.Fatalf("%d joins succeeded, %d members; want 1 and 2", ok, n)
	}
}

func TestPartnerOnlyForAPairedMember(t *testing.T) {
	f := setup(t)
	ash, misty := f.member(t, "Ash", rom), f.member(t, "Misty", rom)
	if _, ok := f.r.Partner(ash.UserID); ok {
		t.Fatal("a player in no room has no partner")
	}
	room, _ := f.r.Create(ctx, ash)
	if _, ok := f.r.Partner(ash.UserID); ok {
		t.Fatal("a lone member has no partner")
	}
	f.r.Join(ctx, misty, room.Code)
	if err := f.r.Leave(ctx, misty.UserID); err != nil {
		t.Fatal(err)
	}
	if _, ok := f.r.Partner(ash.UserID); ok {
		t.Fatal("partner left")
	}
	if _, _, ok := f.r.StateFor(ash.UserID); !ok {
		t.Fatal("the remaining member is still in the room")
	}
}

func TestSetOnlineNotifiesThePartner(t *testing.T) {
	f := setup(t)
	ash, misty := f.member(t, "Ash", rom), f.member(t, "Misty", rom)
	room, _ := f.r.Create(ctx, ash)
	f.r.Join(ctx, misty, room.Code)
	if notify := f.r.SetOnline(ash.UserID, false); len(notify) != 1 || notify[0] != misty.UserID {
		t.Fatalf("notify %v", notify)
	}
	state, _, _ := f.r.StateFor(misty.UserID)
	for _, m := range state.Members {
		if m.UserId == ash.UserID && m.Online {
			t.Fatal("Ash should show offline")
		}
	}
}

func TestRestoreAfterRestart(t *testing.T) {
	f := setup(t)
	ash, misty := f.member(t, "Ash", rom), f.member(t, "Misty", rom)
	room, _ := f.r.Create(ctx, ash)
	f.r.Join(ctx, misty, room.Code)

	restarted := New(f.pool, f.c.now, rand.Reader)
	got, ok, err := restarted.Restore(ctx, ash)
	if err != nil || !ok || got.Code != room.Code || got.CampaignID != room.CampaignID {
		t.Fatalf("Restore = %+v, %v, %v", got, ok, err)
	}
	state, _, _ := restarted.StateFor(ash.UserID)
	online := map[string]bool{}
	for _, m := range state.Members {
		online[m.DisplayName] = m.Online
	}
	if len(online) != 2 || !online["Ash"] || online["Misty"] {
		t.Fatalf("members after restart %v; want Ash online, Misty offline", online)
	}
	if p, ok := restarted.Partner(ash.UserID); !ok || p != misty.UserID {
		t.Fatalf("Partner after restart = %q, %v", p, ok)
	}
	if _, ok, _ := restarted.Restore(ctx, f.member(t, "Brock", rom)); ok {
		t.Fatal("a player in no room restored a room")
	}
	if _, _, err := restarted.Restore(ctx, Member{UserID: misty.UserID, Name: "Misty", RomSHA1: strings.Repeat("a", 40)}); !errors.Is(err, ErrRomMismatch) {
		t.Fatalf("restore with another ROM: err = %v, want ErrRomMismatch", err)
	}
}

func TestLeaveKeepsCampaign(t *testing.T) {
	f := setup(t)
	room, _ := f.r.Create(ctx, f.member(t, "Ash", rom))
	if err := f.r.Leave(ctx, room.members[0].id); err != nil {
		t.Fatal(err)
	}
	joined, err := f.r.Join(ctx, f.member(t, "Misty", rom), room.Code)
	if err != nil || joined.CampaignID != room.CampaignID {
		t.Fatalf("join after leave = %+v, %v; want campaign %q", joined, err, room.CampaignID)
	}
}

func TestSweepEvictsOnlyIdleRoomsFromMemory(t *testing.T) {
	f := setup(t)
	ash, misty := f.member(t, "Ash", rom), f.member(t, "Misty", rom)
	idle, _ := f.r.Create(ctx, ash)
	f.r.SetOnline(ash.UserID, false)
	f.c.t = f.c.t.Add(EmptyRoomTTL - time.Minute)
	busy, _ := f.r.Create(ctx, misty)
	f.c.t = f.c.t.Add(time.Minute + time.Second)
	f.r.Sweep()
	if _, ok := f.r.byCode[idle.Code]; ok {
		t.Fatal("a room with nobody online for the TTL is still cached")
	}
	if _, ok := f.r.byCode[busy.Code]; !ok {
		t.Fatal("a room with an online member was evicted")
	}
	if got, ok, err := f.r.Restore(ctx, ash); err != nil || !ok || got.Code != idle.Code {
		t.Fatalf("an evicted room must still restore from Postgres: %+v, %v, %v", got, ok, err)
	}
}
