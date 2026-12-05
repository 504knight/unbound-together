package battle

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"unbound-together/server/internal/db/dbtest"
	pb "unbound-together/server/internal/pb/unbound/v1"
	"unbound-together/server/internal/users"
)

func row(t *testing.T, pool *pgxpool.Pool, q string, args ...any) string {
	t.Helper()
	var s string
	if err := pool.QueryRow(context.Background(), q, args...).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestSaveInsertsThenUpdates(t *testing.T) {
	ctx := context.Background()
	pool := dbtest.New(t)
	camp := row(t, pool, "INSERT INTO campaigns (rom_sha1) VALUES ('x') RETURNING id::text")
	room := row(t, pool, "INSERT INTO rooms (invite_code, campaign_id, rom_sha1) VALUES ('ABC234', $1, 'x') RETURNING id::text", camp)
	h, _, err := users.NewStore(pool).Ensure(ctx, "", "Ash")
	if err != nil {
		t.Fatal(err)
	}
	g, _, err := users.NewStore(pool).Ensure(ctx, "", "Misty")
	if err != nil {
		t.Fatal(err)
	}
	id := row(t, pool, "SELECT gen_random_uuid()::text")
	b, err := New(id, room, h.ID, g.ID, 0x006, t0)
	if err != nil {
		t.Fatal(err)
	}
	s := NewStore(pool)
	if err := s.Save(ctx, b, t0); err != nil {
		t.Fatal(err)
	}
	b.State, b.Outcome = pb.BattleState_BATTLE_STATE_COMPLETED, 1
	if err := s.Save(ctx, b, t0); err != nil {
		t.Fatal(err)
	}
	var state string
	var outcome, gym, n int
	var ended bool
	if err := pool.QueryRow(ctx, `SELECT state, outcome, gym, ended_at IS NOT NULL, (SELECT count(*) FROM battles)
		FROM battles WHERE id = $1`, id).Scan(&state, &outcome, &gym, &ended, &n); err != nil {
		t.Fatal(err)
	}
	if state != "BATTLE_STATE_COMPLETED" || outcome != 1 || gym != 1 || !ended || n != 1 {
		t.Fatalf("row: %s %d gym %d ended %v, %d rows", state, outcome, gym, ended, n)
	}
}
