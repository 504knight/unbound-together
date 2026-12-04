import { describe, expect, it } from 'vitest';
import type { EmulatorDebug } from '../emulator/types';
import { INPUT_DELAY } from './lockstep';
import type { CoopMessage } from './messages';
import { CoopSession, HASH_EVERY, PARTNER_TIMEOUT_MS } from './session';

const ROM = 'b4776b82a4c7915d0fadeaa27e013523f99dfd94';

function setup(role: 'host' | 'guest' = 'host') {
	const sent: CoopMessage[] = [];
	const keys: number[] = [];
	let steps = 0;
	let clock = 0;
	const emu = {
		readBytes: (_a: number, n: number) => new Uint8Array(n),
		writeBytes: () => {},
		setKeys: (m: number) => keys.push(m),
		stepFrames: async () => {
			steps++;
		}
	} as unknown as EmulatorDebug;
	const session = new CoopSession(role, { emu, send: (m) => sent.push(m), now: () => clock, romSha1: ROM });
	return {
		session,
		sent,
		keys,
		steps: () => steps,
		advanceClock: (ms: number) => (clock += ms)
	};
}

function ready(s: ReturnType<typeof setup>) {
	s.session.receive({ t: 'hello', role: 'guest', romSha1: ROM });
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
		expect(s.sent.filter((m) => m.t === 'input').map((m) => (m as { frame: number }).frame)).toEqual([4, 5, 6, 7, 8]);
	});

	it('stops both sides on a checkpoint hash mismatch', async () => {
		const s = setup();
		ready(s);
		for (let f = INPUT_DELAY; f <= HASH_EVERY + INPUT_DELAY; f++) s.session.receive({ t: 'input', frame: f, mask: 0 });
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
		for (let i = 0; i < INPUT_DELAY + 1; i++) await s.session.tick(0);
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
});
