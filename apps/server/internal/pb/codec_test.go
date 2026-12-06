package pb_test

import (
	"encoding/hex"
	"testing"

	"google.golang.org/protobuf/proto"

	pb "unbound-together/server/internal/pb/unbound/v1"
)

// golden is shared with apps/web/src/lib/net/codec.spec.ts: both languages must agree.
const golden = "08012080d0eab6b733f2010f08031001180c20092804300138d804"

func goldenEnvelope() *pb.Envelope {
	return &pb.Envelope{
		ProtocolVersion: 1,
		SentAtMs:        1767225600000,
		Payload: &pb.Envelope_PlayerState{PlayerState: &pb.PlayerStateUpdate{
			MapGroup: 3, MapNum: 1, X: 12, Y: 9, Facing: 4, Movement: 1, Frame: 600,
		}},
	}
}

func TestGoldenBytes(t *testing.T) {
	b, err := proto.Marshal(goldenEnvelope())
	if err != nil {
		t.Fatal(err)
	}
	if got := hex.EncodeToString(b); got != golden {
		t.Fatalf("bytes = %s, want %s", got, golden)
	}
}

func TestEnvelopeRoundTrip(t *testing.T) {
	payloads := []*pb.Envelope{
		{Payload: &pb.Envelope_Hello{Hello: &pb.Hello{DisplayName: "Ash", RomSha1: "b4776b82a4c7915d0fadeaa27e013523f99dfd94"}}},
		{Payload: &pb.Envelope_HelloAck{HelloAck: &pb.HelloAck{SessionId: "s", SessionToken: "t", ResumeToken: "r"}}},
		{Payload: &pb.Envelope_SessionResume{SessionResume: &pb.SessionResume{ResumeToken: "r", LastSeq: 7}}},
		{Payload: &pb.Envelope_ResumeAck{ResumeAck: &pb.ResumeAck{ReplayedFrom: 8}}},
		{Payload: &pb.Envelope_Ping{Ping: &pb.Ping{ClientMs: 5}}},
		{Payload: &pb.Envelope_Pong{Pong: &pb.Pong{ClientMs: 5}}},
		{Payload: &pb.Envelope_Error{Error: &pb.Error{Code: pb.ErrorCode_ERROR_CODE_ROOM_FULL, Message: "full"}}},
		{Payload: &pb.Envelope_RoomCreate{RoomCreate: &pb.RoomCreate{}}},
		{Payload: &pb.Envelope_RoomJoin{RoomJoin: &pb.RoomJoin{InviteCode: "ABC234"}}},
		{Payload: &pb.Envelope_RoomLeave{RoomLeave: &pb.RoomLeave{}}},
		{Payload: &pb.Envelope_RoomState{RoomState: &pb.RoomState{RoomId: "r", InviteCode: "ABC234",
			Members: []*pb.Member{{UserId: "a", DisplayName: "Ash", Online: true}}}}},
		{Payload: &pb.Envelope_MemberPresence{MemberPresence: &pb.MemberPresence{UserId: "a", Online: true}}},
		goldenEnvelope(),
	}
	for _, in := range payloads {
		in.ProtocolVersion, in.Seq, in.Ack = 1, 3, 2
		b, err := proto.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		out := &pb.Envelope{}
		if err := proto.Unmarshal(b, out); err != nil {
			t.Fatal(err)
		}
		if !proto.Equal(in, out) {
			t.Fatalf("round trip changed %v into %v", in, out)
		}
	}
}

func TestBattleMessagesRoundTrip(t *testing.T) {
	for _, in := range []*pb.Envelope{
		{ProtocolVersion: 1, Payload: &pb.Envelope_BattleInput{BattleInput: &pb.BattleInput{
			BattleId: "b1", FirstFrame: 120, Keys: []uint32{1, 0, 0x10001}}}},
		{ProtocolVersion: 1, Payload: &pb.Envelope_BattleStart{BattleStart: &pb.BattleStart{
			BattleId: "b1", Index: 0, Count: 1, TotalSize: 3, Sha256: make([]byte, 32),
			EpochMs: 1767225600000, Data: []byte{1, 2, 3}}}},
	} {
		b, err := proto.Marshal(in)
		if err != nil {
			t.Fatal(err)
		}
		out := &pb.Envelope{}
		if err := proto.Unmarshal(b, out); err != nil {
			t.Fatal(err)
		}
		if !proto.Equal(in, out) {
			t.Fatalf("round trip: got %v, want %v", out, in)
		}
	}
}
