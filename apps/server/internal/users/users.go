// Package users is persistent player identity: a random 256-bit token kept on the
// player's device. The server stores only its SHA-256, so a stolen database can't
// impersonate anyone.
package users

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type User struct{ ID, DisplayName string }

type Store struct{ pool *pgxpool.Pool }

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

func hash(token string) []byte {
	h := sha256.Sum256([]byte(token))
	return h[:]
}

// Ensure returns the user behind token, updating their display name. An empty or
// unknown token creates a new user, whose token is returned once in newToken.
func (s *Store) Ensure(ctx context.Context, token, displayName string) (u User, newToken string, err error) {
	if token != "" {
		err = s.pool.QueryRow(ctx,
			`UPDATE users SET display_name = $2, last_seen_at = now() WHERE token_hash = $1 RETURNING id::text`,
			hash(token), displayName).Scan(&u.ID)
		if err == nil {
			u.DisplayName = displayName
			return u, "", nil
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return User{}, "", err
		}
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return User{}, "", err
	}
	newToken = base64.RawURLEncoding.EncodeToString(b)
	err = s.pool.QueryRow(ctx,
		`INSERT INTO users (token_hash, display_name) VALUES ($1, $2) RETURNING id::text`,
		hash(newToken), displayName).Scan(&u.ID)
	if err != nil {
		return User{}, "", err
	}
	u.DisplayName = displayName
	return u, newToken, nil
}
