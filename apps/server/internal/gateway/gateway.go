// Package gateway is the WebSocket endpoint: one binary protobuf Envelope per frame
// (docs/protocol/v1.md). It authenticates, keeps sessions resumable, enforces rate
// limits and relays room and presence messages between the two members of a room.
package gateway

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
	"google.golang.org/protobuf/proto"

	"unbound-together/server/internal/battle"
	"unbound-together/server/internal/campaign"
	pb "unbound-together/server/internal/pb/unbound/v1"
	"unbound-together/server/internal/room"
	"unbound-together/server/internal/session"
	"unbound-together/server/internal/users"
)

const (
	ProtocolMajor = 1
	// IdleTimeout closes a connection that sent nothing (clients ping every 10 s).
	IdleTimeout = 30 * time.Second
	ReadLimit   = 64 << 10
	// Room for a full resume replay plus live traffic.
	sendQueue = session.RingSize + 64
)

// Rate classes: presence, and everything else. abuseFactor × the limit, sustained
// for abuseWindow, closes the connection.
const (
	presenceRate, presenceBurst = 20, 20
	otherRate, otherBurst       = 5, 10
	abuseFactor                 = 3
	abuseWindow                 = 5
)

type Gateway struct {
	log       *slog.Logger
	users     *users.Store
	sessions  *session.Store
	rooms     *room.Rooms
	campaigns *campaign.Log
	// battleStore may be nil (no battle history kept).
	battleStore *battle.Store
	now         func() time.Time
	origins     []string

	mu    sync.Mutex
	conns map[string]*conn // by user ID: one live connection per player
	// sendMu serialises everything that numbers or orders reliable messages: Ring.Push plus
	// enqueue, a resume's replay, and switching a session between connections. Holding it
	// across a resume means no live message can overtake the replay or fall between them.
	sendMu sync.Mutex

	// bmu guards battles: at most one battle per room, by room ID. Held while a battle
	// step's effects are sent, so relayed inputs keep their order.
	bmu     sync.Mutex
	battles map[string]*battle.Battle
}

type conn struct {
	ws   *websocket.Conn
	sess *session.Session
	out  chan []byte
	done chan struct{}
	once sync.Once
}

// close never blocks: the close handshake waits up to 5 s on a half-open socket, so it
// runs in the background.
func (c *conn) close(code websocket.StatusCode, reason string) {
	c.once.Do(func() {
		close(c.done)
		go c.ws.Close(code, reason)
	})
}

// New returns the /ws handler. origins are extra allowed Origin host patterns
// (same-origin is always allowed), e.g. a LAN address for phone testing.
func New(log *slog.Logger, us *users.Store, sessions *session.Store, rooms *room.Rooms, campaigns *campaign.Log,
	battles *battle.Store, now func() time.Time, origins []string) *Gateway {
	return &Gateway{log: log, users: us, sessions: sessions, rooms: rooms, campaigns: campaigns, battleStore: battles,
		now: now, origins: origins, conns: map[string]*conn{}, battles: map[string]*battle.Battle{}}
}

func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: g.origins})
	if err != nil {
		return // Accept already wrote the HTTP error
	}
	ws.SetReadLimit(ReadLimit)
	ctx := r.Context()

	first, err := g.read(ctx, ws)
	if err != nil {
		ws.CloseNow()
		return
	}
	c, err := g.authenticate(ctx, ws, first)
	if err != nil {
		return
	}
	defer g.disconnect(c)
	go g.writeLoop(ctx, c)

	presence := NewBucket(presenceRate, presenceBurst, g.now)
	other := NewBucket(otherRate, otherBurst, g.now)
	presenceAbuse := NewBucket(abuseFactor*presenceRate, abuseFactor*presenceRate*abuseWindow, g.now)
	otherAbuse := NewBucket(abuseFactor*otherRate, abuseFactor*otherRate*abuseWindow, g.now)
	battleLimit := NewBucket(battleRate, battleBurst, g.now)
	battleAbuse := NewBucket(abuseFactor*battleRate, abuseFactor*battleRate*abuseWindow, g.now)
	var lastLimited time.Time

	for {
		env, err := g.read(ctx, ws)
		if err != nil {
			return
		}
		limit, abuse := other, otherAbuse
		switch {
		case env.GetPlayerState() != nil:
			limit, abuse = presence, presenceAbuse
		case isBattleTraffic(env):
			limit, abuse = battleLimit, battleAbuse
		}
		if !abuse.Allow() {
			c.close(websocket.StatusPolicyViolation, "rate limit")
			return
		}
		if !limit.Allow() {
			if g.now().Sub(lastLimited) >= time.Second {
				lastLimited = g.now()
				g.sendError(c, pb.ErrorCode_ERROR_CODE_RATE_LIMITED, "slow down")
			}
			continue
		}
		g.dispatch(ctx, c, env)
	}
}

// read returns the next envelope, waiting at most IdleTimeout.
func (g *Gateway) read(ctx context.Context, ws *websocket.Conn) (*pb.Envelope, error) {
	ctx, cancel := context.WithTimeout(ctx, IdleTimeout)
	defer cancel()
	typ, b, err := ws.Read(ctx)
	if err != nil {
		return nil, err
	}
	env := &pb.Envelope{}
	if typ != websocket.MessageBinary || proto.Unmarshal(b, env) != nil {
		return &pb.Envelope{}, nil // dispatch answers BAD_MESSAGE
	}
	return env, nil
}

// authenticate handles the first message: Hello (new session) or SessionResume.
func (g *Gateway) authenticate(ctx context.Context, ws *websocket.Conn, env *pb.Envelope) (*conn, error) {
	reject := func(code pb.ErrorCode, msg string) error {
		writeNow(ctx, ws, &pb.Envelope{ProtocolVersion: ProtocolMajor, Payload: &pb.Envelope_Error{Error: &pb.Error{Code: code, Message: msg}}})
		ws.Close(websocket.StatusPolicyViolation, msg)
		return errors.New(msg)
	}
	switch {
	case env.GetHello() == nil && env.GetSessionResume() == nil:
		return nil, reject(pb.ErrorCode_ERROR_CODE_UNAUTHENTICATED, "send Hello first")
	case env.ProtocolVersion != ProtocolMajor:
		return nil, reject(pb.ErrorCode_ERROR_CODE_BAD_VERSION, "unsupported protocol version")
	}

	if h := env.GetHello(); h != nil {
		name, err := session.Validate(h.DisplayName, h.RomSha1)
		if err != nil {
			return nil, reject(pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, err.Error())
		}
		u, userToken, err := g.users.Ensure(ctx, h.UserToken, name)
		if err != nil {
			g.log.Error("ensure user", "err", err)
			return nil, reject(pb.ErrorCode_ERROR_CODE_UNSPECIFIED, "server error; try again")
		}
		// Replaces any older session of this player (another tab or device).
		sess, token, resume, err := g.sessions.Create(u.ID, name, h.RomSha1)
		if err != nil {
			return nil, reject(pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, err.Error())
		}
		c := g.register(ws, sess)
		g.sendReliable(u.ID, &pb.Envelope{Payload: &pb.Envelope_HelloAck{HelloAck: &pb.HelloAck{
			SessionId: sess.ID, SessionToken: token, ResumeToken: resume, UserId: u.ID, UserToken: userToken}}})
		// A returning player is back in their room (after a reload or a server restart)
		// without joining again; the partner sees them come online.
		_, inRoom, err := g.rooms.Restore(ctx, memberOf(sess))
		switch {
		case errors.Is(err, room.ErrRomMismatch):
			g.sendError(c, pb.ErrorCode_ERROR_CODE_ROM_MISMATCH, "your room plays a different game file")
		case err != nil:
			g.log.Error("restore room", "err", err)
		case inRoom:
			g.broadcastState(u.ID)
			g.pushCampaign(ctx, u.ID)
			g.battlePresence(ctx, u.ID, true, true)
		}
		return c, nil
	}

	res := env.GetSessionResume()
	g.sendMu.Lock()
	sess, missed, err := g.sessions.Resume(res.ResumeToken, res.LastSeq)
	if err != nil {
		g.sendMu.Unlock()
		if errors.Is(err, session.ErrSessionReplaced) {
			return nil, reject(pb.ErrorCode_ERROR_CODE_SESSION_REPLACED, "opened elsewhere")
		}
		if errors.Is(err, session.ErrResumeExpired) {
			return nil, reject(pb.ErrorCode_ERROR_CODE_RESUME_EXPIRED, "session expired; join the room again")
		}
		return nil, reject(pb.ErrorCode_ERROR_CODE_UNAUTHENTICATED, "unknown session")
	}
	c := g.register(ws, sess)
	var from uint64
	if len(missed) > 0 {
		from = missed[0].Seq
	}
	g.enqueue(c, stamp(&pb.Envelope{Payload: &pb.Envelope_ResumeAck{ResumeAck: &pb.ResumeAck{ReplayedFrom: from}}}, g.now()), true)
	for _, m := range missed {
		g.enqueue(c, m, true)
	}
	notify := g.rooms.SetOnline(sess.UserID, true)
	g.sendMu.Unlock()
	for _, id := range notify {
		g.sendReliable(id, &pb.Envelope{Payload: &pb.Envelope_MemberPresence{MemberPresence: &pb.MemberPresence{UserId: sess.UserID, Online: true}}})
	}
	g.battlePresence(ctx, sess.UserID, true, false)
	return c, nil
}

func (g *Gateway) register(ws *websocket.Conn, sess *session.Session) *conn {
	c := &conn{ws: ws, sess: sess, out: make(chan []byte, sendQueue), done: make(chan struct{})}
	g.mu.Lock()
	old := g.conns[sess.UserID]
	g.conns[sess.UserID] = c
	g.mu.Unlock()
	switch {
	case old == nil:
	case old.sess != sess:
		// The player opened the game in another tab or on another device. The old
		// session is gone, so that client can't resume and stops instead of fighting back.
		old.close(websocket.StatusPolicyViolation, "Opened elsewhere")
	default:
		old.close(websocket.StatusGoingAway, "replaced by a newer connection")
	}
	return c
}

func (g *Gateway) disconnect(c *conn) {
	c.close(websocket.StatusNormalClosure, "")
	// Under sendMu, so a resume can't slip in between the check and marking the session
	// offline (which would leave a live session marked offline and swept 2 minutes later).
	g.sendMu.Lock()
	g.mu.Lock()
	current := g.conns[c.sess.UserID] == c
	if current {
		delete(g.conns, c.sess.UserID)
	}
	g.mu.Unlock()
	var notify []string
	if current {
		g.sessions.Disconnected(c.sess.ID)
		notify = g.rooms.SetOnline(c.sess.UserID, false)
	}
	g.sendMu.Unlock()
	for _, id := range notify {
		g.sendReliable(id, &pb.Envelope{Payload: &pb.Envelope_MemberPresence{MemberPresence: &pb.MemberPresence{UserId: c.sess.UserID, Online: false}}})
	}
	if current {
		g.battlePresence(context.Background(), c.sess.UserID, false, false)
	}
}

func memberOf(s *session.Session) room.Member {
	return room.Member{UserID: s.UserID, Name: s.DisplayName, RomSHA1: s.RomSHA1}
}

func (g *Gateway) dispatch(ctx context.Context, c *conn, env *pb.Envelope) {
	id := c.sess.UserID
	switch p := env.Payload.(type) {
	case *pb.Envelope_Ping:
		g.enqueue(c, stamp(&pb.Envelope{Payload: &pb.Envelope_Pong{Pong: &pb.Pong{ClientMs: p.Ping.ClientMs}}}, g.now()), false)
	case *pb.Envelope_PlayerState:
		// Droppable and partner-only; a sender with no partner gets nothing back.
		if partner, ok := g.rooms.Partner(id); ok {
			if pc := g.connFor(partner); pc != nil {
				g.enqueue(pc, stamp(&pb.Envelope{SentAtMs: env.SentAtMs, Payload: p}, g.now()), false)
			}
		}
	case *pb.Envelope_RoomCreate:
		if _, err := g.rooms.Create(ctx, memberOf(c.sess)); err != nil {
			g.log.Error("create room", "err", err)
			g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "could not create a room")
			return
		}
		g.broadcastState(id)
		g.pushCampaign(ctx, id)
	case *pb.Envelope_RoomJoin:
		_, err := g.rooms.Join(ctx, memberOf(c.sess), p.RoomJoin.InviteCode)
		switch {
		case errors.Is(err, room.ErrNotFound):
			g.sendError(c, pb.ErrorCode_ERROR_CODE_ROOM_NOT_FOUND, err.Error())
		case errors.Is(err, room.ErrFull):
			g.sendError(c, pb.ErrorCode_ERROR_CODE_ROOM_FULL, err.Error())
		case errors.Is(err, room.ErrRomMismatch):
			g.sendError(c, pb.ErrorCode_ERROR_CODE_ROM_MISMATCH, err.Error())
		case err != nil:
			g.log.Error("join room", "err", err)
			g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "could not join")
		default:
			g.broadcastState(id)
			g.pushCampaign(ctx, id) // a joiner inherits the room's progress
		}
	case *pb.Envelope_CampaignAck:
		campaignID, ok := g.rooms.CampaignFor(id)
		if !ok {
			g.sendError(c, pb.ErrorCode_ERROR_CODE_NOT_IN_ROOM, "not in a room")
			return
		}
		err := g.campaigns.Ack(ctx, campaignID, id, p.CampaignAck.AppliedVersion)
		switch {
		case errors.Is(err, campaign.ErrAckAhead):
			g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, err.Error())
		case err != nil:
			g.log.Error("campaign ack", "err", err)
		}
	case *pb.Envelope_BattleRequest:
		g.requestBattle(ctx, c, p.BattleRequest)
	case *pb.Envelope_BattleAccept, *pb.Envelope_BattleDecline, *pb.Envelope_BattleCancel, *pb.Envelope_BattlePrepare,
		*pb.Envelope_BattleStart, *pb.Envelope_BattleInput, *pb.Envelope_BattleChecksum, *pb.Envelope_BattleResult,
		*pb.Envelope_BattleAbort, *pb.Envelope_BattleResume:
		g.handleBattle(ctx, c, env)
	case *pb.Envelope_RoomLeave:
		partner, hadPartner := g.rooms.Partner(id)
		if _, _, inRoom := g.rooms.StateFor(id); !inRoom {
			g.sendError(c, pb.ErrorCode_ERROR_CODE_NOT_IN_ROOM, "not in a room")
			return
		}
		g.leaveBattle(ctx, id)
		if err := g.rooms.Leave(ctx, id); err != nil {
			g.log.Error("leave room", "err", err)
			g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "could not leave")
			return
		}
		g.sendReliable(id, &pb.Envelope{Payload: &pb.Envelope_RoomState{RoomState: &pb.RoomState{}}})
		if hadPartner {
			g.broadcastState(partner)
		}
	default:
		g.sendError(c, pb.ErrorCode_ERROR_CODE_BAD_MESSAGE, "unexpected message")
	}
}

// pushCampaign sends userID the campaign status and every event after their ack. The
// client ignores events it already has, so overlapping with a live Emit is harmless.
func (g *Gateway) pushCampaign(ctx context.Context, userID string) {
	campaignID, ok := g.rooms.CampaignFor(userID)
	if !ok {
		return
	}
	head, acked, err := g.campaigns.Status(ctx, campaignID, userID)
	if err != nil {
		g.log.Error("campaign status", "err", err)
		return
	}
	events, err := g.campaigns.Since(ctx, campaignID, acked)
	if err != nil {
		g.log.Error("campaign catch-up", "err", err)
		return
	}
	g.sendReliable(userID, &pb.Envelope{Payload: &pb.Envelope_CampaignStatus{CampaignStatus: &pb.CampaignStatus{HeadVersion: head, AckedVersion: acked}}})
	for _, e := range events {
		g.sendReliable(userID, campaignEventEnv(e))
	}
}

func campaignEventEnv(e campaign.Event) *pb.Envelope {
	return &pb.Envelope{Payload: &pb.Envelope_CampaignEvent{CampaignEvent: &pb.CampaignEvent{
		Version: e.Version, EventId: e.EventID, RecipeId: e.RecipeID}}}
}

// Emit records a campaign event for the room with that invite code and, if it is new,
// sends it to every member with a session (online now, or resumable from their ring).
// Members without a session get it on their next Hello. This is the only way events are
// created: no client message reaches it.
func (g *Gateway) Emit(ctx context.Context, roomCode, eventID, recipeID string) (campaign.Event, bool, error) {
	campaignID, members, err := g.rooms.CampaignByCode(ctx, roomCode)
	if err != nil {
		return campaign.Event{}, false, err
	}
	return g.emitTo(ctx, campaignID, members, eventID, recipeID)
}

// emitTo records a campaign event and, if it is new, sends it to members.
func (g *Gateway) emitTo(ctx context.Context, campaignID string, members []string, eventID, recipeID string) (campaign.Event, bool, error) {
	e, created, err := g.campaigns.Append(ctx, campaignID, eventID, recipeID)
	if err != nil || !created {
		return e, created, err
	}
	g.log.Info("campaign event", "campaign", campaignID, "version", e.Version, "event", eventID, "recipe", recipeID)
	for _, id := range members {
		g.sendReliable(id, campaignEventEnv(e))
	}
	return e, true, nil
}

// broadcastState sends the current RoomState to every member of userID's room.
func (g *Gateway) broadcastState(userID string) {
	state, ids, ok := g.rooms.StateFor(userID)
	if !ok {
		return
	}
	for _, id := range ids {
		g.sendReliable(id, &pb.Envelope{Payload: &pb.Envelope_RoomState{RoomState: proto.Clone(state).(*pb.RoomState)}})
	}
}

// sendReliable numbers env in the user's session ring (for resume) and sends it if online.
// A user with no session gets nothing; durable state reaches them on their next Hello.
func (g *Gateway) sendReliable(userID string, env *pb.Envelope) {
	sess, ok := g.sessions.ByUser(userID)
	if !ok {
		return
	}
	stamp(env, g.now()) // before Push: ring entries are never written again
	g.sendMu.Lock()
	defer g.sendMu.Unlock()
	sess.Ring.Push(env)
	if c := g.connFor(userID); c != nil && c.sess == sess {
		g.enqueue(c, env, true)
	}
}

func (g *Gateway) sendError(c *conn, code pb.ErrorCode, msg string) {
	g.enqueue(c, stamp(&pb.Envelope{Payload: &pb.Envelope_Error{Error: &pb.Error{Code: code, Message: msg}}}, g.now()), false)
}

func (g *Gateway) connFor(userID string) *conn {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.conns[userID]
}

// stamp fills the envelope header the server owns.
func stamp(env *pb.Envelope, now time.Time) *pb.Envelope {
	env.ProtocolVersion = ProtocolMajor
	if env.SentAtMs == 0 {
		env.SentAtMs = now.UnixMilli()
	}
	return env
}

// enqueue never blocks and never modifies env (ring entries are shared). When the queue is
// full a droppable message is dropped; a must-deliver one closes the connection instead,
// and the client resumes from the ring.
func (g *Gateway) enqueue(c *conn, env *pb.Envelope, mustDeliver bool) {
	b, err := proto.Marshal(env)
	if err != nil {
		g.log.Error("marshal", "err", err)
		return
	}
	select {
	case c.out <- b:
	case <-c.done:
	default:
		if mustDeliver {
			c.close(websocket.StatusTryAgainLater, "too slow")
		}
	}
}

func (g *Gateway) writeLoop(ctx context.Context, c *conn) {
	for {
		select {
		case b := <-c.out:
			wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			err := c.ws.Write(wctx, websocket.MessageBinary, b)
			cancel()
			if err != nil {
				c.close(websocket.StatusInternalError, "write failed")
				return
			}
		case <-c.done:
			return
		case <-ctx.Done():
			return
		}
	}
}

// Sweep forgets expired sessions and evicts long-idle rooms from memory. Room membership
// is durable: a player whose session expired is still in their room on their next Hello.
func (g *Gateway) Sweep() {
	g.sessions.Sweep()
	g.rooms.Sweep()
}

func writeNow(ctx context.Context, ws *websocket.Conn, env *pb.Envelope) {
	b, err := proto.Marshal(env)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	_ = ws.Write(ctx, websocket.MessageBinary, b)
}
