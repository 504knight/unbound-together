package gateway

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"

	"unbound-together/server/internal/battle"
	pb "unbound-together/server/internal/pb/unbound/v1"
)

// Battle rate class: inputs, checksums and start chunks.
const battleRate, battleBurst = 240, 240

func isBattleTraffic(env *pb.Envelope) bool {
	return env.GetBattleInput() != nil || env.GetBattleChecksum() != nil || env.GetBattleStart() != nil
}

func newBattleID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40 // version 4
	b[8] = b[8]&0x3f | 0x80 // RFC 4122 variant
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// battleID is the battle_id a battle message names.
func battleID(env *pb.Envelope) (string, bool) {
	switch p := env.Payload.(type) {
	case *pb.Envelope_BattleAccept:
		return p.BattleAccept.BattleId, true
	case *pb.Envelope_BattleDecline:
		return p.BattleDecline.BattleId, true
	case *pb.Envelope_BattleCancel:
		return p.BattleCancel.BattleId, true
	case *pb.Envelope_BattlePrepare:
		return p.BattlePrepare.BattleId, true
	case *pb.Envelope_BattleStart:
		return p.BattleStart.BattleId, true
	case *pb.Envelope_BattleInput:
		return p.BattleInput.BattleId, true
	case *pb.Envelope_BattleChecksum:
		return p.BattleChecksum.BattleId, true
	case *pb.Envelope_BattleResult:
		return p.BattleResult.BattleId, true
	case *pb.Envelope_BattleAbort:
		return p.BattleAbort.BattleId, true
	case *pb.Envelope_BattleResume:
		return p.BattleResume.BattleId, true
	}
	return "", false
}

// requestBattle starts a battle in the sender's room, with the sender as host.
func (g *Gateway) requestBattle(ctx context.Context, c *conn, m *pb.BattleRequest) {
	id := c.sess.UserID
	state, _, inRoom := g.rooms.StateFor(id)
	if !inRoom {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_NOT_IN_ROOM, "not in a room")
		return
	}
	var partner string
	partnerOnline := false
	for _, mem := range state.Members {
		if mem.UserId != id {
			partner, partnerOnline = mem.UserId, mem.Online
		}
	}
	if partner == "" || !partnerOnline {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "your partner isn't online")
		return
	}
	g.bmu.Lock()
	defer g.bmu.Unlock()
	if b := g.battles[state.RoomId]; b != nil && !b.Ended() {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "a battle is already running")
		return
	}
	b, err := battle.New(newBattleID(), state.RoomId, id, partner, m.TrainerId, g.now())
	if errors.Is(err, battle.ErrNotAGym) {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "not a gym leader")
		return
	}
	g.battles[state.RoomId] = b
	g.apply(ctx, b, battle.Effects{Status: true})
}

// handleBattle routes a battle message (other than BattleRequest) to the room's battle.
func (g *Gateway) handleBattle(ctx context.Context, c *conn, env *pb.Envelope) {
	id := c.sess.UserID
	named, _ := battleID(env)
	state, _, inRoom := g.rooms.StateFor(id)
	g.bmu.Lock()
	defer g.bmu.Unlock()
	var b *battle.Battle
	if inRoom {
		b = g.battles[state.RoomId]
	}
	if b == nil || b.ID != named {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_NO_BATTLE, "no such battle")
		return
	}
	now := g.now()
	var e battle.Effects
	var err error
	switch p := env.Payload.(type) {
	case *pb.Envelope_BattleAccept:
		e, err = b.Accept(id, now)
	case *pb.Envelope_BattleDecline:
		e, err = b.Decline(id)
	case *pb.Envelope_BattleCancel:
		e, err = b.Cancel(id, p.BattleCancel.Reason)
	case *pb.Envelope_BattlePrepare:
		e, err = b.Prepare(id, p.BattlePrepare, now)
	case *pb.Envelope_BattleStart:
		e, err = b.Start(id, p.BattleStart, now)
	case *pb.Envelope_BattleInput:
		e, err = b.Input(id, p.BattleInput)
	case *pb.Envelope_BattleChecksum:
		e, err = b.Checksum(id, p.BattleChecksum)
	case *pb.Envelope_BattleResult:
		e, err = b.Result(id, p.BattleResult, now)
	case *pb.Envelope_BattleAbort:
		e, err = b.Abort(id, p.BattleAbort.Reason)
	case *pb.Envelope_BattleResume:
		var envs []*pb.Envelope
		envs, err = b.Resume(id, p.BattleResume.NextFrame)
		for _, m := range envs {
			g.enqueue(c, stamp(m, now), true)
		}
	}
	if err != nil {
		g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, err.Error())
		return
	}
	g.apply(ctx, b, e)
}

// apply sends a step's effects. Called with bmu held, so relays keep their order.
func (g *Gateway) apply(ctx context.Context, b *battle.Battle, e battle.Effects) {
	g.relay(b.HostID, e.ToHost)
	g.relay(b.GuestID, e.ToGuest)
	if e.Status {
		if g.battleStore != nil {
			if err := g.battleStore.Save(ctx, b, g.now()); err != nil {
				g.log.Error("save battle", "battle", b.ID, "err", err)
			}
		}
		for _, id := range []string{b.HostID, b.GuestID} {
			g.sendReliable(id, &pb.Envelope{Payload: &pb.Envelope_BattleStatus{BattleStatus: b.StatusFor(id, g.now())}})
		}
	}
	if e.Won {
		if campaignID, ok := g.rooms.CampaignFor(b.HostID); ok {
			eventID, recipeID := fmt.Sprintf("gym:%d", b.Gym), fmt.Sprintf("gym-%d", b.Gym)
			if _, _, err := g.emitTo(ctx, campaignID, []string{b.HostID, b.GuestID}, eventID, recipeID); err != nil {
				g.log.Error("battle campaign event", "battle", b.ID, "err", err)
			}
		}
	}
	if b.Ended() && g.battles[b.RoomID] == b {
		delete(g.battles, b.RoomID)
	}
}

// relay sends battle messages to userID. Inputs, checksums and start chunks skip the
// session ring (a battle sends far more than it holds); BattleResume replays them.
func (g *Gateway) relay(userID string, envs []*pb.Envelope) {
	for _, m := range envs {
		if !isBattleTraffic(m) {
			g.sendReliable(userID, m)
			continue
		}
		if c := g.connFor(userID); c != nil {
			g.enqueue(c, stamp(m, g.now()), true)
		}
	}
}

// leaveBattle ends userID's room battle when they leave the room: the partner restores at once
// instead of waiting for a player who is gone.
func (g *Gateway) leaveBattle(ctx context.Context, userID string) {
	state, _, ok := g.rooms.StateFor(userID)
	if !ok {
		return
	}
	g.bmu.Lock()
	defer g.bmu.Unlock()
	b := g.battles[state.RoomId]
	if b == nil || b.Ended() {
		return
	}
	r, ok := b.RoleOf(userID)
	if !ok {
		return
	}
	if e, err := b.Abort(userID, r.String()+" left the room"); err == nil {
		g.apply(ctx, b, e)
	}
}

// TickBattles applies battle timeouts; main calls it every second.
func (g *Gateway) TickBattles(ctx context.Context) {
	g.bmu.Lock()
	defer g.bmu.Unlock()
	now := g.now()
	for _, b := range g.battles {
		if e := b.Tick(now); e.Status {
			g.apply(ctx, b, e)
		}
	}
}

// battlePresence tells userID's room battle that they went offline or came back.
// push also sends them the battle's status (after a Hello, which has no ring to replay).
func (g *Gateway) battlePresence(ctx context.Context, userID string, online, push bool) {
	state, _, ok := g.rooms.StateFor(userID)
	if !ok {
		return
	}
	g.bmu.Lock()
	defer g.bmu.Unlock()
	b := g.battles[state.RoomId]
	if b == nil {
		return
	}
	if _, member := b.RoleOf(userID); !member {
		return
	}
	var e battle.Effects
	if online {
		e = b.Online(userID)
	} else {
		e = b.Offline(userID, g.now())
	}
	if push && !e.Status {
		g.sendReliable(userID, &pb.Envelope{Payload: &pb.Envelope_BattleStatus{BattleStatus: b.StatusFor(userID, g.now())}})
	}
	g.apply(ctx, b, e)
}
