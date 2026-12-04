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

const me = { userId: 'me', displayName: 'Ash', online: true };
const pal = { userId: 'pal', displayName: 'Misty', online: true };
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
	f.deliver({ case: 'helloAck', value: { userId: 'me' } as never });
	f.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me, pal] } as never });
	return { ...f, room, tick: (ms: number) => (clock += ms) };
}

describe('RoomController', () => {
	it('tracks the room, the partner and their online state', () => {
		const s = inRoom();
		expect(s.room.code).toBe('ABC234');
		expect(s.room.partner?.displayName).toBe('Misty');
		s.deliver({ case: 'memberPresence', value: { userId: 'pal', online: false } as never });
		expect(s.room.partner?.online).toBe(false);
	});

	it('follows the partner position and forgets it when the partner goes offline', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: at(10) as never });
		expect(s.room.partnerAt(0)).toMatchObject({ x: 10, y: 9, mapNum: 1 });
		s.deliver({ case: 'memberPresence', value: { userId: 'pal', online: false } as never });
		expect(s.room.partnerAt(0)).toBeNull();
	});

	it('keeps a valid stepFrames and zeroes an invalid one', () => {
		const s = inRoom();
		const got = [8, 0, 65, 1.5].map((stepFrames, i) => {
			s.deliver({ case: 'playerState', value: { ...at(10 + i), stepFrames } as never });
			return s.room.partnerState()?.stepFrames;
		});
		expect(got).toEqual([8, 0, 0, 0]);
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
		f.deliver({ case: 'helloAck', value: { userId: 'me' } as never });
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

describe('RoomController partner sprite', () => {
	const sprite = {
		tiles: 0x08ef3ec8,
		anims: 0x083a3470,
		images: 0x08ec0ff0,
		colors: Uint8Array.from({ length: 32 }, (_, i) => i),
		width: 32,
		height: 32,
		hFlip: false
	};
	const withSprite = (x: number, sp: unknown, mapNum = 1) =>
		({ ...at(x), mapNum, sprite: sp }) as never;

	it('takes a valid sprite from the partner', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: withSprite(10, sprite) });
		expect(s.room.partnerSprite()).toEqual(sprite);
	});

	it('drops the sprite when the partner stops sending one (the sender covers its own lag)', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: withSprite(10, sprite) });
		s.deliver({ case: 'playerState', value: withSprite(11, undefined) });
		expect(s.room.partnerSprite()).toBeNull();
	});

	it('drops the sprite on an invalid one', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: withSprite(10, sprite) });
		s.deliver({ case: 'playerState', value: withSprite(11, { ...sprite, tiles: 0x02000000 }) });
		expect(s.room.partnerSprite()).toBeNull();
	});

	it('has no sprite for an older client that never sends one, or an offline partner', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: at(10) as never });
		expect(s.room.partnerSprite()).toBeNull();
		s.deliver({ case: 'playerState', value: withSprite(10, sprite) });
		s.deliver({ case: 'memberPresence', value: { userId: 'pal', online: false } as never });
		expect(s.room.partnerSprite()).toBeNull();
	});

	it('a sprite-only update mid-step does not snap the partner to the next tile', () => {
		const s = inRoom();
		s.deliver({ case: 'playerState', value: withSprite(10, sprite) });
		s.tick(1000);
		s.deliver({ case: 'playerState', value: withSprite(11, sprite) });
		s.tick(100); // the walk frame changes about 133 ms into the step
		const before = s.room.partnerAt(100 + 1000)!.x;
		s.deliver({ case: 'playerState', value: withSprite(11, { ...sprite, tiles: 0x08ef40c8 }) });
		expect(s.room.partnerAt(100 + 1000)!.x).toBeCloseTo(before);
		expect(before).toBeLessThan(11);
		expect(s.room.partnerSprite()?.tiles).toBe(0x08ef40c8);
	});

	it('sends the local sprite with the position', () => {
		const s = inRoom();
		s.tick(1000);
		s.room.publish({ ...at(1), sprite }, 1);
		const sent = s.sent.find((p) => p.case === 'playerState');
		expect(sent?.value).toMatchObject({ x: 1, sprite });
	});
});

describe('RoomController campaign', () => {
	function withCampaign() {
		const f = fakeNet();
		const made: { status: unknown[]; events: unknown[] }[] = [];
		const room = new RoomController(f.net, () => 0);
		room.useCampaign(() => {
			const sink = { status: [] as unknown[], events: [] as unknown[] };
			made.push(sink);
			return {
				status: (st: unknown) => void sink.status.push(st),
				receive: (e: unknown) => void sink.events.push(e)
			} as never;
		});
		f.deliver({ case: 'helloAck', value: { userId: 'me' } as never });
		return { ...f, room, made };
	}

	it('makes one applier per room and forwards the campaign messages to it', () => {
		const s = withCampaign();
		s.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me] } as never });
		s.deliver({ case: 'campaignStatus', value: { headVersion: 2n, ackedVersion: 1n } as never });
		s.deliver({
			case: 'campaignEvent',
			value: { version: 2n, eventId: 'gym:1', recipeId: 'gym-1' } as never
		});
		s.deliver({ case: 'roomState', value: { inviteCode: 'ABC234', members: [me, pal] } as never });
		expect(s.made).toHaveLength(1);
		expect(s.made[0].status).toEqual([{ head: 2, acked: 1 }]);
		expect(s.made[0].events).toEqual([{ version: 2, eventId: 'gym:1', recipeId: 'gym-1' }]);

		s.deliver({ case: 'roomState', value: { inviteCode: 'XYZ789', members: [me] } as never });
		expect(s.made).toHaveLength(2);
		s.deliver({ case: 'roomState', value: { inviteCode: '', members: [] } as never });
		expect(s.room.campaign).toBeNull();
	});

	it('sends acks as CampaignAck', () => {
		const s = withCampaign();
		s.room.ackCampaign(3);
		expect(s.sent).toContainEqual({ case: 'campaignAck', value: { appliedVersion: 3n } });
	});
});
