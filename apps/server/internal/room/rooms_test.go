package room

import (
	"crypto/rand"
	"errors"
	"strings"
	"testing"
	"time"

	"unbound-together/server/internal/session"
)

const rom = "b4776b82a4c7915d0fadeaa27e013523f99dfd94"

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func newSession(t *testing.T, store *session.Store, name, romSHA1 string) *session.Session {
	t.Helper()
	s, _, _, err := store.Create("u-"+name, name, romSHA1)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func setup(t *testing.T) (*Rooms, *clock, *session.Store) {
	c := &clock{time.Unix(0, 0)}
	return New(c.now, rand.Reader), c, session.NewStore(c.now)
}

func TestCreateAndJoinByCaseInsensitiveCode(t *testing.T) {
	r, _, store := setup(t)
	ash, misty := newSession(t, store, "Ash", rom), newSession(t, store, "Misty", rom)
	room, err := r.Create(ash)
	if err != nil {
		t.Fatal(err)
	}
	if len(room.Code) != 6 || strings.ContainsAny(room.Code, "01OIL") {
		t.Fatalf("code %q", room.Code)
	}
	if _, err := r.Join(misty, strings.ToLower(room.Code)); err != nil {
		t.Fatal(err)
	}
	state, ids, ok := r.StateFor(ash.UserID)
	if !ok || len(state.Members) != 2 || len(ids) != 2 {
		t.Fatalf("state %v ids %v", state, ids)
	}
	if p, ok := r.Partner(ash.UserID); !ok || p != misty.UserID {
		t.Fatalf("Partner = %q, %v", p, ok)
	}
}

func TestJoinRejections(t *testing.T) {
	r, _, store := setup(t)
	ash := newSession(t, store, "Ash", rom)
	room, _ := r.Create(ash)
	if _, err := r.Join(newSession(t, store, "Misty", rom), room.Code); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Join(newSession(t, store, "Brock", rom), room.Code); !errors.Is(err, ErrFull) {
		t.Fatalf("third join err = %v, want ErrFull", err)
	}
	other, _ := r.Create(newSession(t, store, "Gary", rom))
	odd := newSession(t, store, "Odd", strings.Repeat("a", 40))
	if _, err := r.Join(odd, other.Code); !errors.Is(err, ErrRomMismatch) {
		t.Fatalf("rom mismatch err = %v", err)
	}
	if _, err := r.Join(odd, "ZZZZZZ"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown code err = %v", err)
	}
}

func TestPartnerOnlyForAPairedMember(t *testing.T) {
	r, _, store := setup(t)
	ash, misty := newSession(t, store, "Ash", rom), newSession(t, store, "Misty", rom)
	if _, ok := r.Partner(ash.UserID); ok {
		t.Fatal("a session in no room has no partner")
	}
	room, _ := r.Create(ash)
	if _, ok := r.Partner(ash.UserID); ok {
		t.Fatal("a lone member has no partner")
	}
	r.Join(misty, room.Code)
	r.Leave(misty.UserID)
	if _, ok := r.Partner(ash.UserID); ok {
		t.Fatal("partner left")
	}
	if _, _, ok := r.StateFor(ash.UserID); !ok {
		t.Fatal("the remaining member is still in the room")
	}
}

func TestSetOnlineNotifiesThePartner(t *testing.T) {
	r, _, store := setup(t)
	ash, misty := newSession(t, store, "Ash", rom), newSession(t, store, "Misty", rom)
	room, _ := r.Create(ash)
	r.Join(misty, room.Code)
	if notify := r.SetOnline(ash.UserID, false); len(notify) != 1 || notify[0] != misty.UserID {
		t.Fatalf("notify %v", notify)
	}
	state, _, _ := r.StateFor(misty.UserID)
	for _, m := range state.Members {
		if m.UserId == ash.UserID && m.Online {
			t.Fatal("Ash should show offline")
		}
	}
}

func TestSweepRemovesRoomsEmptyForTTL(t *testing.T) {
	r, c, store := setup(t)
	ash, misty := newSession(t, store, "Ash", rom), newSession(t, store, "Misty", rom)
	old, _ := r.Create(ash)
	r.Leave(ash.UserID)
	c.t = c.t.Add(EmptyRoomTTL - time.Minute)
	young, _ := r.Create(misty)
	r.Leave(misty.UserID)
	c.t = c.t.Add(time.Minute + time.Second)
	r.Sweep()
	if _, err := r.Join(newSession(t, store, "Brock", rom), old.Code); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired room still joinable: %v", err)
	}
	if _, err := r.Join(newSession(t, store, "Gary", rom), young.Code); err != nil {
		t.Fatalf("young empty room was removed: %v", err)
	}
}
