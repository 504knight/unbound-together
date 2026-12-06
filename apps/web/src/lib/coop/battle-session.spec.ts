import { describe, expect, it } from 'vitest';
import type { EmulatorDebug } from '../emulator/types';
import { BattleSession, HASH_EVERY, type BattleTransport } from './battle-session';
import { CATCH_UP_MAX, packKeys, type Side } from './turn-lockstep';

const EXEC = 0x2023bc8;
const OUTCOME = 0x2023e8a;
const SLOT3 = 0x2024284 + 300;

interface Opts {
	exec?: (step: number) => number;
	outcomeAt?: number;
	localWord?: () => number;
	corruptChecksumAt?: number;
	memByte?: number;
}

function setup(me: Side, o: Opts = {}) {
	const sent = {
		inputs: [] as [number, number[]][],
		sums: [] as [number, string][],
		results: [] as object[],
		order: [] as string[]
	};
	const keys: number[] = [];
	const hooks: [number, number][] = [];
	let steps = 0;
	const emu = {
		readBytes: (a: number, n: number) => {
			const out = new Uint8Array(n);
			if (a === EXEC) out[0] = (o.exec ?? (() => 0x1))(steps);
			if (a === OUTCOME && o.outcomeAt !== undefined && steps >= o.outcomeAt) out[0] = 1;
			if (a >= SLOT3 && a < SLOT3 + 300) out.fill(7);
			if (a === 0x02000000) out[0] = o.memByte ?? 0;
			return out;
		},
		writeBytes: () => {},
		setKeys: (m: number) => keys.push(m),
		stepFrames: () => {
			steps++;
			return Promise.resolve();
		}
	} as unknown as EmulatorDebug;
	const transport: BattleTransport = {
		sendInput: (f, w) => {
			sent.inputs.push([f, [...w]]);
			sent.order.push(`input ${f}+${w.length}`);
		},
		sendChecksum: (f, h) => sent.sums.push([f, h]),
		sendResult: (r) => {
			sent.results.push(r);
			sent.order.push('result');
		}
	};
	const session = new BattleSession(me, {
		emu,
		transport,
		now: () => 0,
		afterFrame: (f, w) => hooks.push([f, w]),
		localWord: o.localWord ?? (() => 0x10),
		corruptChecksumAt: o.corruptChecksumAt
	});
	return { session, sent, keys, hooks, steps: () => steps };
}

async function ticks(s: { session: BattleSession }, n: number) {
	for (let i = 0; i < n; i++) await s.session.tick();
}

describe('battle session', () => {
	it('the frame owner runs without waiting and streams its words', async () => {
		const s = setup('host');
		s.session.begin();
		await ticks(s, 3);
		expect(s.steps()).toBe(3);
		const frames = s.sent.inputs.flatMap(([f, w]) => w.map((_, i) => f + i));
		expect(frames).toEqual([0, 1, 2]);
		expect(s.keys).toEqual([0x10, 0x10, 0x10]);
	});

	it("the non-owner waits for the partner's word, then runs it", async () => {
		const s = setup('guest');
		s.session.begin();
		await s.session.tick();
		expect(s.steps()).toBe(0);
		expect(s.session.waitingForPartner).toBe(true);
		s.session.receiveInput(0, [0x20]);
		await s.session.tick();
		expect(s.steps()).toBe(1);
		expect(s.keys).toEqual([0x20]);
		expect(s.sent.inputs).toEqual([]);
	});

	it('inputs received before begin() are kept', async () => {
		const s = setup('guest');
		s.session.receiveInput(0, [0x30]);
		s.session.begin();
		await s.session.tick();
		expect(s.keys).toEqual([0x30]);
	});

	it('catches up to CATCH_UP_MAX frames per tick when behind', async () => {
		const s = setup('guest');
		s.session.begin();
		s.session.receiveInput(0, new Array<number>(10).fill(1));
		await s.session.tick();
		expect(s.steps()).toBe(CATCH_UP_MAX);
		await ticks(s, 2);
		expect(s.steps()).toBe(10);
	});

	it("afterFrame sees the frame's word, including the guest's pick bits", async () => {
		const word = packKeys(0x1, 4);
		const s = setup('guest', { exec: () => 0x4, localWord: () => word });
		s.session.begin();
		await ticks(s, 2);
		expect(s.hooks).toEqual([
			[0, word],
			[1, word]
		]);
		expect(s.sent.inputs).toEqual([
			[0, [word]],
			[1, [word]]
		]);
	});

	it('hashes every 60 frames and stops on a mismatch', async () => {
		const s = setup('host');
		s.session.begin();
		await ticks(s, HASH_EVERY);
		expect(s.sent.sums.map(([f]) => f)).toEqual([HASH_EVERY]);
		s.session.receiveChecksum(HASH_EVERY, s.sent.sums[0][1]);
		expect(s.session.phase).toBe('battling');
		await ticks(s, HASH_EVERY);
		s.session.receiveChecksum(2 * HASH_EVERY, '0'.repeat(40));
		expect(s.session.phase).toBe('stopped');
		expect(s.session.error).toMatch(/120/);
	});

	it('ends at the first outcome frame with slots and a result', async () => {
		const s = setup('host', { outcomeAt: 75 });
		s.session.begin();
		await ticks(s, 80);
		expect(s.steps()).toBe(75);
		expect(s.session.phase).toBe('ended');
		expect(s.session.endFrame).toBe(75);
		expect(s.session.outcome).toBe(1);
		expect(s.session.endSlots).toHaveLength(3);
		const digest = new Uint8Array(
			await crypto.subtle.digest('SHA-256', new Uint8Array(300).fill(7))
		);
		const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
		expect(s.sent.results).toEqual([{ outcome: 1, endFrame: 75, slotsSha256: hex }]);
		expect(s.sent.sums.map(([f]) => f)).toEqual([60, 75]);
	});

	it('the last input batch goes out before the result (the server takes input only while ACTIVE)', async () => {
		const s = setup('host', { outcomeAt: 75 });
		s.session.begin();
		await ticks(s, 80);
		const last = s.sent.order.lastIndexOf('result');
		expect(last).toBe(s.sent.order.length - 1);
		const covered = s.sent.inputs.reduce((n, [f, w]) => Math.max(n, f + w.length), 0);
		expect(covered).toBe(75);
	});

	it('a late partner checksum that disagrees cannot undo an outcome already reached', async () => {
		const s = setup('host', { outcomeAt: 75 });
		s.session.begin();
		await ticks(s, 80);
		expect(s.session.phase).toBe('ended');
		s.session.receiveChecksum(60, 'f'.repeat(40));
		expect(s.session.phase).toBe('ended');
		expect(s.session.outcome).not.toBe(0);
	});

	it('a lying partner stops the session', async () => {
		const s = setup('guest');
		s.session.begin();
		s.session.receiveInput(5, [1]);
		await s.session.tick();
		expect(s.session.phase).toBe('stopped');
		expect(s.session.error).toMatch(/skipped frame 0/);
	});

	it('corruptChecksumAt sends a wrong hash at that frame', async () => {
		const honest = setup('host');
		const liar = setup('host', { corruptChecksumAt: 60 });
		for (const s of [honest, liar]) {
			s.session.begin();
			await ticks(s, 60);
		}
		expect(liar.sent.sums[0][1]).not.toBe(honest.sent.sums[0][1]);
		expect(liar.sent.sums[0][1]).toMatch(/^[0-9a-f]{40}$/);
	});

	it('a stop is final', async () => {
		const s = setup('host');
		s.session.begin();
		s.session.stop('quit');
		await ticks(s, 3);
		expect(s.steps()).toBe(0);
		expect(s.session.phase).toBe('stopped');
	});
});
