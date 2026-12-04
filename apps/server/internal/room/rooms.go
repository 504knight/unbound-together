// Package room holds two-player co-op rooms. Membership is durable in Postgres (each room
// owns one shared campaign); who is online is kept in memory. A cache of loaded rooms
// answers the hot-path questions (Partner, StateFor) without a query.
package room

import (
	"context"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

const (
	MaxMembers = 2
	// EmptyRoomTTL is how long a cached room with nobody online stays in memory. It stays
	// in Postgres: its members get it back on their next Hello.
	EmptyRoomTTL = 30 * time.Minute
	codeLen      = 6
	// No 0/O, 1/I/L: codes are read aloud and typed on phones.
	inviteAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
)

var (
	ErrNotFound    = errors.New("no room has that invite code")
	ErrFull        = errors.New("the room already has two players")
	ErrRomMismatch = errors.New("the room plays a different game file")
)

// Member is a player as the room sees them.
type Member struct{ UserID, Name, RomSHA1 string }

type member struct{ id, name string }

type Room struct {
	ID, Code, RomSHA1, CampaignID string
	members                       []member
	idleSince                     time.Time // when its last online member went offline
}

type Rooms struct {
	pool *pgxpool.Pool
	now  func() time.Time
	rand io.Reader

	// wmu serialises changes to membership: each runs its transaction and then reloads the
	// rooms it touched, so a slower reload can't install an older picture over a newer one.
	wmu sync.Mutex

	mu     sync.Mutex
	byCode map[string]*Room
	byUser map[string]*Room
	online map[string]bool
}

func New(pool *pgxpool.Pool, now func() time.Time, rand io.Reader) *Rooms {
	return &Rooms{pool: pool, now: now, rand: rand,
		byCode: map[string]*Room{}, byUser: map[string]*Room{}, online: map[string]bool{}}
}

// Create makes a room, and its campaign, with m as the only member. A player is in at
// most one room, so m leaves any room they were in.
func (r *Rooms) Create(ctx context.Context, m Member) (*Room, error) {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	var roomID, previous string
	for attempt := 0; ; attempt++ {
		code, err := r.newCode()
		if err != nil {
			return nil, err
		}
		err = pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
			var err error
			if previous, err = leaveTx(ctx, tx, m.UserID); err != nil {
				return err
			}
			var campaignID string
			if err := tx.QueryRow(ctx, `INSERT INTO campaigns (rom_sha1) VALUES ($1) RETURNING id::text`, m.RomSHA1).Scan(&campaignID); err != nil {
				return err
			}
			if err := tx.QueryRow(ctx, `INSERT INTO rooms (invite_code, campaign_id, rom_sha1, created_by)
				VALUES ($1, $2, $3, $4) RETURNING id::text`, code, campaignID, m.RomSHA1, m.UserID).Scan(&roomID); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id) VALUES ($1, $2)`, roomID, m.UserID)
			return err
		})
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" && pgErr.ConstraintName == "rooms_invite_code_key" && attempt < 5 {
			continue // code taken: draw another
		}
		if err != nil {
			return nil, err
		}
		break
	}
	r.setOnline(m.UserID, true)
	if previous != "" {
		if err := r.reload(ctx, previous); err != nil {
			return nil, err
		}
	}
	return r.reloadRoom(ctx, roomID)
}

// Join adds m to the room with that invite code (case-insensitive).
func (r *Rooms) Join(ctx context.Context, m Member, code string) (*Room, error) {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	code = strings.ToUpper(strings.TrimSpace(code))
	var roomID, previous string
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var romSHA1 string
		// Locks the room row, so concurrent joins see each other's members.
		err := tx.QueryRow(ctx, `SELECT id::text, rom_sha1 FROM rooms WHERE invite_code = $1 FOR UPDATE`, code).Scan(&roomID, &romSHA1)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		var already bool
		var count int
		if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(bool_or(user_id = $2), false) FROM room_members WHERE room_id = $1`, roomID, m.UserID).Scan(&count, &already); err != nil {
			return err
		}
		switch {
		case already:
			return nil
		case count >= MaxMembers:
			return ErrFull
		case romSHA1 != m.RomSHA1:
			return ErrRomMismatch
		}
		if previous, err = leaveTx(ctx, tx, m.UserID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO room_members (room_id, user_id) VALUES ($1, $2)`, roomID, m.UserID)
		return err
	})
	if err != nil {
		return nil, err
	}
	r.setOnline(m.UserID, true)
	if previous != "" && previous != roomID {
		if err := r.reload(ctx, previous); err != nil {
			return nil, err
		}
	}
	return r.reloadRoom(ctx, roomID)
}

// Leave removes the player from their room. The room and its campaign remain.
func (r *Rooms) Leave(ctx context.Context, userID string) error {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	var previous string
	err := pgx.BeginFunc(ctx, r.pool, func(tx pgx.Tx) error {
		var err error
		previous, err = leaveTx(ctx, tx, userID)
		return err
	})
	if err != nil || previous == "" {
		return err
	}
	return r.reload(ctx, previous)
}

// Restore loads the player's room (from the cache or Postgres) and marks them online.
// ok is false when they are in no room; ErrRomMismatch when they now play another ROM.
func (r *Rooms) Restore(ctx context.Context, m Member) (*Room, bool, error) {
	r.wmu.Lock()
	defer r.wmu.Unlock()
	var roomID, romSHA1 string
	err := r.pool.QueryRow(ctx, `SELECT r.id::text, r.rom_sha1 FROM room_members rm JOIN rooms r ON r.id = rm.room_id
		WHERE rm.user_id = $1`, m.UserID).Scan(&roomID, &romSHA1)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if romSHA1 != m.RomSHA1 {
		return nil, false, ErrRomMismatch
	}
	r.setOnline(m.UserID, true)
	room, err := r.reloadRoom(ctx, roomID)
	return room, err == nil, err
}

// Partner is the other member of userID's room; ok is false when there is none.
func (r *Rooms) Partner(userID string) (partnerID string, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.byUser[userID]
	if room == nil {
		return "", false
	}
	for _, m := range room.members {
		if m.id != userID {
			return m.id, true
		}
	}
	return "", false
}

// SetOnline records a member's connection state and returns who to tell.
func (r *Rooms) SetOnline(userID string, online bool) (notify []string) {
	r.setOnline(userID, online)
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.byUser[userID]
	if room == nil {
		return nil
	}
	for _, m := range room.members {
		if m.id != userID {
			notify = append(notify, m.id)
		}
	}
	return notify
}

// StateFor is the RoomState of userID's room and the IDs of all its members.
func (r *Rooms) StateFor(userID string) (*pb.RoomState, []string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.byUser[userID]
	if room == nil {
		return nil, nil, false
	}
	state := &pb.RoomState{RoomId: room.ID, InviteCode: room.Code}
	ids := make([]string, 0, len(room.members))
	for _, m := range room.members {
		state.Members = append(state.Members, &pb.Member{UserId: m.id, DisplayName: m.name, Online: r.online[m.id]})
		ids = append(ids, m.id)
	}
	return state, ids, true
}

// CampaignFor is the campaign of userID's (loaded) room.
func (r *Rooms) CampaignFor(userID string) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.byUser[userID]
	if room == nil {
		return "", false
	}
	return room.CampaignID, true
}

// CampaignByCode is the campaign of the room with that invite code and its members' user
// IDs, from Postgres (the room needn't be loaded).
func (r *Rooms) CampaignByCode(ctx context.Context, code string) (campaignID string, memberIDs []string, err error) {
	err = r.pool.QueryRow(ctx, `SELECT r.campaign_id::text, coalesce(array_agg(rm.user_id::text) FILTER (WHERE rm.user_id IS NOT NULL), '{}')
		FROM rooms r LEFT JOIN room_members rm ON rm.room_id = r.id WHERE r.invite_code = $1 GROUP BY r.id`,
		strings.ToUpper(strings.TrimSpace(code))).Scan(&campaignID, &memberIDs)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, ErrNotFound
	}
	return campaignID, memberIDs, err
}

// Sweep evicts rooms from memory that have had nobody online for EmptyRoomTTL.
func (r *Rooms) Sweep() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for code, room := range r.byCode {
		if r.anyOnlineLocked(room) || r.now().Sub(room.idleSince) <= EmptyRoomTTL {
			continue
		}
		delete(r.byCode, code)
		for _, m := range room.members {
			if r.byUser[m.id] == room {
				delete(r.byUser, m.id)
			}
			delete(r.online, m.id)
		}
	}
}

func (r *Rooms) setOnline(userID string, online bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if online {
		r.online[userID] = true
		return
	}
	delete(r.online, userID)
	if room := r.byUser[userID]; room != nil && !r.anyOnlineLocked(room) {
		room.idleSince = r.now()
	}
}

func (r *Rooms) anyOnlineLocked(room *Room) bool {
	for _, m := range room.members {
		if r.online[m.id] {
			return true
		}
	}
	return false
}

// leaveTx deletes userID's membership and returns the room they left ("" if none).
func leaveTx(ctx context.Context, tx pgx.Tx, userID string) (string, error) {
	var roomID string
	err := tx.QueryRow(ctx, `DELETE FROM room_members WHERE user_id = $1 RETURNING room_id::text`, userID).Scan(&roomID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	return roomID, err
}

func (r *Rooms) reload(ctx context.Context, roomID string) error {
	_, err := r.reloadRoom(ctx, roomID)
	return err
}

// reloadRoom reads the room and its members from Postgres and installs it in the cache.
// Callers hold wmu.
func (r *Rooms) reloadRoom(ctx context.Context, roomID string) (*Room, error) {
	room := &Room{ID: roomID}
	if err := r.pool.QueryRow(ctx, `SELECT invite_code, rom_sha1, campaign_id::text FROM rooms WHERE id = $1`, roomID).
		Scan(&room.Code, &room.RomSHA1, &room.CampaignID); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `SELECT u.id::text, u.display_name FROM room_members rm JOIN users u ON u.id = rm.user_id
		WHERE rm.room_id = $1 ORDER BY rm.joined_at, u.id`, roomID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var m member
		if err := rows.Scan(&m.id, &m.name); err != nil {
			return nil, err
		}
		room.members = append(room.members, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if old := r.byCode[room.Code]; old != nil {
		room.idleSince = old.idleSince
		for _, m := range old.members {
			if r.byUser[m.id] == old {
				delete(r.byUser, m.id)
			}
		}
	}
	if room.idleSince.IsZero() || r.anyOnlineLocked(room) {
		room.idleSince = r.now()
	}
	r.byCode[room.Code] = room
	for _, m := range room.members {
		r.byUser[m.id] = room
	}
	return room, nil
}

func (r *Rooms) newCode() (string, error) {
	b := make([]byte, codeLen)
	if _, err := io.ReadFull(r.rand, b); err != nil {
		return "", err
	}
	for i := range b {
		b[i] = inviteAlphabet[int(b[i])%len(inviteAlphabet)]
	}
	return string(b), nil
}
