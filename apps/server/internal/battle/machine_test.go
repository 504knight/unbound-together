package battle

import (
	"bytes"
	"errors"
	"strings"
	"testing"
	"time"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

const host, guest = "host-user", "guest-user"

var t0 = time.Unix(1_800_000_000, 0)

func sha1Of(n byte) []byte   { return bytes.Repeat([]byte{n}, 20) }
func sha256Of(n byte) []byte { return bytes.Repeat([]byte{n}, 32) }
func mon() []byte            { return make([]byte, MonSize) }

func newGym1(t *testing.T) *Battle {
	t.Helper()
	b, err := New("b1", "room", host, guest, 0x006, t0)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func must(t *testing.T) func(Effects, error) Effects {
	t.Helper()
	return func(e Effects, err error) Effects {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return e
	}
}

func bad(t *testing.T, err error) {
	t.Helper()
	if !errors.Is(err, ErrBadMessage) {
		t.Fatalf("err = %v, want ErrBadMessage", err)
	}
}

func prepare(n int) *pb.BattlePrepare {
	m := &pb.BattlePrepare{BattleId: "b1", Rules: &pb.GuestRules{LevelCap: 20}}
	for i := 0; i < n; i++ {
		m.Mons = append(m.Mons, mon())
	}
	return m
}

func chunk(i, count, total uint32, data []byte) *pb.BattleStart {
	return &pb.BattleStart{BattleId: "b1", Index: i, Count: count, TotalSize: total,
		Sha256: sha256Of(9), EpochMs: 1767225600000, Data: data}
}

func input(first uint32, n int) *pb.BattleInput {
	return &pb.BattleInput{BattleId: "b1", FirstFrame: first, Keys: make([]uint32, n)}
}

func sum(frame uint32, n byte) *pb.BattleChecksum {
	return &pb.BattleChecksum{BattleId: "b1", Frame: frame, Sha1: sha1Of(n)}
}

func result(outcome, end uint32) *pb.BattleResult {
	return &pb.BattleResult{BattleId: "b1", Outcome: outcome, TrainerId: 0x006, EndFrame: end, SlotsSha256: sha256Of(1)}
}

// active returns a battle in ACTIVE, after a one-chunk start.
func active(t *testing.T) *Battle {
	t.Helper()
	b := newGym1(t)
	must(t)(b.Accept(guest, t0))
	must(t)(b.Prepare(guest, prepare(1), t0))
	must(t)(b.Start(host, chunk(0, 1, 3, []byte{1, 2, 3}), t0))
	if b.State != pb.BattleState_BATTLE_STATE_ACTIVE {
		t.Fatalf("state %v", b.State)
	}
	return b
}

// play sends inputs 0-149 (host 0-99, guest 100-149) and equal checksums at 60, 120, 150.
func play(t *testing.T, b *Battle, skipGuest120 bool) {
	t.Helper()
	must(t)(b.Input(host, input(0, 100)))
	must(t)(b.Input(guest, input(100, 50)))
	for _, f := range []uint32{60, 120, 150} {
		must(t)(b.Checksum(host, sum(f, 1)))
		if !(skipGuest120 && f == 120) {
			must(t)(b.Checksum(guest, sum(f, 1)))
		}
	}
}

func TestNewRefusesATrainerThatIsNotAGymLeader(t *testing.T) {
	if _, err := New("b1", "room", host, guest, 0x123, t0); !errors.Is(err, ErrNotAGym) {
		t.Fatalf("err = %v, want ErrNotAGym", err)
	}
	b := newGym1(t)
	if b.Gym != 1 || b.State != pb.BattleState_BATTLE_STATE_REQUESTED {
		t.Fatalf("gym %d state %v", b.Gym, b.State)
	}
}

func TestHappyPathReachesCompletedAndWon(t *testing.T) {
	b := newGym1(t)
	var states []pb.BattleState
	step := func(e Effects, err error) Effects {
		t.Helper()
		e = must(t)(e, err)
		if e.Status {
			states = append(states, b.State)
		}
		return e
	}
	step(b.Accept(guest, t0))
	e := step(b.Prepare(guest, prepare(2), t0))
	if len(e.ToHost) != 1 || len(e.ToHost[0].GetBattlePrepare().GetMons()) != 2 {
		t.Fatalf("prepare not relayed to the host: %v", e.ToHost)
	}
	e = step(b.Start(host, chunk(0, 2, 5, []byte{1, 2, 3}), t0))
	step(b.Start(host, chunk(1, 2, 5, []byte{4, 5}), t0))
	if len(e.ToGuest) != 1 || e.ToGuest[0].GetBattleStart().GetIndex() != 0 {
		t.Fatalf("chunk 0 not relayed to the guest")
	}
	play(t, b, false)
	step(b.Result(host, result(1, 150), t0))
	e = step(b.Result(guest, result(1, 150), t0))
	want := []pb.BattleState{
		pb.BattleState_BATTLE_STATE_ACCEPTED, pb.BattleState_BATTLE_STATE_PREPARING,
		pb.BattleState_BATTLE_STATE_ACTIVE, pb.BattleState_BATTLE_STATE_RESOLVING,
		pb.BattleState_BATTLE_STATE_COMPLETED,
	}
	if len(states) != len(want) {
		t.Fatalf("states %v, want %v", states, want)
	}
	for i := range want {
		if states[i] != want[i] {
			t.Fatalf("states %v, want %v", states, want)
		}
	}
	if !e.Won || b.Outcome != 1 || !b.Ended() {
		t.Fatalf("won %v outcome %d ended %v", e.Won, b.Outcome, b.Ended())
	}
}

func TestOnlyTheRightRoleMaySendEachMessage(t *testing.T) {
	b := newGym1(t)
	_, err := b.Accept(host, t0)
	bad(t, err)
	must(t)(b.Accept(guest, t0))
	_, err = b.Prepare(host, prepare(1), t0)
	bad(t, err)
	_, err = b.Start(guest, chunk(0, 1, 3, []byte{1, 2, 3}), t0)
	bad(t, err)
	_, err = b.Accept("stranger", t0)
	bad(t, err)
	if b.State != pb.BattleState_BATTLE_STATE_ACCEPTED {
		t.Fatalf("state changed to %v", b.State)
	}
}

func TestPrepareRejectsWrongSizes(t *testing.T) {
	short := prepare(1)
	short.Mons[0] = make([]byte, 99)
	capped := prepare(1)
	capped.Rules.LevelCap = 101
	for name, m := range map[string]*pb.BattlePrepare{
		"no mons": prepare(0), "four mons": prepare(4), "99 bytes": short, "cap 101": capped,
	} {
		b := newGym1(t)
		must(t)(b.Accept(guest, t0))
		_, err := b.Prepare(guest, m, t0)
		if !errors.Is(err, ErrBadMessage) {
			t.Fatalf("%s: err = %v", name, err)
		}
		if b.State != pb.BattleState_BATTLE_STATE_ACCEPTED {
			t.Fatalf("%s: state %v", name, b.State)
		}
	}
}

func TestStartRejectsBadChunks(t *testing.T) {
	ready := func() *Battle {
		b := newGym1(t)
		must(t)(b.Accept(guest, t0))
		must(t)(b.Prepare(guest, prepare(1), t0))
		return b
	}
	b := ready()
	e, err := b.Start(host, chunk(1, 2, 5, []byte{1}), t0)
	bad(t, err)
	if len(e.ToGuest) != 0 {
		t.Fatal("a rejected chunk was relayed")
	}

	b = ready()
	must(t)(b.Start(host, chunk(0, 2, 5, []byte{1, 2, 3}), t0))
	changed := chunk(1, 2, 5, []byte{4, 5})
	changed.Sha256 = sha256Of(8)
	_, err = b.Start(host, changed, t0)
	bad(t, err)

	b = ready()
	_, err = b.Start(host, chunk(0, 2, 200<<10, make([]byte, MaxChunk+1)), t0)
	bad(t, err)

	b = ready()
	must(t)(b.Start(host, chunk(0, 2, 5, []byte{1, 2, 3}), t0))
	_, err = b.Start(host, chunk(1, 2, 5, []byte{4, 5, 6}), t0)
	bad(t, err)
	if b.State != pb.BattleState_BATTLE_STATE_PREPARING {
		t.Fatalf("state %v", b.State)
	}

	b = ready()
	_, err = b.Start(host, chunk(0, 1, MaxStartSize+1, []byte{1}), t0)
	bad(t, err)
}

func TestInputsMustNotOverlapThePartnerOrGoBackwards(t *testing.T) {
	b := active(t)
	must(t)(b.Input(host, input(0, 10)))
	must(t)(b.Input(guest, input(10, 3)))
	e := must(t)(b.Input(host, input(13, 8)))
	if len(e.ToGuest) != 1 || e.ToGuest[0].GetBattleInput().GetFirstFrame() != 13 {
		t.Fatal("input not relayed to the guest")
	}
	_, err := b.Input(guest, input(15, 2))
	bad(t, err)
	_, err = b.Input(host, input(5, 1))
	bad(t, err)
	_, err = b.Input(host, input(30, 0))
	bad(t, err)
	_, err = b.Input(host, input(30, MaxKeysPerBatch+1))
	bad(t, err)
	word := input(30, 1)
	word.Keys[0] = 0x80000
	_, err = b.Input(host, word)
	bad(t, err)
}

func TestChecksumMismatchFails(t *testing.T) {
	b := active(t)
	must(t)(b.Checksum(host, sum(60, 1)))
	e := must(t)(b.Checksum(guest, sum(60, 2)))
	if b.State != pb.BattleState_BATTLE_STATE_FAILED || !strings.Contains(b.Reason, "60") || !e.Status {
		t.Fatalf("state %v reason %q", b.State, b.Reason)
	}
}

func TestChecksumFramesMustIncrease(t *testing.T) {
	b := active(t)
	must(t)(b.Checksum(host, sum(60, 1)))
	_, err := b.Checksum(host, sum(60, 1))
	bad(t, err)
}

func TestResultNeedsEveryChecksumUpToTheEnd(t *testing.T) {
	b := active(t)
	play(t, b, true)
	must(t)(b.Result(host, result(1, 150), t0))
	e := must(t)(b.Result(guest, result(1, 150), t0))
	if b.State != pb.BattleState_BATTLE_STATE_FAILED || e.Won {
		t.Fatalf("state %v won %v", b.State, e.Won)
	}
}

func TestResultsThatDifferFail(t *testing.T) {
	b := active(t)
	play(t, b, false)
	must(t)(b.Result(host, result(1, 150), t0))
	other := result(1, 150)
	other.SlotsSha256 = sha256Of(2)
	e := must(t)(b.Result(guest, other, t0))
	if b.State != pb.BattleState_BATTLE_STATE_FAILED || e.Won {
		t.Fatalf("state %v won %v", b.State, e.Won)
	}
}

func TestALossCompletesButIsNotWon(t *testing.T) {
	b := active(t)
	play(t, b, false)
	must(t)(b.Result(host, result(2, 150), t0))
	e := must(t)(b.Result(guest, result(2, 150), t0))
	if b.State != pb.BattleState_BATTLE_STATE_COMPLETED || e.Won {
		t.Fatalf("state %v won %v", b.State, e.Won)
	}
}

func TestTimeoutsBeforeActiveCancel(t *testing.T) {
	b := newGym1(t)
	if e := b.Tick(t0.Add(29 * time.Second)); e.Status {
		t.Fatal("cancelled early")
	}
	if e := b.Tick(t0.Add(31 * time.Second)); !e.Status || b.State != pb.BattleState_BATTLE_STATE_CANCELLED || b.Reason != "no answer" {
		t.Fatalf("state %v reason %q", b.State, b.Reason)
	}

	b = newGym1(t)
	must(t)(b.Accept(guest, t0))
	b.Tick(t0.Add(121 * time.Second))
	if b.State != pb.BattleState_BATTLE_STATE_CANCELLED {
		t.Fatalf("accepted: state %v", b.State)
	}

	b = newGym1(t)
	must(t)(b.Accept(guest, t0))
	must(t)(b.Prepare(guest, prepare(1), t0))
	b.Tick(t0.Add(61 * time.Second))
	if b.State != pb.BattleState_BATTLE_STATE_CANCELLED {
		t.Fatalf("preparing: state %v", b.State)
	}
}

func TestOfflineBeforeActiveCancelsAndDuringActiveStartsGrace(t *testing.T) {
	b := newGym1(t)
	must(t)(b.Accept(guest, t0))
	b.Offline(guest, t0)
	if b.State != pb.BattleState_BATTLE_STATE_CANCELLED {
		t.Fatalf("before active: state %v", b.State)
	}

	b = active(t)
	if e := b.Offline(guest, t0); !e.Status || b.State != pb.BattleState_BATTLE_STATE_ACTIVE {
		t.Fatalf("offline: status %v state %v", e.Status, b.State)
	}
	if g := b.StatusFor(host, t0.Add(5*time.Second)).GetPartnerGraceMs(); g < 19000 || g > 20000 {
		t.Fatalf("host sees grace %d ms", g)
	}
	b.Tick(t0.Add(24 * time.Second))
	if b.State != pb.BattleState_BATTLE_STATE_ACTIVE {
		t.Fatalf("at 24 s: %v", b.State)
	}
	b.Tick(t0.Add(26 * time.Second))
	if b.State != pb.BattleState_BATTLE_STATE_DISCONNECTED {
		t.Fatalf("at 26 s: %v", b.State)
	}

	b = active(t)
	b.Offline(guest, t0)
	if e := b.Online(guest); !e.Status {
		t.Fatal("online: no status")
	}
	b.Tick(t0.Add(30 * time.Second))
	if b.State != pb.BattleState_BATTLE_STATE_ACTIVE {
		t.Fatalf("back online: %v", b.State)
	}
}

func TestResumeReturnsThePartnersInputsFromNextFrame(t *testing.T) {
	b := active(t)
	must(t)(b.Input(host, input(0, 10)))
	must(t)(b.Input(host, input(20, 10)))
	must(t)(b.Checksum(host, sum(3, 1)))
	must(t)(b.Checksum(host, sum(25, 1)))
	envs, err := b.Resume(guest, 5)
	if err != nil {
		t.Fatal(err)
	}
	var inputs []*pb.BattleInput
	var sums []*pb.BattleChecksum
	for _, e := range envs {
		if in := e.GetBattleInput(); in != nil {
			inputs = append(inputs, in)
		}
		if c := e.GetBattleChecksum(); c != nil {
			sums = append(sums, c)
		}
	}
	if len(inputs) != 2 || inputs[0].FirstFrame != 5 || len(inputs[0].Keys) != 5 || inputs[1].FirstFrame != 20 {
		t.Fatalf("inputs %v", inputs)
	}
	if len(sums) != 1 || sums[0].Frame != 25 {
		t.Fatalf("checksums %v", sums)
	}
}

func TestAllowAnyTrainerGivesGymZeroAndNeverWins(t *testing.T) {
	AllowAnyTrainer = true
	t.Cleanup(func() { AllowAnyTrainer = false })
	b, err := New("b1", "room", host, guest, 0x002, t0)
	if err != nil || b.Gym != 0 {
		t.Fatalf("err %v gym %d", err, b.Gym)
	}
	must(t)(b.Accept(guest, t0))
	must(t)(b.Prepare(guest, prepare(1), t0))
	must(t)(b.Start(host, chunk(0, 1, 3, []byte{1, 2, 3}), t0))
	play(t, b, false)
	r := func(outcome, end uint32) *pb.BattleResult {
		x := result(outcome, end)
		x.TrainerId = 0x002
		return x
	}
	must(t)(b.Result(host, r(1, 150), t0))
	e := must(t)(b.Result(guest, r(1, 150), t0))
	if b.State != pb.BattleState_BATTLE_STATE_COMPLETED || e.Won {
		t.Fatalf("state %v won %v", b.State, e.Won)
	}
}

func TestInputIsStillAcceptedWhileResolving(t *testing.T) {
	b := active(t)
	must(t)(b.Input(host, input(0, 100)))
	for _, f := range []uint32{60, 100} {
		must(t)(b.Checksum(host, sum(f, 1)))
	}
	must(t)(b.Result(host, result(1, 100), t0))
	if b.State != pb.BattleState_BATTLE_STATE_RESOLVING {
		t.Fatalf("state %v", b.State)
	}
	// The guest is behind: its last words still reach the host's side of the relay.
	e := must(t)(b.Input(guest, input(100, 5)))
	if len(e.ToHost) != 1 {
		t.Fatalf("input not relayed while resolving: %v", e.ToHost)
	}
}
