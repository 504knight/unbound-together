// Package room holds two-player co-op rooms in memory (Postgres arrives in Phase 3).
package room

import (
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"sync"
	"time"

	pb "unbound-together/server/internal/pb/unbound/v1"
	"unbound-together/server/internal/session"
)

const (
	MaxMembers   = 2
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

type member struct {
	id, name string
	online   bool
}

type Room struct {
	ID, Code, RomSHA1 string
	members           []*member
	emptySince        time.Time
}

type Rooms struct {
	mu        sync.Mutex
	now       func() time.Time
	rand      io.Reader
	byCode    map[string]*Room
	bySession map[string]*Room
}

func New(now func() time.Time, rand io.Reader) *Rooms {
	return &Rooms{now: now, rand: rand, byCode: map[string]*Room{}, bySession: map[string]*Room{}}
}

// Create makes a room with s as its only member. A session is in at most one
// room, so s leaves any room it was in.
func (r *Rooms) Create(s *session.Session) (*Room, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leaveLocked(s.ID)
	code, err := r.newCodeLocked()
	if err != nil {
		return nil, err
	}
	id := make([]byte, 8)
	if _, err := io.ReadFull(r.rand, id); err != nil {
		return nil, err
	}
	room := &Room{ID: hex.EncodeToString(id), Code: code, RomSHA1: s.RomSHA1,
		members: []*member{{id: s.ID, name: s.DisplayName, online: true}}}
	r.byCode[code] = room
	r.bySession[s.ID] = room
	return room, nil
}

// Join adds s to the room with that invite code (case-insensitive).
func (r *Rooms) Join(s *session.Session, code string) (*Room, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room, ok := r.byCode[strings.ToUpper(strings.TrimSpace(code))]
	if !ok {
		return nil, ErrNotFound
	}
	if r.bySession[s.ID] == room {
		return room, nil
	}
	if len(room.members) >= MaxMembers {
		return nil, ErrFull
	}
	if room.RomSHA1 != s.RomSHA1 {
		return nil, ErrRomMismatch
	}
	r.leaveLocked(s.ID)
	room.members = append(room.members, &member{id: s.ID, name: s.DisplayName, online: true})
	r.bySession[s.ID] = room
	return room, nil
}

func (r *Rooms) Leave(sessionID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leaveLocked(sessionID)
}

// Partner is the other member of sessionID's room; ok is false when there is none.
func (r *Rooms) Partner(sessionID string) (partnerID string, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.bySession[sessionID]
	if room == nil {
		return "", false
	}
	for _, m := range room.members {
		if m.id != sessionID {
			return m.id, true
		}
	}
	return "", false
}

// SetOnline records a member's connection state and returns who to tell.
func (r *Rooms) SetOnline(sessionID string, online bool) (notify []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.bySession[sessionID]
	if room == nil {
		return nil
	}
	for _, m := range room.members {
		if m.id == sessionID {
			m.online = online
		} else {
			notify = append(notify, m.id)
		}
	}
	return notify
}

// StateFor is the RoomState of sessionID's room and the IDs of all its members.
func (r *Rooms) StateFor(sessionID string) (*pb.RoomState, []string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	room := r.bySession[sessionID]
	if room == nil {
		return nil, nil, false
	}
	state := &pb.RoomState{RoomId: room.ID, InviteCode: room.Code}
	ids := make([]string, 0, len(room.members))
	for _, m := range room.members {
		state.Members = append(state.Members, &pb.Member{SessionId: m.id, DisplayName: m.name, Online: m.online})
		ids = append(ids, m.id)
	}
	return state, ids, true
}

// Sweep deletes rooms that have been empty for EmptyRoomTTL.
func (r *Rooms) Sweep() {
	r.mu.Lock()
	defer r.mu.Unlock()
	for code, room := range r.byCode {
		if len(room.members) == 0 && r.now().Sub(room.emptySince) > EmptyRoomTTL {
			delete(r.byCode, code)
		}
	}
}

func (r *Rooms) leaveLocked(sessionID string) {
	room := r.bySession[sessionID]
	if room == nil {
		return
	}
	delete(r.bySession, sessionID)
	for i, m := range room.members {
		if m.id == sessionID {
			room.members = append(room.members[:i], room.members[i+1:]...)
			break
		}
	}
	if len(room.members) == 0 {
		room.emptySince = r.now()
	}
}

func (r *Rooms) newCodeLocked() (string, error) {
	b := make([]byte, codeLen)
	for {
		if _, err := io.ReadFull(r.rand, b); err != nil {
			return "", err
		}
		for i := range b {
			b[i] = inviteAlphabet[int(b[i])%len(inviteAlphabet)]
		}
		if _, taken := r.byCode[string(b)]; !taken {
			return string(b), nil
		}
	}
}
