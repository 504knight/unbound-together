package session

import (
	"sync"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

// RingSize is how many reliable messages a session keeps for resume.
const RingSize = 256

// Ring numbers a session's reliable server messages and keeps the last RingSize
// of them, so a client that reconnects can be sent what it missed.
type Ring struct {
	mu   sync.Mutex
	buf  [RingSize]*pb.Envelope
	next uint64 // seq of the next message; seqs start at 1
}

func NewRing() *Ring { return &Ring{next: 1} }

// Push assigns the next seq to e, stores it and returns the seq.
func (r *Ring) Push(e *pb.Envelope) uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	e.Seq = r.next
	r.buf[r.next%RingSize] = e
	r.next++
	return e.Seq
}

// Since returns the messages with seq > lastSeq, oldest first. ok is false when
// some of them have already been evicted.
func (r *Ring) Since(lastSeq uint64) (msgs []*pb.Envelope, ok bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	latest := r.next - 1
	if lastSeq >= latest {
		return nil, true
	}
	oldest := uint64(1)
	if latest > RingSize {
		oldest = latest - RingSize + 1
	}
	if lastSeq+1 < oldest {
		return nil, false
	}
	for seq := lastSeq + 1; seq <= latest; seq++ {
		msgs = append(msgs, r.buf[seq%RingSize])
	}
	return msgs, true
}
