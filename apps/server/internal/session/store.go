// Package session holds connection sessions in memory: one live session per player
// (users.User), each with a random 256-bit token and resume token; only hashes are kept.
// Sessions are not durable: a server restart ends them and clients start a new one.
package session

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

// ResumeGrace is how long a disconnected session can still be resumed.
const ResumeGrace = 2 * time.Minute

const maxNameRunes = 20

var (
	ErrBadName       = errors.New("display name must be 1-20 characters")
	ErrBadRom        = errors.New("rom_sha1 must be 40 lowercase hex characters")
	ErrUnknownToken  = errors.New("unknown token")
	ErrResumeExpired = errors.New("resume grace period has passed")
	// ErrSessionReplaced: a newer session of the same user replaced this one (the game was
	// opened elsewhere). The client must stop rather than take the session back.
	ErrSessionReplaced = errors.New("session replaced by a newer one")
)

var romPattern = regexp.MustCompile(`^[0-9a-f]{40}$`)

type Session struct {
	ID          string
	UserID      string
	DisplayName string
	RomSHA1     string
	// Ring holds this session's reliable server messages for resume.
	Ring *Ring

	tokenHash    [32]byte
	resumeHash   [32]byte
	online       bool
	offlineSince time.Time
}

type Store struct {
	mu       sync.Mutex
	now      func() time.Time
	byID     map[string]*Session
	byToken  map[[32]byte]*Session
	byResume map[[32]byte]*Session
	byUser   map[string]*Session
	// replaced holds resume-token hashes of replaced sessions and when they were replaced,
	// so a device that slept through a takeover is told so. Lost on restart, by design:
	// then nobody else holds the session and the device may say Hello again.
	replaced map[[32]byte]time.Time
}

// ReplacedMemory is how long a replaced session's resume token is remembered.
const ReplacedMemory = 24 * time.Hour

func NewStore(now func() time.Time) *Store {
	return &Store{
		now:      now,
		byID:     map[string]*Session{},
		byToken:  map[[32]byte]*Session{},
		byResume: map[[32]byte]*Session{},
		byUser:   map[string]*Session{},
		replaced: map[[32]byte]time.Time{},
	}
}

func hashToken(token string) [32]byte { return sha256.Sum256([]byte(token)) }

func randomToken() string {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		panic(err) // crypto/rand never fails on supported platforms
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

// Validate checks a Hello's display name and ROM hash and returns the trimmed name.
func Validate(displayName, romSHA1 string) (string, error) {
	name := strings.TrimSpace(displayName)
	if name == "" || utf8.RuneCountInString(name) > maxNameRunes {
		return "", ErrBadName
	}
	if !romPattern.MatchString(romSHA1) {
		return "", ErrBadRom
	}
	return name, nil
}

// Create makes a new, connected session for userID and returns its token and resume
// token. A user has one session: an older one is removed, so its tokens stop working.
func (s *Store) Create(userID, displayName, romSHA1 string) (sess *Session, token, resumeToken string, err error) {
	name, err := Validate(displayName, romSHA1)
	if err != nil {
		return nil, "", "", err
	}
	token, resumeToken = randomToken(), randomToken()
	sess = &Session{
		ID:          randomToken()[:16],
		UserID:      userID,
		DisplayName: name,
		RomSHA1:     romSHA1,
		Ring:        NewRing(),
		tokenHash:   hashToken(token),
		resumeHash:  hashToken(resumeToken),
		online:      true,
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if old, ok := s.byUser[userID]; ok {
		s.removeLocked(old)
		s.replaced[old.resumeHash] = s.now()
	}
	s.byUser[userID] = sess
	s.byID[sess.ID] = sess
	s.byToken[sess.tokenHash] = sess
	s.byResume[sess.resumeHash] = sess
	return sess, token, resumeToken, nil
}

func (s *Store) ByToken(token string) (*Session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byToken[hashToken(token)]
	return sess, ok
}

// Resume reconnects a session and returns the reliable messages after lastSeq. A session
// that can't be resumed (grace passed, or the ring lost some of those messages) is removed.
// Callers must keep Ring.Push from running concurrently (the gateway's sendMu) so that the
// returned messages and later pushes don't overlap or leave a gap.
func (s *Store) Resume(resumeToken string, lastSeq uint64) (*Session, []*pb.Envelope, error) {
	s.mu.Lock()
	sess, ok := s.byResume[hashToken(resumeToken)]
	if !ok {
		_, wasReplaced := s.replaced[hashToken(resumeToken)]
		s.mu.Unlock()
		if wasReplaced {
			return nil, nil, ErrSessionReplaced
		}
		return nil, nil, ErrUnknownToken
	}
	defer s.mu.Unlock()
	missed, inRing := sess.Ring.Since(lastSeq)
	if (!sess.online && s.now().Sub(sess.offlineSince) > ResumeGrace) || !inRing {
		s.removeLocked(sess)
		return nil, nil, ErrResumeExpired
	}
	sess.online = true
	return sess, missed, nil
}

// Disconnected starts the session's grace period.
func (s *Store) Disconnected(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if sess, ok := s.byID[id]; ok && sess.online {
		sess.online = false
		sess.offlineSince = s.now()
	}
}

// Sweep removes sessions offline for longer than ResumeGrace and returns their users' IDs.
func (s *Store) Sweep() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var removed []string
	for h, at := range s.replaced {
		if s.now().Sub(at) > ReplacedMemory {
			delete(s.replaced, h)
		}
	}
	for _, sess := range s.byID {
		if !sess.online && s.now().Sub(sess.offlineSince) > ResumeGrace {
			s.removeLocked(sess)
			removed = append(removed, sess.UserID)
		}
	}
	return removed
}

func (s *Store) removeLocked(sess *Session) {
	delete(s.byID, sess.ID)
	delete(s.byToken, sess.tokenHash)
	delete(s.byResume, sess.resumeHash)
	if s.byUser[sess.UserID] == sess {
		delete(s.byUser, sess.UserID)
	}
}

// ByUser is the user's current session.
func (s *Store) ByUser(userID string) (*Session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byUser[userID]
	return sess, ok
}

func (s *Store) ByID(id string) (*Session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.byID[id]
	return sess, ok
}
