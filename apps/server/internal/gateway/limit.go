package gateway

import "time"

// Bucket is a token bucket: up to burst messages at once, refilled at rate per second.
type Bucket struct {
	rate, burst, tokens float64
	last                time.Time
	now                 func() time.Time
}

func NewBucket(ratePerSec, burst float64, now func() time.Time) *Bucket {
	return &Bucket{rate: ratePerSec, burst: burst, tokens: burst, last: now(), now: now}
}

func (b *Bucket) Allow() bool {
	t := b.now()
	b.tokens = min(b.burst, b.tokens+t.Sub(b.last).Seconds()*b.rate)
	b.last = t
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}
