import { describe, expect, it } from 'vitest';
import type { EmulatorDebug } from '../emulator/types';
import { INPUT_DELAY } from './lockstep';
import type { CoopMessage } from './messages';
import { CoopSession, HASH_EVERY, PARTNER_TIMEOUT_MS, START_TIMEOUT_MS } from './session';

const ROM = 'b4776b82a4c7915d0fadeaa27e013523f99dfd94';

function setup(
	role: 'host' | 'guest' = 'host',
	outcomeAfter = Infinity,
	onStep?: (session: CoopSession) => void
) {
	const sent: CoopMessage[] = [];
	const keys: number[] = [];
	let steps = 0;
	let clock = 0;
	let hooks = 0;
	const emu = {
		readBytes: (a: number, n: number) => {
			const out = new Uint8Array(n);
			if (a === 0x2023e8a && steps >= outcomeAfter) out[0] = 1; // gBattleOutcome: won
			if (a >= 0x2024284 + 300 && a < 0x2024284 + 600) out.fill(7); // party slots 3..5
			return out;
		},
		writeBytes: () => {},
		setKeys: (m: number) => keys.push(m),
		stepFrames: () => {
			steps++;
			onStep?.(session);
			return Promise.resolve();
		}
	} as unknown as EmulatorDebug;
	const session = new CoopSession(role, {
		emu,
		send: (m) => sent.push(m),
		now: () => clock,
		romSha1: ROM,
		afterFrame: () => hooks++
	});
	return {
		session,
		sent,
		keys,
		steps: () => steps,
		hooks: () => hooks,
		advanceClock: (ms: number) => (clock += ms)
	};
}

function ready(s: ReturnType<typeof setup>) {
	s.session.receive({
		t: 'hello',
		role: s.session.role === 'host' ? 'guest' : 'host',
		romSha1: ROM
	});
	s.session.begin();
}

describe('CoopSession', () => {
	it('rejects a partner running a different ROM', () => {
		const s = setup();
		s.session.receive({ t: 'hello', role: 'guest', romSha1: '0'.repeat(40) });
		expect(s.session.phase).toBe('waiting');
		expect(s.session.error).toMatch(/ROM/);
		s.session.receive({ t: 'hello', role: 'guest', romSha1: ROM });
		expect(s.session.phase).toBe('preparing');
	});

	it('steps a frame only when both inputs are known, routing the host keys outside battle', async () => {
		const s = setup();
		ready(s);
		for (let i = 0; i < INPUT_DELAY; i++) await s.session.tick(0x1);
		expect(s.steps()).toBe(INPUT_DELAY);
		await s.session.tick(0x1);
		expect(s.steps()).toBe(INPUT_DELAY); // remote input for frame 4 missing
		s.session.receive({ t: 'input', frame: INPUT_DELAY, mask: 0x2 });
		await s.session.tick(0x1);
		expect(s.steps()).toBe(INPUT_DELAY + 1);
		expect(s.keys.at(-1)).toBe(0x1);
		expect(
			s.sent.filter((m) => m.t === 'input').map((m) => (m as { frame: number }).frame)
		).toEqual([4, 5, 6, 7, 8]);
	});

	it('stops both sides on a checkpoint hash mismatch', async () => {
		const s = setup();
		ready(s);
		for (let f = INPUT_DELAY; f <= HASH_EVERY + INPUT_DELAY; f++)
			s.session.receive({ t: 'input', frame: f, mask: 0 });
		s.session.receive({ t: 'hash', frame: HASH_EVERY, sha1: 'f'.repeat(40) });
		for (let i = 0; i < HASH_EVERY + 5; i++) await s.session.tick(0);
		expect(s.session.phase).toBe('desynced');
		expect(s.session.error).toMatch(`frame ${HASH_EVERY}`);
		expect(s.steps()).toBe(HASH_EVERY);
		expect(s.sent.at(-1)).toMatchObject({ t: 'bye' });
	});

	it('gives up on a silent partner after PARTNER_TIMEOUT_MS', async () => {
		const s = setup();
		ready(s);
		s.session.receive({ t: 'input', frame: INPUT_DELAY, mask: 0 });
		for (let i = 0; i < INPUT_DELAY + 2; i++) await s.session.tick(0);
		expect(s.session.phase).toBe('battling');
		s.advanceClock(PARTNER_TIMEOUT_MS + 1);
		await s.session.tick(0);
		expect(s.session.phase).toBe('partner-lost');
		expect(s.sent.at(-1)).toMatchObject({ t: 'bye' });
	});

	it('treats a bye from the partner as partner lost', () => {
		const s = setup();
		ready(s);
		s.session.receive({ t: 'bye', reason: 'closed' });
		expect(s.session.phase).toBe('partner-lost');
	});

	it('ends on the first frame gBattleOutcome is set, keeping the partner slots of that frame', async () => {
		for (const role of ['host', 'guest'] as const) {
			const s = setup(role, 3);
			ready(s);
			for (let i = 0; i < 10; i++) await s.session.tick(0);
			expect(s.session.phase).toBe('ended');
			expect(s.steps()).toBe(3);
			expect(s.hooks()).toBe(3);
			expect(s.session.endFrame).toBe(3);
			expect(s.session.endSlots.map((m) => m[0])).toEqual([7, 7, 7]);
			expect(s.sent.some((m) => m.t === 'end')).toBe(role === 'host');
		}
	});

	it('counts checkpoints where both hashes agree', async () => {
		const a = setup('host');
		ready(a);
		for (let f = INPUT_DELAY; f <= HASH_EVERY + INPUT_DELAY; f++)
			a.session.receive({ t: 'input', frame: f, mask: 0 });
		for (let i = 0; i < HASH_EVERY; i++) await a.session.tick(0);
		const local = a.sent.find((m) => m.t === 'hash') as { sha1: string };
		a.session.receive({ t: 'hash', frame: HASH_EVERY, sha1: local.sha1 });
		expect(a.session.hashesMatched).toBe(1);
		expect(a.session.phase).toBe('battling');
	});

	it('gives the partner START_TIMEOUT_MS to load the start state before its first input', async () => {
		const s = setup();
		ready(s);
		for (let i = 0; i < INPUT_DELAY + 1; i++) await s.session.tick(0);
		s.advanceClock(PARTNER_TIMEOUT_MS + 1);
		await s.session.tick(0);
		expect(s.session.phase).toBe('battling');
		s.advanceClock(START_TIMEOUT_MS);
		await s.session.tick(0);
		expect(s.session.phase).toBe('partner-lost');
	});

	it('keeps inputs that arrive before begin()', async () => {
		const s = setup('guest');
		s.session.receive({ t: 'hello', role: 'host', romSha1: ROM });
		s.session.receive({ t: 'input', frame: INPUT_DELAY, mask: 0x1 });
		s.session.begin();
		for (let i = 0; i < INPUT_DELAY + 1; i++) await s.session.tick(0);
		expect(s.steps()).toBe(INPUT_DELAY + 1);
	});

	it('never ends a session that stopped during the step', async () => {
		const s = setup('host', 1, (session) => session.receive({ t: 'bye', reason: 'gone' }));
		ready(s);
		await s.session.tick(0);
		expect(s.session.phase).toBe('partner-lost');
		expect(s.sent.some((m) => m.t === 'end' || m.t === 'hash')).toBe(false);
	});

	it('hashes the end frame and treats a mismatch there as a desync', async () => {
		const s = setup('host', 3);
		ready(s);
		s.session.receive({ t: 'hash', frame: 3, sha1: 'f'.repeat(40) });
		for (let i = 0; i < 5; i++) await s.session.tick(0);
		expect(s.sent.some((m) => m.t === 'hash' && m.frame === 3)).toBe(true);
		expect(s.session.phase).toBe('desynced');
	});

	it('is a desync when the partner ended at a frame this side passes without ending', async () => {
		const s = setup('guest');
		ready(s);
		s.session.receive({ t: 'end', frame: 2, slots: [[], [], []] as number[][] });
		for (let i = 0; i < 4; i++) await s.session.tick(0);
		expect(s.session.phase).toBe('desynced');
		expect(s.session.error).toMatch(/frame 2/);
	});
});
