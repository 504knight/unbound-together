import { describe, expect, it } from 'vitest';
import { parseMessage, type CoopMessage } from './messages';

const mon = Array.from({ length: 100 }, (_, i) => i);

describe('parseMessage', () => {
	it('round-trips every message type through JSON', () => {
		const all: CoopMessage[] = [
			{ t: 'hello', role: 'guest', romSha1: 'b4776b82a4c7915d0fadeaa27e013523f99dfd94' },
			{ t: 'guest-mons', mons: [mon, mon] },
			{ t: 'start', state: [1, 2, 3], epochMs: 1767225600000, guestSlot3Species: 346 },
			{ t: 'input', firstFrame: 12, words: [0x1, 0x40001] },
			{ t: 'hash', frame: 60, sha1: '4ede9f0f9bd6e293ce5e1eec9ea695955f8ff27b' },
			{ t: 'result', outcome: 1, endFrame: 900, slotsSha256: 'ab'.repeat(32) },
			{ t: 'bye', reason: 'tab closed' }
		];
		for (const m of all) expect(parseMessage(JSON.parse(JSON.stringify(m)))).toEqual(m);
	});

	it('rejects malformed messages', () => {
		expect(parseMessage({ t: 'input', firstFrame: -1, words: [1] })).toBeNull();
		expect(parseMessage({ t: 'input', firstFrame: 1, words: [0x400] })).toBeNull();
		expect(parseMessage({ t: 'input', firstFrame: 1, words: [] })).toBeNull();
		expect(parseMessage({ t: 'result', outcome: 1, endFrame: 9, slotsSha256: 'x' })).toBeNull();
		expect(parseMessage({ t: 'guest-mons', mons: [mon.slice(1)] })).toBeNull();
		expect(parseMessage({ t: 'nope' })).toBeNull();
		expect(parseMessage(null)).toBeNull();
	});
});
