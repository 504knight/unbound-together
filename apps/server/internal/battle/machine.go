// Package battle is the server's state machine for one co-op gym battle. It is pure:
// the gateway feeds it messages and the clock, and sends the Effects it returns.
package battle

import (
	"bytes"
	"errors"
	"fmt"
	"time"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

const (
	PromptTimeout  = 30 * time.Second  // REQUESTED
	PickTimeout    = 120 * time.Second // ACCEPTED: guest reaches a safe point and picks
	PrepareTimeout = 60 * time.Second  // PREPARING: host sets up and sends the start
	Grace          = 25 * time.Second  // a player offline during ACTIVE or RESOLVING
	ResultTimeout  = 30 * time.Second  // RESOLVING: the second result
	HashEvery      = 60
	MaxStartSize   = 1 << 20
	MaxChunk       = 48 << 10
	MaxChunks      = (MaxStartSize + MaxChunk - 1) / MaxChunk
	MonSize        = 100
	MaxMons        = 3
	MaxLevelCap    = 100
	// MaxKeysPerBatch bounds one BattleInput (10 s of frames).
	MaxKeysPerBatch = 600
	// MaxKeyWord: 10 key bits, plus the guest's replacement pick (slot 3-5) in bits 16-18.
	MaxKeyWord = 0x7FFFF
	// MaxFrames bounds a battle's input log (one hour of frames).
	MaxFrames = 60 * 60 * 60
)

var (
	ErrNotAGym    = errors.New("not a gym leader")
	ErrBadMessage = errors.New("bad battle message")
)

type Role int

const (
	RoleHost Role = iota
	RoleGuest
)

func (r Role) String() string {
	if r == RoleHost {
		return "host"
	}
	return "guest"
}

func (r Role) other() Role { return 1 - r }

// Effects is what a step asks the gateway to do.
type Effects struct {
	ToHost, ToGuest []*pb.Envelope // relayed messages
	Status          bool           // the state or a grace period changed: send BattleStatus to both
	Won             bool           // just COMPLETED with a win: emit the gym's campaign event
}

func (e *Effects) to(r Role, env *pb.Envelope) {
	if r == RoleHost {
		e.ToHost = append(e.ToHost, env)
	} else {
		e.ToGuest = append(e.ToGuest, env)
	}
}

type batch struct {
	first uint32
	keys  []uint32
}

type side struct {
	batches   []batch
	lastFrame int64 // last input frame, -1 before any
	sums      map[uint32][]byte
	sumFrames []uint32
	lastSum   int64 // last checksum frame, -1 before any
	result    *pb.BattleResult
	offlineAt time.Time // zero while online
}

type Battle struct {
	ID, RoomID, HostID, GuestID string
	TrainerID                   uint32
	Gym                         int
	State                       pb.BattleState
	Reason                      string
	Outcome                     uint32

	deadline time.Time
	sides    [2]*side
	start    *pb.BattleStart // chunk 0's header
	chunks   uint32          // chunks relayed
	received uint32          // bytes relayed
}

// New returns a REQUESTED battle, or ErrNotAGym.
// AllowAnyTrainer is a dev-only switch (UT_DEV_ANY_TRAINER=1): any trainer may be fought
// together, as gym 0, which never emits a campaign event.
var AllowAnyTrainer = false

func New(id, roomID, hostID, guestID string, trainerID uint32, now time.Time) (*Battle, error) {
	gym, ok := GymForTrainer(trainerID)
	if !ok && !AllowAnyTrainer {
		return nil, ErrNotAGym
	}
	b := &Battle{ID: id, RoomID: roomID, HostID: hostID, GuestID: guestID, TrainerID: trainerID, Gym: gym,
		State: pb.BattleState_BATTLE_STATE_REQUESTED, deadline: now.Add(PromptTimeout)}
	for i := range b.sides {
		b.sides[i] = &side{lastFrame: -1, lastSum: -1, sums: map[uint32][]byte{}}
	}
	return b, nil
}

func (b *Battle) RoleOf(userID string) (Role, bool) {
	switch userID {
	case b.HostID:
		return RoleHost, true
	case b.GuestID:
		return RoleGuest, true
	}
	return 0, false
}

func (b *Battle) Ended() bool {
	switch b.State {
	case pb.BattleState_BATTLE_STATE_COMPLETED, pb.BattleState_BATTLE_STATE_CANCELLED,
		pb.BattleState_BATTLE_STATE_FAILED, pb.BattleState_BATTLE_STATE_DISCONNECTED:
		return true
	}
	return false
}

func (b *Battle) beforeActive() bool {
	switch b.State {
	case pb.BattleState_BATTLE_STATE_REQUESTED, pb.BattleState_BATTLE_STATE_ACCEPTED, pb.BattleState_BATTLE_STATE_PREPARING:
		return true
	}
	return false
}

func (b *Battle) running() bool {
	return b.State == pb.BattleState_BATTLE_STATE_ACTIVE || b.State == pb.BattleState_BATTLE_STATE_RESOLVING
}

// sender checks that userID plays role want (or either role if want is nil) and the battle is in one of states.
func (b *Battle) sender(userID string, want *Role, ok bool) (Role, error) {
	r, member := b.RoleOf(userID)
	if !member || !ok || (want != nil && r != *want) {
		return 0, ErrBadMessage
	}
	return r, nil
}

func roleP(r Role) *Role { return &r }

func (b *Battle) set(state pb.BattleState, reason string, deadline time.Time) Effects {
	b.State, b.Reason, b.deadline = state, reason, deadline
	return Effects{Status: true}
}

func (b *Battle) end(state pb.BattleState, reason string) Effects {
	return b.set(state, reason, time.Time{})
}

func (b *Battle) Accept(userID string, now time.Time) (Effects, error) {
	if _, err := b.sender(userID, roleP(RoleGuest), b.State == pb.BattleState_BATTLE_STATE_REQUESTED); err != nil {
		return Effects{}, err
	}
	return b.set(pb.BattleState_BATTLE_STATE_ACCEPTED, "", now.Add(PickTimeout)), nil
}

func (b *Battle) Decline(userID string) (Effects, error) {
	if _, err := b.sender(userID, roleP(RoleGuest), b.State == pb.BattleState_BATTLE_STATE_REQUESTED); err != nil {
		return Effects{}, err
	}
	return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, "declined"), nil
}

func (b *Battle) Cancel(userID, reason string) (Effects, error) {
	if _, err := b.sender(userID, nil, b.beforeActive()); err != nil {
		return Effects{}, err
	}
	return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, reason), nil
}

func (b *Battle) Prepare(userID string, m *pb.BattlePrepare, now time.Time) (Effects, error) {
	if _, err := b.sender(userID, roleP(RoleGuest), b.State == pb.BattleState_BATTLE_STATE_ACCEPTED); err != nil {
		return Effects{}, err
	}
	if len(m.GetMons()) < 1 || len(m.GetMons()) > MaxMons || m.GetRules().GetLevelCap() > MaxLevelCap {
		return Effects{}, ErrBadMessage
	}
	for _, mon := range m.GetMons() {
		if len(mon) != MonSize {
			return Effects{}, ErrBadMessage
		}
	}
	e := b.set(pb.BattleState_BATTLE_STATE_PREPARING, "", now.Add(PrepareTimeout))
	e.to(RoleHost, &pb.Envelope{Payload: &pb.Envelope_BattlePrepare{BattlePrepare: m}})
	return e, nil
}

// Start relays one chunk of the host's start state. The server never keeps chunk data.
func (b *Battle) Start(userID string, m *pb.BattleStart, now time.Time) (Effects, error) {
	if _, err := b.sender(userID, roleP(RoleHost), b.State == pb.BattleState_BATTLE_STATE_PREPARING); err != nil {
		return Effects{}, err
	}
	if m.GetIndex() != b.chunks || len(m.GetData()) == 0 || len(m.GetData()) > MaxChunk {
		return Effects{}, ErrBadMessage
	}
	if b.chunks == 0 {
		if m.GetCount() < 1 || m.GetCount() > MaxChunks || m.GetTotalSize() < 1 || m.GetTotalSize() > MaxStartSize ||
			len(m.GetSha256()) != 32 {
			return Effects{}, ErrBadMessage
		}
	} else if h := b.start; m.GetCount() != h.GetCount() || m.GetTotalSize() != h.GetTotalSize() ||
		m.GetEpochMs() != h.GetEpochMs() || !bytes.Equal(m.GetSha256(), h.GetSha256()) {
		return Effects{}, ErrBadMessage
	}
	size := b.received + uint32(len(m.GetData()))
	total := m.GetTotalSize()
	last := m.GetIndex() == m.GetCount()-1
	if size > total || (last && size != total) {
		return Effects{}, ErrBadMessage
	}
	if b.chunks == 0 {
		b.start = &pb.BattleStart{Count: m.GetCount(), TotalSize: total, Sha256: m.GetSha256(), EpochMs: m.GetEpochMs()}
	}
	b.chunks++
	b.received = size
	var e Effects
	if last {
		e = b.set(pb.BattleState_BATTLE_STATE_ACTIVE, "", time.Time{})
	}
	e.to(RoleGuest, &pb.Envelope{Payload: &pb.Envelope_BattleStart{BattleStart: m}})
	return e, nil
}

func (b *Battle) Input(userID string, m *pb.BattleInput) (Effects, error) {
	// RESOLVING too: a phone that is behind still sends its last words after its partner's result.
	r, err := b.sender(userID, nil, b.State == pb.BattleState_BATTLE_STATE_ACTIVE ||
		b.State == pb.BattleState_BATTLE_STATE_RESOLVING)
	if err != nil {
		return Effects{}, err
	}
	n := len(m.GetKeys())
	lo := int64(m.GetFirstFrame())
	hi := lo + int64(n) - 1
	me := b.sides[r]
	if n < 1 || n > MaxKeysPerBatch || lo <= me.lastFrame || hi >= MaxFrames {
		return Effects{}, ErrBadMessage
	}
	for _, k := range m.GetKeys() {
		if k > MaxKeyWord {
			return Effects{}, ErrBadMessage
		}
	}
	// The partner's batches increase, so only those ending at or after lo can overlap.
	theirs := b.sides[r.other()].batches
	for i := len(theirs) - 1; i >= 0; i-- {
		tlo := int64(theirs[i].first)
		thi := tlo + int64(len(theirs[i].keys)) - 1
		if thi < lo {
			break
		}
		if tlo <= hi {
			return Effects{}, ErrBadMessage
		}
	}
	me.batches = append(me.batches, batch{first: m.GetFirstFrame(), keys: m.GetKeys()})
	me.lastFrame = hi
	var e Effects
	e.to(r.other(), &pb.Envelope{Payload: &pb.Envelope_BattleInput{BattleInput: m}})
	return e, nil
}

func (b *Battle) Checksum(userID string, m *pb.BattleChecksum) (Effects, error) {
	r, err := b.sender(userID, nil, b.running())
	if err != nil {
		return Effects{}, err
	}
	me := b.sides[r]
	if int64(m.GetFrame()) <= me.lastSum || len(m.GetSha1()) != 20 || m.GetFrame() >= MaxFrames {
		return Effects{}, ErrBadMessage
	}
	me.sums[m.GetFrame()] = m.GetSha1()
	me.sumFrames = append(me.sumFrames, m.GetFrame())
	me.lastSum = int64(m.GetFrame())
	var e Effects
	e.to(r.other(), &pb.Envelope{Payload: &pb.Envelope_BattleChecksum{BattleChecksum: m}})
	if theirs, ok := b.sides[r.other()].sums[m.GetFrame()]; ok && !bytes.Equal(theirs, m.GetSha1()) {
		e.Status = b.end(pb.BattleState_BATTLE_STATE_FAILED, fmt.Sprintf("checksum mismatch at frame %d", m.GetFrame())).Status
	}
	return e, nil
}

func (b *Battle) Result(userID string, m *pb.BattleResult, now time.Time) (Effects, error) {
	r, err := b.sender(userID, nil, b.running())
	if err != nil {
		return Effects{}, err
	}
	me := b.sides[r]
	if me.result != nil || len(m.GetSlotsSha256()) != 32 {
		return Effects{}, ErrBadMessage
	}
	me.result = m
	theirs := b.sides[r.other()].result
	if theirs == nil {
		return b.set(pb.BattleState_BATTLE_STATE_RESOLVING, "", now.Add(ResultTimeout)), nil
	}
	if reason := b.disagreement(m, theirs); reason != "" {
		return b.end(pb.BattleState_BATTLE_STATE_FAILED, reason), nil
	}
	b.Outcome = m.GetOutcome()
	e := b.end(pb.BattleState_BATTLE_STATE_COMPLETED, "")
	e.Won = b.Outcome == 1 && b.Gym > 0
	return e, nil
}

// disagreement says why two results can't complete the battle, or "".
func (b *Battle) disagreement(a, c *pb.BattleResult) string {
	if a.GetOutcome() != c.GetOutcome() || a.GetTrainerId() != c.GetTrainerId() || a.GetEndFrame() != c.GetEndFrame() ||
		!bytes.Equal(a.GetSlotsSha256(), c.GetSlotsSha256()) {
		return "results differ"
	}
	if a.GetOutcome() == 0 || a.GetTrainerId() != b.TrainerID {
		return "result names another battle"
	}
	end := a.GetEndFrame()
	frames := []uint32{end}
	for f := uint32(HashEvery); f <= end; f += HashEvery {
		frames = append(frames, f)
	}
	for _, f := range frames {
		h, okH := b.sides[RoleHost].sums[f]
		g, okG := b.sides[RoleGuest].sums[f]
		if !okH || !okG {
			return fmt.Sprintf("missing checksum at frame %d", f)
		}
		if !bytes.Equal(h, g) {
			return fmt.Sprintf("checksum mismatch at frame %d", f)
		}
	}
	return ""
}

// Abort ends a battle from either side: CANCELLED before ACTIVE, FAILED after.
func (b *Battle) Abort(userID, reason string) (Effects, error) {
	if _, err := b.sender(userID, nil, b.beforeActive() || b.running()); err != nil {
		return Effects{}, err
	}
	if b.beforeActive() {
		return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, reason), nil
	}
	return b.end(pb.BattleState_BATTLE_STATE_FAILED, reason), nil
}

// Offline: before ACTIVE the battle is cancelled; while running, the grace period starts.
func (b *Battle) Offline(userID string, now time.Time) Effects {
	r, ok := b.RoleOf(userID)
	switch {
	case !ok || b.Ended():
		return Effects{}
	case b.beforeActive():
		return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, r.String()+" went offline")
	}
	if b.sides[r].offlineAt.IsZero() {
		b.sides[r].offlineAt = now
	}
	return Effects{Status: true}
}

// Online ends a grace period.
func (b *Battle) Online(userID string) Effects {
	r, ok := b.RoleOf(userID)
	if !ok || b.Ended() || b.sides[r].offlineAt.IsZero() {
		return Effects{}
	}
	b.sides[r].offlineAt = time.Time{}
	return Effects{Status: true}
}

// Tick applies timeouts.
func (b *Battle) Tick(now time.Time) Effects {
	if b.Ended() {
		return Effects{}
	}
	for r, s := range b.sides {
		if !s.offlineAt.IsZero() && now.Sub(s.offlineAt) > Grace {
			return b.end(pb.BattleState_BATTLE_STATE_DISCONNECTED, Role(r).String()+" disconnected")
		}
	}
	if b.deadline.IsZero() || !now.After(b.deadline) {
		return Effects{}
	}
	switch b.State {
	case pb.BattleState_BATTLE_STATE_REQUESTED:
		return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, "no answer")
	case pb.BattleState_BATTLE_STATE_ACCEPTED:
		return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, "guest didn't pick in time")
	case pb.BattleState_BATTLE_STATE_PREPARING:
		return b.end(pb.BattleState_BATTLE_STATE_CANCELLED, "host didn't start in time")
	case pb.BattleState_BATTLE_STATE_RESOLVING:
		return b.end(pb.BattleState_BATTLE_STATE_FAILED, "no result from the partner")
	}
	return Effects{}
}

// Resume returns the partner's inputs and checksums from nextFrame on.
func (b *Battle) Resume(userID string, nextFrame uint32) ([]*pb.Envelope, error) {
	r, err := b.sender(userID, nil, b.running())
	if err != nil {
		return nil, err
	}
	p := b.sides[r.other()]
	var out []*pb.Envelope
	for _, bt := range p.batches {
		end := bt.first + uint32(len(bt.keys))
		if end <= nextFrame {
			continue
		}
		first, keys := bt.first, bt.keys
		if first < nextFrame {
			keys = keys[nextFrame-first:]
			first = nextFrame
		}
		out = append(out, &pb.Envelope{Payload: &pb.Envelope_BattleInput{BattleInput: &pb.BattleInput{
			BattleId: b.ID, FirstFrame: first, Keys: keys}}})
	}
	for _, f := range p.sumFrames {
		if f >= nextFrame {
			out = append(out, &pb.Envelope{Payload: &pb.Envelope_BattleChecksum{BattleChecksum: &pb.BattleChecksum{
				BattleId: b.ID, Frame: f, Sha1: p.sums[f]}}})
		}
	}
	return out, nil
}

// StatusFor is the BattleStatus to send userID now; partner_grace_ms counts down while the partner is offline.
func (b *Battle) StatusFor(userID string, now time.Time) *pb.BattleStatus {
	st := &pb.BattleStatus{BattleId: b.ID, State: b.State, TrainerId: b.TrainerID, Gym: uint32(b.Gym),
		HostUserId: b.HostID, GuestUserId: b.GuestID, Reason: b.Reason}
	if r, ok := b.RoleOf(userID); ok && !b.Ended() {
		if at := b.sides[r.other()].offlineAt; !at.IsZero() {
			if left := Grace - now.Sub(at); left > 0 {
				st.PartnerGraceMs = uint32(left / time.Millisecond)
			}
		}
	}
	return st
}
