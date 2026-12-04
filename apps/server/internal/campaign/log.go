// Package campaign is each room's shared progress: an append-only, versioned event log
// with one ack per player. Events are created only inside the server (Gateway.Emit), never
// from a client message; a client can only acknowledge what it has applied.
package campaign

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Event is one step of shared progress. EventID is deterministic (e.g. "gym:1"), so the
// same achievement recorded twice is one event.
type Event struct {
	Version  uint64
	EventID  string
	RecipeID string
}

// KnownRecipes are the recipe IDs clients know how to apply (apps/web/src/lib/campaign/recipes.ts).
var KnownRecipes = map[string]bool{
	"gym-1": true, "gym-2": true, "gym-3": true, "gym-4": true,
	"gym-5": true, "gym-6": true, "gym-7": true, "gym-8": true,
}

var (
	ErrUnknownRecipe = errors.New("unknown recipe")
	ErrAckAhead      = errors.New("ack is ahead of the campaign")
)

type Log struct{ pool *pgxpool.Pool }

func NewLog(pool *pgxpool.Pool) *Log { return &Log{pool: pool} }

// Append records an event. A repeated eventID returns the existing event and created=false.
// The campaign row lock makes versions gapless and ordered.
func (l *Log) Append(ctx context.Context, campaignID, eventID, recipeID string) (e Event, created bool, err error) {
	if !KnownRecipes[recipeID] {
		return Event{}, false, ErrUnknownRecipe
	}
	err = pgx.BeginFunc(ctx, l.pool, func(tx pgx.Tx) error {
		var head uint64
		if err := tx.QueryRow(ctx, `SELECT version FROM campaigns WHERE id = $1 FOR UPDATE`, campaignID).Scan(&head); err != nil {
			return err
		}
		err := tx.QueryRow(ctx, `SELECT version, event_id, recipe_id FROM campaign_events WHERE campaign_id = $1 AND event_id = $2`,
			campaignID, eventID).Scan(&e.Version, &e.EventID, &e.RecipeID)
		if err == nil {
			return nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		e = Event{Version: head + 1, EventID: eventID, RecipeID: recipeID}
		if _, err := tx.Exec(ctx, `UPDATE campaigns SET version = $2 WHERE id = $1`, campaignID, e.Version); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO campaign_events (campaign_id, version, event_id, recipe_id) VALUES ($1, $2, $3, $4)`,
			campaignID, e.Version, eventID, recipeID); err != nil {
			return err
		}
		created = true
		return nil
	})
	if err != nil {
		return Event{}, false, err
	}
	return e, created, nil
}

// Since is every event after version `after`, in version order.
func (l *Log) Since(ctx context.Context, campaignID string, after uint64) ([]Event, error) {
	rows, err := l.pool.Query(ctx, `SELECT version, event_id, recipe_id FROM campaign_events
		WHERE campaign_id = $1 AND version > $2 ORDER BY version`, campaignID, after)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) {
		var e Event
		err := row.Scan(&e.Version, &e.EventID, &e.RecipeID)
		return e, err
	})
}

// Status is the campaign's head version and how far userID has acknowledged.
func (l *Log) Status(ctx context.Context, campaignID, userID string) (head, acked uint64, err error) {
	err = l.pool.QueryRow(ctx, `SELECT c.version, coalesce(a.applied_version, 0) FROM campaigns c
		LEFT JOIN campaign_acks a ON a.campaign_id = c.id AND a.user_id = $2 WHERE c.id = $1`,
		campaignID, userID).Scan(&head, &acked)
	return head, acked, err
}

// Ack records that userID has applied (and saved) every event up to version. It never
// moves backwards, and it can't pass the head.
func (l *Log) Ack(ctx context.Context, campaignID, userID string, version uint64) error {
	var head uint64
	if err := l.pool.QueryRow(ctx, `SELECT version FROM campaigns WHERE id = $1`, campaignID).Scan(&head); err != nil {
		return err
	}
	if version > head {
		return ErrAckAhead
	}
	_, err := l.pool.Exec(ctx, `INSERT INTO campaign_acks (campaign_id, user_id, applied_version) VALUES ($1, $2, $3)
		ON CONFLICT (campaign_id, user_id) DO UPDATE
		SET applied_version = greatest(campaign_acks.applied_version, excluded.applied_version), updated_at = now()`,
		campaignID, userID, version)
	return err
}
