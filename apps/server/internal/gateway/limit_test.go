package gateway

import (
	"testing"
	"time"
)

func TestBucketAllowsBurstThenRefills(t *testing.T) {
	now := time.Unix(0, 0)
	b := NewBucket(20, 20, func() time.Time { return now })
	for i := 0; i < 20; i++ {
		if !b.Allow() {
			t.Fatalf("message %d refused inside the burst", i)
		}
	}
	if b.Allow() {
		t.Fatal("21st message at t0 allowed")
	}
	now = now.Add(50 * time.Millisecond)
	if !b.Allow() {
		t.Fatal("one token should refill after 50 ms at 20/s")
	}
	if b.Allow() {
		t.Fatal("only one token refilled")
	}
}
