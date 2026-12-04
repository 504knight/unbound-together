/**
 * The co-op room as the UI sees it: connection state, members, invite code, errors in
 * plain words, and the partner's latest positions for the overlay. Wraps a NetClient.
 */
import type { PlayerState } from '../game/player-state';
import type { ConnState, NetClient } from '../net/client';
import type { Envelope } from '../net/codec';
import type { Member } from '../net/gen/unbound/v1/room_pb';
import { ErrorCode } from '../net/gen/unbound/v1/session_pb';
import { interpolate, PresencePublisher, PUBLISH_MIN_MS, STEP_MS, type Timed } from './presence';

export type RoomNet = Pick<
	NetClient,
	'state' | 'lastRoomCode' | 'connect' | 'send' | 'on' | 'onState' | 'close' | 'checkAlive'
>;
export type RoomMember = Pick<Member, 'sessionId' | 'displayName' | 'online'>;

const ERROR_TEXT: Partial<Record<ErrorCode, string>> = {
	[ErrorCode.ROOM_FULL]: 'That room already has two players.',
	[ErrorCode.ROM_MISMATCH]: 'Your partner is using a different game file.',
	[ErrorCode.ROOM_NOT_FOUND]: 'No room has that code.',
	[ErrorCode.BAD_VERSION]: 'This app is out of date. Reload the page.'
};

export class RoomController {
	conn: ConnState = $state('idle');
	sessionId = $state('');
	code = $state('');
	members: RoomMember[] = $state([]);
	error = $state('');
	readonly partner: RoomMember | null = $derived(
		this.members.find((m) => m.sessionId !== this.sessionId) ?? null
	);

	#prev: Timed | null = null;
	#cur: Timed | null = null;
	readonly #publisher: PresencePublisher;

	constructor(
		private readonly net: RoomNet,
		private readonly now: () => number
	) {
		this.#publisher = new PresencePublisher(
			(s, frame) => this.net.send({ case: 'playerState', value: { ...s, frame } as never }),
			now
		);
		net.on((env) => this.#receive(env));
		net.onState((s) => {
			this.conn = s;
			// After our own reconnect the partner may hold a stale position: send ours again.
			if (s === 'online') this.#publisher.reset();
			if (s === 'room-lost') {
				this.#leftRoom();
				this.error = 'Room closed. You can keep playing on your own.';
			}
		});
	}

	get lastRoomCode(): string {
		return this.net.lastRoomCode;
	}

	start(displayName: string, romSha1: string): void {
		this.error = '';
		this.net.connect(displayName, romSha1);
	}

	create(): void {
		this.error = '';
		this.net.send({ case: 'roomCreate', value: {} as never });
	}

	join(code: string): void {
		this.error = '';
		this.net.send({ case: 'roomJoin', value: { inviteCode: code.trim().toUpperCase() } as never });
	}

	leave(): void {
		this.net.send({ case: 'roomLeave', value: {} as never });
	}

	/** Probe the connection (page became visible or the device came back online). */
	checkAlive(): void {
		this.net.checkAlive();
	}

	disconnect(): void {
		this.net.close();
		this.#leftRoom();
	}

	/** Call every frame with the local state; sends only while a partner can see it. */
	publish(s: PlayerState | null, frame: number): void {
		if (this.partner?.online) this.#publisher.offer(s, frame);
	}

	/** The partner's interpolated tile position, or null if unknown or offline. */
	partnerAt(nowMs: number): { x: number; y: number; mapGroup: number; mapNum: number } | null {
		const cur = this.#cur;
		if (!cur || !this.partner?.online) return null;
		const prev = this.#prev;
		const stepMs = prev
			? Math.min(STEP_MS, Math.max(PUBLISH_MIN_MS, cur.atMs - prev.atMs))
			: STEP_MS;
		return {
			...interpolate(prev, cur, nowMs, stepMs),
			mapGroup: cur.state.mapGroup,
			mapNum: cur.state.mapNum
		};
	}

	#receive(env: Envelope): void {
		const p = env.payload;
		switch (p.case) {
			case 'helloAck':
				this.sessionId = p.value.sessionId;
				return;
			case 'roomState': {
				const hadPartner = this.partner?.online ?? false;
				this.code = p.value.inviteCode;
				this.members = p.value.members.map(({ sessionId, displayName, online }) => ({
					sessionId,
					displayName,
					online
				}));
				if (!this.partner) this.#forgetPartner();
				else if (!hadPartner && this.partner.online) this.#publisher.reset();
				return;
			}
			case 'memberPresence':
				this.members = this.members.map((m) =>
					m.sessionId === p.value.sessionId ? { ...m, online: p.value.online } : m
				);
				if (p.value.sessionId === this.partner?.sessionId) {
					if (p.value.online) this.#publisher.reset();
					else this.#forgetPartner();
				}
				return;
			case 'playerState': {
				const { mapGroup, mapNum, x, y, facing, movement } = p.value;
				this.#prev = this.#cur;
				this.#cur = { state: { mapGroup, mapNum, x, y, facing, movement }, atMs: this.now() };
				return;
			}
			case 'error': {
				const text = ERROR_TEXT[p.value.code];
				if (text) this.error = text;
				return;
			}
		}
	}

	#forgetPartner(): void {
		this.#prev = null;
		this.#cur = null;
	}

	#leftRoom(): void {
		this.code = '';
		this.members = [];
		this.#forgetPartner();
	}
}
