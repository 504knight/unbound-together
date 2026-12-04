/**
 * The browser's one WebSocket to the server (docs/protocol/v1.md). It says Hello, keeps
 * the session alive with pings, and after a drop reconnects with backoff and resumes the
 * session, so the server replays what was missed. If the server no longer knows the
 * session (grace expired or server restarted), a player with a stored identity (ut-user)
 * says Hello again and the server puts them back in their room; without one the state
 * becomes `room-lost` and the player continues solo. A takeover (the game opened in
 * another tab or device) ends in `room-lost` for the older client: told by close code 1008
 * while online, or by SESSION_REPLACED when it resumes later, so it never takes the session back.
 */
import { create } from '@bufbuild/protobuf';
import { decode, encode, PROTOCOL_MAJOR, type Envelope } from './codec';
import { EnvelopeSchema } from './gen/unbound/v1/envelope_pb';
import { ErrorCode } from './gen/unbound/v1/session_pb';

export type ConnState = 'idle' | 'connecting' | 'online' | 'reconnecting' | 'room-lost' | 'closed';

export interface SocketLike {
	binaryType: string;
	send(data: Uint8Array): void;
	close(): void;
	onopen: (() => void) | null;
	onmessage: ((ev: { data: ArrayBuffer | Uint8Array }) => void) | null;
	onclose: ((ev?: { code?: number }) => void) | null;
}

export interface NetClientDeps {
	open(url: string): SocketLike;
	now(): number;
	setTimer(fn: () => void, ms: number): () => void;
	storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
}

export const RECONNECT_MS = [500, 1000, 2000, 4000, 8000] as const;
export const PING_EVERY_MS = 10_000;
/** A socket silent this long is treated as dead (half-open after sleep or a network change). */
export const DEAD_AFTER_MS = 25_000;
/** How long checkAlive waits for any reply to its ping. */
export const PROBE_MS = 5_000;
/** The server keeps a dropped session this long (session.ResumeGrace); after it, resuming is pointless. */
export const RESUME_GRACE_MS = 120_000;
/** The server's close code for "Opened elsewhere" (a newer session of the same player). */
const CLOSE_OPENED_ELSEWHERE = 1008;
const STORAGE_KEY = 'ut-net';
/** The player's persistent identity: kept across reloads and sessions (docs/protocol/v1.md). */
export const USER_TOKEN_KEY = 'ut-user';

interface Stored {
	sessionToken: string;
	resumeToken: string;
	lastSeq: string;
	roomCode: string;
}

type Payload = Envelope['payload'];

export class NetClient {
	#state: ConnState = 'idle';
	#socket: SocketLike | null = null;
	#name = '';
	#rom = '';
	#resumeToken = '';
	#lastSeq = 0n;
	#attempt = 0;
	#droppedAt = 0;
	#lastRecvAt = 0;
	#received = 0;
	#cancelProbe: (() => void) | null = null;
	#queue: Payload[] = [];
	#cancelTimer: (() => void) | null = null;
	readonly #listeners = new Set<(env: Envelope) => void>();
	readonly #stateListeners = new Set<(s: ConnState) => void>();

	constructor(
		private readonly url: string,
		private readonly deps: NetClientDeps
	) {}

	get state(): ConnState {
		return this.#state;
	}

	/** The room code this browser was last in, so the UI can offer to rejoin. */
	get lastRoomCode(): string {
		return this.#load()?.roomCode ?? '';
	}

	/**
	 * Starts a new session (a fresh tab never resumes: the old one may still be open). Calling it
	 * while connected replaces the session, e.g. to change the display name.
	 */
	connect(displayName: string, romSha1: string): void {
		this.#cancelTimer?.();
		this.#cancelTimer = null;
		this.#cancelProbe?.();
		this.#cancelProbe = null;
		const old = this.#socket;
		this.#socket = null;
		old?.close();
		this.#name = displayName;
		this.#rom = romSha1;
		this.#resumeToken = '';
		this.#lastSeq = 0n;
		this.#attempt = 0;
		this.#setState('connecting');
		this.#open();
	}

	/** Reliable messages wait in a queue until the connection is back; presence is dropped. */
	send(payload: Payload): void {
		if (this.#state === 'online') this.#write(payload);
		else if (
			payload.case !== 'playerState' &&
			(this.#state === 'connecting' || this.#state === 'reconnecting')
		)
			this.#queue.push(payload);
	}

	on(fn: (env: Envelope) => void): () => void {
		this.#listeners.add(fn);
		return () => this.#listeners.delete(fn);
	}

	onState(fn: (s: ConnState) => void): () => void {
		this.#stateListeners.add(fn);
		return () => this.#stateListeners.delete(fn);
	}

	close(): void {
		this.#stop('closed');
	}

	/**
	 * Pings now and drops the socket if nothing comes back within PROBE_MS. Call it when the
	 * page becomes visible or the device comes back online: iOS can leave a socket half-open.
	 */
	checkAlive(): void {
		if (this.#state !== 'online') return;
		const before = this.#received;
		this.#write({
			case: 'ping',
			value: { clientMs: BigInt(Math.round(this.deps.now())) } as never
		});
		this.#cancelProbe?.();
		this.#cancelProbe = this.deps.setTimer(() => {
			if (this.#state === 'online' && this.#received === before) this.#lost();
		}, PROBE_MS);
	}

	#open(): void {
		const socket = this.deps.open(this.url);
		socket.binaryType = 'arraybuffer';
		this.#socket = socket;
		socket.onopen = () => {
			if (socket !== this.#socket) return;
			if (this.#resumeToken)
				this.#write({
					case: 'sessionResume',
					value: { resumeToken: this.#resumeToken, lastSeq: this.#lastSeq } as never
				});
			else
				this.#write({
					case: 'hello',
					value: {
						displayName: this.#name,
						romSha1: this.#rom,
						sessionToken: '',
						userToken: this.deps.storage.getItem(USER_TOKEN_KEY) ?? ''
					} as never
				});
		};
		socket.onmessage = (ev) => {
			if (socket !== this.#socket) return;
			this.#lastRecvAt = this.deps.now();
			this.#received++;
			const env = decode(ev.data instanceof Uint8Array ? ev.data : new Uint8Array(ev.data));
			if (env) this.#receive(env);
		};
		socket.onclose = (ev) => {
			if (socket !== this.#socket) return;
			if (this.#state === 'online' && ev?.code === CLOSE_OPENED_ELSEWHERE) {
				this.#socket = null;
				this.#stop('room-lost');
			} else this.#lost();
		};
	}

	/** The current socket is gone (closed, or found dead): reconnect with backoff. */
	#lost(): void {
		const socket = this.#socket;
		this.#socket = null;
		socket?.close();
		this.#cancelTimer?.();
		this.#cancelProbe?.();
		if (this.#state === 'room-lost' || this.#state === 'closed') return;
		if (this.#state !== 'reconnecting') this.#droppedAt = this.deps.now();
		else if (this.deps.now() - this.#droppedAt > RESUME_GRACE_MS) {
			if (!this.#hasIdentity()) {
				this.#stop('room-lost');
				return;
			}
			this.#resumeToken = ''; // the session is gone server-side; start a new one
		}
		this.#setState('reconnecting');
		const delay = RECONNECT_MS[Math.min(this.#attempt, RECONNECT_MS.length - 1)];
		this.#attempt++;
		this.#cancelTimer = this.deps.setTimer(() => this.#open(), delay);
	}

	#receive(env: Envelope): void {
		if (env.seq > this.#lastSeq) this.#lastSeq = env.seq;
		const p = env.payload;
		switch (p.case) {
			case 'helloAck':
				this.#lastSeq = env.seq; // a new session numbers its messages from the start
				this.#resumeToken = p.value.resumeToken;
				if (p.value.userToken) this.deps.storage.setItem(USER_TOKEN_KEY, p.value.userToken);
				this.#save({
					sessionToken: p.value.sessionToken,
					resumeToken: p.value.resumeToken,
					roomCode: ''
				});
				this.#goOnline();
				break;
			case 'resumeAck':
				this.#goOnline();
				break;
			case 'roomState':
				this.#save({ roomCode: p.value.inviteCode });
				break;
			case 'error':
				// Only a failed resume loses the session; e.g. a mistyped invite code does not.
				if (p.value.code === ErrorCode.SESSION_REPLACED) this.#stop('room-lost');
				else if (
					this.#state === 'reconnecting' &&
					(p.value.code === ErrorCode.RESUME_EXPIRED || p.value.code === ErrorCode.UNAUTHENTICATED)
				) {
					if (this.#hasIdentity())
						this.#resumeToken = ''; // next attempt says Hello
					else this.#stop('room-lost');
				}
				break;
		}
		if (env.seq > 0n) this.#save({});
		for (const fn of this.#listeners) fn(env);
	}

	#goOnline(): void {
		this.#attempt = 0;
		this.#lastRecvAt = this.deps.now();
		this.#setState('online');
		const queued = this.#queue;
		this.#queue = [];
		for (const p of queued) this.#write(p);
		this.#schedulePing();
	}

	#schedulePing(): void {
		this.#cancelTimer?.();
		this.#cancelTimer = this.deps.setTimer(() => {
			if (this.#state !== 'online') return;
			if (this.deps.now() - this.#lastRecvAt > DEAD_AFTER_MS) {
				this.#lost();
				return;
			}
			this.#write({
				case: 'ping',
				value: { clientMs: BigInt(Math.round(this.deps.now())) } as never
			});
			this.#schedulePing();
		}, PING_EVERY_MS);
	}

	#hasIdentity(): boolean {
		return !!this.deps.storage.getItem(USER_TOKEN_KEY);
	}

	#stop(state: 'room-lost' | 'closed'): void {
		this.#setState(state);
		this.#queue = [];
		this.#cancelTimer?.();
		this.#cancelTimer = null;
		this.#cancelProbe?.();
		this.#cancelProbe = null;
		const s = this.#socket;
		this.#socket = null;
		s?.close();
		if (state === 'room-lost') this.#save({ resumeToken: '', roomCode: '' });
	}

	#write(payload: Payload): void {
		const env = create(EnvelopeSchema, {
			protocolVersion: PROTOCOL_MAJOR,
			ack: this.#lastSeq,
			sentAtMs: BigInt(Math.round(this.deps.now())),
			payload
		});
		this.#socket?.send(encode(env));
	}

	#setState(s: ConnState): void {
		if (s === this.#state) return;
		this.#state = s;
		for (const fn of this.#stateListeners) fn(s);
	}

	#load(): Stored | null {
		try {
			return JSON.parse(this.deps.storage.getItem(STORAGE_KEY) ?? 'null') as Stored | null;
		} catch {
			return null;
		}
	}

	#save(patch: Partial<Stored>): void {
		const prev = this.#load() ?? { sessionToken: '', resumeToken: '', lastSeq: '0', roomCode: '' };
		this.deps.storage.setItem(
			STORAGE_KEY,
			JSON.stringify({ ...prev, ...patch, lastSeq: this.#lastSeq.toString() })
		);
	}
}
