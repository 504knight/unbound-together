package db_test

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"unbound-together/server/internal/db"
	"unbound-together/server/internal/db/dbtest"
)

func TestMigrateIsIdempotent(t *testing.T) {
	pool := dbtest.New(t) // migrated once
	ctx := context.Background()
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM schema_migrations").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("schema_migrations has %d rows, want 1", n)
	}
}

func TestSchemaHasCampaignTables(t *testing.T) {
	pool := dbtest.New(t)
	ctx := context.Background()
	var id string
	if err := pool.QueryRow(ctx, "INSERT INTO campaigns (rom_sha1) VALUES ('x') RETURNING id").Scan(&id); err != nil {
		t.Fatal(err)
	}
	insert := "INSERT INTO campaign_events (campaign_id, version, event_id, recipe_id) VALUES ($1, $2, 'gym:1', 'gym-1')"
	if _, err := pool.Exec(ctx, insert, id, 1); err != nil {
		t.Fatal(err)
	}
	_, err := pool.Exec(ctx, insert, id, 2)
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		t.Fatalf("duplicate event_id err = %v, want unique violation 23505", err)
	}
}
