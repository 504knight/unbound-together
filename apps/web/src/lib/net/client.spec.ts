import { create } from '@bufbuild/protobuf';
import { describe, expect, it } from 'vitest';
import {
	DEAD_AFTER_MS,
	NetClient,
	PING_EVERY_MS,
	PROBE_MS,
	RECONNECT_MS,
	RESUME_GRACE_MS,
	USER_TOKEN_KEY,
	type SocketLike
} from './client';
import { decode, encode, type Envelope } from './codec';
import { EnvelopeSchema } from './gen/unbound/v1/envelope_pb';
import { ErrorCode } from './gen/unbound/v1/session_pb';

const ROM = 'b4776b82a4c7915d0fadeaa27e013523f99dfd94';

class FakeSocket implements SocketLike {
	binaryType = '';
	sent: Envelope[] = [];
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((ev: { data: ArrayBuffer | Uint8Array }) => void) | null = null;
	onclose: ((ev?: { code?: number }) => void) | null = null;
	send(data: Uint8Array) {
		this.sent.push(decode(data)!);
	}
	close() {
		this.closed = true;
	}
	deliver(payload: Envelope['payload'], seq = 0) {
		this.onmessage?.({
			data: encode(create(EnvelopeSchema, { protocolVersion: 1, seq: BigInt(seq), payload }))
		});
	}
	drop(code?: number) {
		this.onclose?.(code === undefined ? undefined : { code });
	}
}

function setup() {
	const sockets: FakeSocket[] = [];
	const timers: { fn: () => void; at: number; cancelled: boolean }[] = [];
	const store = new Map<string, string>();
	let clock = 0;
	const client = new NetClient('ws://test/ws', {
		open: () => {
			const s = new FakeSocket();
			sockets.push(s);
			return s;
		},
		now: () => clock,
		setTimer: (fn, ms) => {
			const t = { fn, at: clock + ms, cancelled: false };
			timers.push(t);
			return () => (t.cancelled = true);
		},
		storage: {
			getItem: (k) => store.get(k) ?? null,
			setItem: (k, v) => void store.set(k, v),
			removeItem: (k) => void store.delete(k)
		}
	});
	const advance = (ms: number) => {
		clock += ms;
		for (const t of timers.filter((t) => !t.cancelled && t.at <= clock)) {
			t.cancelled = true;
			t.fn();
		}
	};
	return { client, sockets, advance, store, last: () => sockets[sockets.length - 1] };
}

function online() {
	const s = setup();
	s.client.connect('Ash', ROM);
	s.last().onopen?.();
	s.last().deliver(
		{ case: 'helloAck', value: { sessionId: 'a', sessionToken: 't', resumeToken: 'r' } as never },
		1
	);
	return s;
}

describe('NetClient', () => {
	it('connecting again (a rename) closes the old socket and says Hello with the new name', () => {
		const s = online();
		s.store.set(USER_TOKEN_KEY, 'user-1');
		const old = s.last();
		s.client.connect('Ashley', ROM);
		expect(old.closed).toBe(true);
		s.last().onopen?.();
		const hello = s.last().sent[0].payload;
		expect(hello.case).toBe('hello');
		expect(hello.value).toMatchObject({ displayName: 'Ashley', userToken: 'user-1' });
		old.drop(); // the server closes the replaced connection: no reconnect from it
		s.advance(60_000);
		expect(s.sockets.length).toBe(2);
	});

	it('sends Hello first and goes online on HelloAck', () => {
		const s = setup();
		s.client.connect('Ash', ROM);
		expect(s.client.state).toBe('connecting');
		s.last().onopen?.();
		expect(s.last().sent[0].payload).toMatchObject({
			case: 'hello',
			value: { displayName: 'Ash', romSha1: ROM }
		});
		expect(s.last().sent[0].protocolVersion).toBe(1);
		s.last().deliver(
			{ case: 'helloAck', value: { sessionId: 'a', sessionToken: 't', resumeToken: 'r' } as never },
			1
		);
		expect(s.client.state).toBe('online');
	});

	it('reconnects with backoff and resumes from the last seq it saw', () => {
		const s = online();
		s.last().deliver({ case: 'roomState', value: { inviteCode: 'ABC234' } as never }, 5);
		s.last().drop();
		expect(s.client.state).toBe('reconnecting');
		s.advance(RECONNECT_MS[0] - 1);
		expect(s.sockets).toHaveLength(1);
		s.advance(1);
		expect(s.sockets).toHaveLength(2);
		s.last().onopen?.();
		expect(s.last().sent[0].payload).toMatchObject({
			case: 'sessionResume',
			value: { resumeToken: 'r', lastSeq: 5n }
		});
		s.last().deliver({ case: 'resumeAck', value: {} as never }, 0);
		expect(s.client.state).toBe('online');
	});

	it('backs off 0.5, 1, 2, 4, 8 s and stays at 8 s', () => {
		const s = online();
		let opened = 1;
		for (const ms of [...RECONNECT_MS, 8000]) {
			s.last().drop();
			s.advance(ms - 1);
			expect(s.sockets).toHaveLength(opened);
			s.advance(1);
			expect(s.sockets).toHaveLength(++opened);
		}
		expect(RECONNECT_MS).toEqual([500, 1000, 2000, 4000, 8000]);
	});

	it('gives up with room-lost when the resume has expired', () => {
		const s = online();
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		s.last().deliver({
			case: 'error',
			value: { code: ErrorCode.RESUME_EXPIRED, message: '' } as never
		});
		s.last().drop();
		expect(s.client.state).toBe('room-lost');
		s.advance(60_000);
		expect(s.sockets).toHaveLength(2);
	});

	it('treats an unknown session on resume (server restarted) as room-lost', () => {
		const s = online();
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		s.last().deliver({
			case: 'error',
			value: { code: ErrorCode.UNAUTHENTICATED, message: '' } as never
		});
		expect(s.client.state).toBe('room-lost');
	});

	it('says Hello again after a server restart when the player has an identity', () => {
		const s = online();
		s.store.set('ut-user', 'me-token');
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		expect(s.last().sent[0].payload.case).toBe('sessionResume');
		s.last().deliver({
			case: 'error',
			value: { code: ErrorCode.UNAUTHENTICATED, message: '' } as never
		});
		s.last().drop(1008);
		expect(s.client.state).toBe('reconnecting');
		s.advance(RECONNECT_MS[1]);
		s.last().onopen?.();
		expect(s.last().sent[0].payload).toMatchObject({
			case: 'hello',
			value: { userToken: 'me-token' }
		});
	});

	it('keeps trying with Hello past the grace period when the player has an identity', () => {
		const s = online();
		s.store.set('ut-user', 'me-token');
		s.last().drop();
		for (let t = 0; t <= RESUME_GRACE_MS; t += 8000) {
			s.advance(8000);
			s.last().drop();
		}
		expect(s.client.state).toBe('reconnecting');
		s.advance(8000);
		s.last().onopen?.();
		expect(s.last().sent[0].payload.case).toBe('hello');
	});

	it('stops when its resume finds the session replaced (opened elsewhere while asleep)', () => {
		const s = online();
		s.store.set('ut-user', 'me-token');
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		s.last().deliver({
			case: 'error',
			value: { code: ErrorCode.SESSION_REPLACED, message: '' } as never
		});
		s.last().drop(1008);
		expect(s.client.state).toBe('room-lost');
		s.advance(60_000);
		expect(s.sockets).toHaveLength(2);
	});

	it('counts seq from the new session after falling back to Hello', () => {
		const s = online();
		s.store.set('ut-user', 'me-token');
		s.last().deliver({ case: 'pong', value: {} as never }, 40);
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		s.last().deliver({
			case: 'error',
			value: { code: ErrorCode.UNAUTHENTICATED, message: '' } as never
		});
		s.last().drop(1008);
		s.advance(RECONNECT_MS[1]);
		s.last().onopen?.();
		s.last().deliver({ case: 'helloAck', value: { resumeToken: 'r2' } as never }, 1);
		s.last().deliver({ case: 'roomState', value: { inviteCode: 'ABC234' } as never }, 2);
		s.last().drop();
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		expect(s.last().sent[0].payload).toMatchObject({
			case: 'sessionResume',
			value: { resumeToken: 'r2', lastSeq: 2n }
		});
	});

	it('stops when the game was opened elsewhere instead of taking the session back', () => {
		const s = online();
		s.store.set('ut-user', 'me-token');
		s.last().drop(1008);
		expect(s.client.state).toBe('room-lost');
		s.advance(60_000);
		expect(s.sockets).toHaveLength(1);
	});

	it('gives up with room-lost once the server-side grace period has passed', () => {
		const s = online();
		s.last().drop();
		for (let t = 0; t <= RESUME_GRACE_MS; t += 8000) {
			s.advance(8000);
			s.last().drop(); // server unreachable
		}
		expect(s.client.state).toBe('room-lost');
		const opened = s.sockets.length;
		s.advance(60_000);
		expect(s.sockets).toHaveLength(opened);
	});

	it('queues reliable messages while reconnecting but drops player_state', () => {
		const s = online();
		s.last().drop();
		s.client.send({ case: 'playerState', value: { x: 1 } as never });
		s.client.send({ case: 'roomJoin', value: { inviteCode: 'ABC234' } as never });
		s.advance(RECONNECT_MS[0]);
		s.last().onopen?.();
		s.last().deliver({ case: 'resumeAck', value: {} as never });
		expect(s.last().sent.map((e) => e.payload.case)).toEqual(['sessionResume', 'roomJoin']);
	});

	it('sends the stored player token in Hello and stores a new one', () => {
		const s = setup();
		s.store.set('ut-user', 'old-token');
		s.client.connect('Ash', ROM);
		s.last().onopen?.();
		expect(s.last().sent[0].payload).toMatchObject({
			case: 'hello',
			value: { userToken: 'old-token' }
		});
		s.last().deliver({ case: 'helloAck', value: { resumeToken: 'r', userToken: '' } as never }, 1);
		expect(s.store.get('ut-user')).toBe('old-token');
		s.last().deliver(
			{ case: 'helloAck', value: { resumeToken: 'r', userToken: 'new-token' } as never },
			2
		);
		expect(s.store.get('ut-user')).toBe('new-token');
	});

	it('remembers the session and room code under ut-net', () => {
		const s = online();
		s.last().deliver(
			{ case: 'roomState', value: { inviteCode: 'ABC234', roomId: 'x' } as never },
			2
		);
		expect(JSON.parse(s.store.get('ut-net')!)).toMatchObject({
			sessionToken: 't',
			roomCode: 'ABC234'
		});
	});

	it('treats a silent socket as dropped and reconnects (half-open after sleep)', () => {
		const s = online();
		s.advance(DEAD_AFTER_MS + PING_EVERY_MS);
		expect(s.client.state).toBe('reconnecting');
		s.advance(RECONNECT_MS[0]);
		expect(s.sockets).toHaveLength(2);
	});

	it('keeps a socket that answers pings', () => {
		const s = online();
		for (let t = 0; t < 6; t++) {
			s.advance(PING_EVERY_MS);
			s.last().deliver({ case: 'pong', value: {} as never });
		}
		expect(s.client.state).toBe('online');
		expect(s.sockets).toHaveLength(1);
	});

	it('checkAlive drops a socket that does not answer within PROBE_MS', () => {
		const s = online();
		s.client.checkAlive();
		expect(s.last().sent.at(-1)?.payload.case).toBe('ping');
		s.advance(PROBE_MS);
		expect(s.client.state).toBe('reconnecting');
	});
});
