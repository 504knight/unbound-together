package session

import (
	"testing"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

func TestRingAssignsSeqAndReplaysSince(t *testing.T) {
	r := NewRing()
	for i := 1; i <= 3; i++ {
		if got := r.Push(&pb.Envelope{}); got != uint64(i) {
			t.Fatalf("Push #%d seq = %d", i, got)
		}
	}
	got, ok := r.Since(1)
	if !ok || len(got) != 2 || got[0].Seq != 2 || got[1].Seq != 3 {
		t.Fatalf("Since(1) = %v, %v; want seq 2, 3", got, ok)
	}
	if got, ok := r.Since(3); !ok || len(got) != 0 {
		t.Fatalf("Since(latest) = %v, %v; want empty, true", got, ok)
	}
}

func TestRingKeepsLastRingSize(t *testing.T) {
	r := NewRing()
	for i := 0; i < RingSize+10; i++ {
		r.Push(&pb.Envelope{})
	}
	if _, ok := r.Since(5); ok {
		t.Fatal("Since(5) after eviction should report the gap")
	}
	got, ok := r.Since(10)
	if !ok || len(got) != RingSize || got[0].Seq != 11 {
		t.Fatalf("Since(10) = %d entries from %v, %v", len(got), got[0].GetSeq(), ok)
	}
}
