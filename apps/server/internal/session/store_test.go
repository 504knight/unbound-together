package session

import (
	"errors"
	"strings"
	"testing"
	"time"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

const rom = "b4776b82a4c7915d0fadeaa27e013523f99dfd94"

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func TestCreateValidatesNameAndRom(t *testing.T) {
	s := NewStore(time.Now)
	for _, name := range []string{"", "   ", strings.Repeat("é", 21)} {
		if _, _, _, err := s.Create("u1", name, rom); !errors.Is(err, ErrBadName) {
			t.Errorf("Create(%q) err = %v, want ErrBadName", name, err)
		}
	}
	if _, _, _, err := s.Create("u-ash", "Ash", "NOTAHASH"); !errors.Is(err, ErrBadRom) {
		t.Errorf("bad rom err = %v", err)
	}
	sess, _, _, err := s.Create("u-ash", "  Ash  ", rom)
	if err != nil || sess.DisplayName != "Ash" || sess.RomSHA1 != rom {
		t.Fatalf("Create = %+v, %v", sess, err)
	}
}

func TestTokensAreOpaqueAndStoredHashed(t *testing.T) {
	s := NewStore(time.Now)
	sess, token, resume, err := s.Create("u-ash", "Ash", rom)
	if err != nil {
		t.Fatal(err)
	}
	if len(token) < 43 || token == resume {
		t.Fatalf("token %q resume %q", token, resume)
	}
	if got, ok := s.ByToken(token); !ok || got != sess {
		t.Fatal("ByToken(token) should find the session")
	}
	h := hashToken(token)
	if _, ok := s.ByToken(string(h[:])); ok {
		t.Fatal("the stored hash must not work as a token")
	}
}

func TestResumeReplaysMissedMessagesInOrder(t *testing.T) {
	c := &clock{time.Unix(0, 0)}
	s := NewStore(c.now)
	sess, _, resume, _ := s.Create("u-ash", "Ash", rom)
	for i := 0; i < 4; i++ {
		sess.Ring.Push(&pb.Envelope{})
	}
	s.Disconnected(sess.ID)
	c.t = c.t.Add(time.Minute)
	got, missed, err := s.Resume(resume, 2)
	if err != nil || got != sess || len(missed) != 2 || missed[0].Seq != 3 || missed[1].Seq != 4 {
		t.Fatalf("Resume = %v, %d missed, %v", got, len(missed), err)
	}
}

func TestResumeExpiresAfterGrace(t *testing.T) {
	c := &clock{time.Unix(0, 0)}
	s := NewStore(c.now)
	sess, _, resume, _ := s.Create("u-ash", "Ash", rom)
	s.Disconnected(sess.ID)
	c.t = c.t.Add(ResumeGrace + time.Second)
	if _, _, err := s.Resume(resume, 0); !errors.Is(err, ErrResumeExpired) {
		t.Fatalf("err = %v, want ErrResumeExpired", err)
	}
	if _, _, err := s.Resume("nonsense", 0); !errors.Is(err, ErrUnknownToken) {
		t.Fatalf("unknown token err = %v", err)
	}
}

func TestSweepDropsOnlyExpiredSessions(t *testing.T) {
	c := &clock{time.Unix(0, 0)}
	s := NewStore(c.now)
	gone, token1, _, _ := s.Create("u-ash", "Ash", rom)
	kept, token2, _, _ := s.Create("u-misty", "Misty", rom)
	s.Disconnected(gone.ID)
	c.t = c.t.Add(ResumeGrace + time.Second)
	s.Disconnected(kept.ID)
	if removed := s.Sweep(); len(removed) != 1 || removed[0] != gone.UserID {
		t.Fatalf("Sweep removed %v", removed)
	}
	if _, ok := s.ByToken(token1); ok {
		t.Fatal("expired session still found")
	}
	if _, ok := s.ByToken(token2); !ok {
		t.Fatal("session within grace was dropped")
	}
}

func TestByID(t *testing.T) {
	s := NewStore(time.Now)
	sess, _, _, _ := s.Create("u-ash", "Ash", rom)
	if got, ok := s.ByID(sess.ID); !ok || got != sess {
		t.Fatal("ByID should find the session")
	}
	if _, ok := s.ByID("nope"); ok {
		t.Fatal("ByID found a session that does not exist")
	}
}

func TestResumeThatLostMessagesRemovesTheSession(t *testing.T) {
	s := NewStore(time.Now)
	sess, token, resume, _ := s.Create("u-ash", "Ash", rom)
	for i := 0; i < RingSize+5; i++ {
		sess.Ring.Push(&pb.Envelope{})
	}
	s.Disconnected(sess.ID)
	if _, _, err := s.Resume(resume, 1); !errors.Is(err, ErrResumeExpired) {
		t.Fatalf("err = %v, want ErrResumeExpired", err)
	}
	if _, ok := s.ByToken(token); ok {
		t.Fatal("a session that can't be resumed must be removed, not left online")
	}
}

func TestCreateReplacesTheUsersOlderSession(t *testing.T) {
	s := NewStore(time.Now)
	old, oldToken, oldResume, _ := s.Create("u-ash", "Ash", rom)
	sess, _, _, err := s.Create("u-ash", "Ash", rom)
	if err != nil || sess == old || sess.UserID != "u-ash" {
		t.Fatalf("second Create = %+v, %v", sess, err)
	}
	if got, ok := s.ByUser("u-ash"); !ok || got != sess {
		t.Fatal("ByUser should return the newest session")
	}
	if _, ok := s.ByToken(oldToken); ok {
		t.Fatal("the replaced session's token still works")
	}
	if _, _, err := s.Resume(oldResume, 0); !errors.Is(err, ErrSessionReplaced) {
		t.Fatalf("resuming the replaced session: err = %v, want ErrSessionReplaced", err)
	}
}

func TestReplacedTokensAreForgottenAfterAWhile(t *testing.T) {
	c := &clock{time.Unix(0, 0)}
	s := NewStore(c.now)
	_, _, oldResume, _ := s.Create("u-ash", "Ash", rom)
	s.Create("u-ash", "Ash", rom)
	c.t = c.t.Add(ReplacedMemory + time.Second)
	s.Sweep()
	if _, _, err := s.Resume(oldResume, 0); !errors.Is(err, ErrUnknownToken) {
		t.Fatalf("err = %v, want ErrUnknownToken once the tombstone is swept", err)
	}
}
