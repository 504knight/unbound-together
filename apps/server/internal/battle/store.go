package battle

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// Store keeps one row per battle in Postgres.
type Store struct{ pool *pgxpool.Pool }

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// Save inserts the battle or updates its state, outcome, reason and ended_at.
func (s *Store) Save(ctx context.Context, b *Battle, now time.Time) error {
	var outcome, ended any
	if b.Outcome != 0 {
		outcome = int16(b.Outcome)
	}
	if b.Ended() {
		ended = now
	}
	_, err := s.pool.Exec(ctx, `
		INSERT INTO battles (id, room_id, trainer_id, gym, host_user_id, guest_user_id, state, outcome, reason, created_at, ended_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, outcome = EXCLUDED.outcome,
			reason = EXCLUDED.reason, ended_at = COALESCE(battles.ended_at, EXCLUDED.ended_at)`,
		b.ID, b.RoomID, int32(b.TrainerID), int16(b.Gym), b.HostID, b.GuestID, b.State.String(), outcome, b.Reason, now, ended)
	return err
}
