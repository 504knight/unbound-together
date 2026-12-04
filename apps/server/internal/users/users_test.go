package users

import (
	"context"
	"testing"

	"unbound-together/server/internal/db/dbtest"
)

func TestEnsureCreatesThenRecognisesAUser(t *testing.T) {
	s := NewStore(dbtest.New(t))
	ctx := context.Background()
	u, token, err := s.Ensure(ctx, "", "Ash")
	if err != nil || u.ID == "" || u.DisplayName != "Ash" || len(token) < 43 {
		t.Fatalf("Ensure(\"\") = %+v, %q, %v", u, token, err)
	}
	again, newToken, err := s.Ensure(ctx, token, "Ash K")
	if err != nil || again.ID != u.ID || again.DisplayName != "Ash K" || newToken != "" {
		t.Fatalf("Ensure(token) = %+v, %q, %v; want same user, new name, no new token", again, newToken, err)
	}
}

func TestUnknownTokenMakesANewUser(t *testing.T) {
	s := NewStore(dbtest.New(t))
	ctx := context.Background()
	a, _, _ := s.Ensure(ctx, "", "Ash")
	b, token, err := s.Ensure(ctx, "not-a-real-token", "Misty")
	if err != nil || b.ID == a.ID || token == "" || token == "not-a-real-token" {
		t.Fatalf("Ensure(unknown) = %+v, %q, %v", b, token, err)
	}
}

func TestOnlyTheTokenHashIsStored(t *testing.T) {
	pool := dbtest.New(t)
	s := NewStore(pool)
	_, token, _ := s.Ensure(context.Background(), "", "Ash")
	var n int
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM users WHERE token_hash = $1", []byte(token)).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatal("the raw token is stored")
	}
}
