package campaign

import (
	"context"
	"errors"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"unbound-together/server/internal/db/dbtest"
	"unbound-together/server/internal/users"
)

var ctx = context.Background()

func newCampaign(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(ctx, "INSERT INTO campaigns (rom_sha1) VALUES ('x') RETURNING id::text").Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func newUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	u, _, err := users.NewStore(pool).Ensure(ctx, "", "Ash")
	if err != nil {
		t.Fatal(err)
	}
	return u.ID
}

func TestDuplicateAppendReturnsTheFirstEvent(t *testing.T) {
	pool := dbtest.New(t)
	l, c := NewLog(pool), newCampaign(t, pool)
	first, created, err := l.Append(ctx, c, "gym:1", "gym-1")
	if err != nil || !created || first.Version != 1 {
		t.Fatalf("first append = %+v, %v, %v", first, created, err)
	}
	again, created, err := l.Append(ctx, c, "gym:1", "gym-1")
	if err != nil || created || again != first {
		t.Fatalf("duplicate append = %+v, %v, %v; want %+v, not created", again, created, err, first)
	}
	if head, _, _ := l.Status(ctx, c, newUser(t, pool)); head != 1 {
		t.Fatalf("head = %d after a duplicate, want 1", head)
	}
}

func TestConcurrentAppendsGetGaplessVersions(t *testing.T) {
	pool := dbtest.New(t)
	l, c := NewLog(pool), newCampaign(t, pool)
	errs := make(chan error, 20)
	for i := range 20 {
		go func() { _, _, err := l.Append(ctx, c, fmt.Sprintf("test:%d", i), "gym-1"); errs <- err }()
	}
	for range 20 {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
	events, err := l.Since(ctx, c, 0)
	if err != nil || len(events) != 20 {
		t.Fatalf("Since(0) = %d events, %v", len(events), err)
	}
	for i, e := range events {
		if e.Version != uint64(i+1) {
			t.Fatalf("event %d has version %d; want versions 1..20 in order", i, e.Version)
		}
	}
	if later, _ := l.Since(ctx, c, 18); len(later) != 2 || later[0].Version != 19 {
		t.Fatalf("Since(18) = %+v", later)
	}
}

func TestAckIsPerUserMonotonicAndBoundedByHead(t *testing.T) {
	pool := dbtest.New(t)
	l, c := NewLog(pool), newCampaign(t, pool)
	ash, misty := newUser(t, pool), newUser(t, pool)
	for i := 1; i <= 3; i++ {
		l.Append(ctx, c, fmt.Sprintf("gym:%d", i), fmt.Sprintf("gym-%d", i))
	}
	if err := l.Ack(ctx, c, ash, 4); !errors.Is(err, ErrAckAhead) {
		t.Fatalf("ack above head: err = %v, want ErrAckAhead", err)
	}
	if err := l.Ack(ctx, c, ash, 3); err != nil {
		t.Fatal(err)
	}
	if err := l.Ack(ctx, c, ash, 2); err != nil {
		t.Fatal(err)
	}
	if head, acked, _ := l.Status(ctx, c, ash); head != 3 || acked != 3 {
		t.Fatalf("Ash status = %d/%d, want head 3 acked 3", head, acked)
	}
	if _, acked, _ := l.Status(ctx, c, misty); acked != 0 {
		t.Fatalf("Misty acked = %d, want 0", acked)
	}
}

func TestUnknownRecipeIsRejected(t *testing.T) {
	pool := dbtest.New(t)
	l, c := NewLog(pool), newCampaign(t, pool)
	if _, _, err := l.Append(ctx, c, "gym:9", "gym-9"); !errors.Is(err, ErrUnknownRecipe) {
		t.Fatalf("err = %v, want ErrUnknownRecipe", err)
	}
}
