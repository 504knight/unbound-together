import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import type { PlayerState } from '../game/player-state';
import type { Envelope } from '../net/codec';
import type { ConnState } from '../net/client';
import { EnvelopeSchema } from '../net/gen/unbound/v1/envelope_pb';
import { ErrorCode } from '../net/gen/unbound/v1/session_pb';
import { RoomController, type RoomNet } from './room.svelte';

function fakeNet() {
	let onEnv: (e: Envelope) => void = () => {};
	let onState: (s: ConnState) => void = () => {};
	const sent: Envelope['payload'][] = [];
	const net: RoomNet = {
		state: 'idle',
		lastRoomCode: '',
		connect: () => {},
		send: (p) => sent.push(p),
		on: (fn) => ((onEnv = fn), () => {}),
		onState: (fn) => ((onState = fn), () => {}),
		close: () => {},
		checkAlive: () => {}
	};
	const deliver = (payload: Envelope['payload']) => onEnv(create(EnvelopeSchema, { payload }));
	return { net, sent, deliver, setState: (s: ConnState) => onState(s) };
}

const me = { sessionId: 'me', displayName: 'Ash', online: true };
const pal = { sessionId: 'pal', displayName: 'Misty', online: true };
const at = (x: number): PlayerState => ({
	mapGroup: 3,
	mapNum: 1,
	x,
	y: 9,
	facing: 4,
	movement: 1
});

function inRoom() {
	const f = fakeNet();
	let clock = 0;
	const room = new RoomController(f.net, () => clock);
	f.deliver({ case: 'helloAck', value: { sessionId: 'me' } as never });
	f.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me, pal] } as never });
	return { ...f, room, tick: (ms: number) => (clock += ms) };
}

describe('RoomController', () => {
	it('tracks the room, the partner and their online state', () => {
		const s = inRoom();
		expect(s.room.code).toBe('ABC234');
		expect(s.room.partner?.displayName).toBe('Misty');
		s.deliver({ case: 'memberPresence', value: { sessionId: 'pal', online: false } as never });
		expect(s.room.partner?.online).toBe(false);
	});

	it('follows the partner position and forgets it when the partner goes offline', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: at(10) as never });
		expect(s.room.partnerAt(0)).toMatchObject({ x: 10, y: 9, mapNum: 1 });
		s.deliver({ case: 'memberPresence', value: { sessionId: 'pal', online: false } as never });
		expect(s.room.partnerAt(0)).toBeNull();
	});

	it('turns error codes into plain text', () => {
		const s = inRoom();
		s.deliver({ case: 'error', value: { code: ErrorCode.ROOM_FULL } as never });
		expect(s.room.error).toBe('That room already has two players.');
		s.deliver({ case: 'error', value: { code: ErrorCode.ROM_MISMATCH } as never });
		expect(s.room.error).toBe('Your partner is using a different game file.');
		s.deliver({ case: 'error', value: { code: ErrorCode.ROOM_NOT_FOUND } as never });
		expect(s.room.error).toBe('No room has that code.');
	});

	it('says Room closed and empties the room when the connection is lost for good', () => {
		const s = inRoom();
		s.setState('room-lost');
		expect(s.room.code).toBe('');
		expect(s.room.partner).toBeNull();
		expect(s.room.error).toMatch(/Room closed/);
	});

	it('publishes position only while a partner is online, and again when one arrives', () => {
		const f = fakeNet();
		const room = new RoomController(f.net, () => 1000);
		f.deliver({ case: 'helloAck', value: { sessionId: 'me' } as never });
		f.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me] } as never });
		room.publish(at(1), 1);
		expect(f.sent).toHaveLength(0);
		f.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me, pal] } as never });
		room.publish(at(1), 2);
		expect(f.sent.map((p) => p.case)).toEqual(['playerState']);
	});

	it('resends the current position after its own reconnect (the partner may hold a stale one)', () => {
		const s = inRoom();
		s.tick(1000);
		s.room.publish(at(1), 1);
		s.setState('reconnecting');
		s.setState('online');
		s.tick(1000);
		s.room.publish(at(1), 2);
		expect(s.sent.filter((p) => p.case === 'playerState')).toHaveLength(2);
	});
});
