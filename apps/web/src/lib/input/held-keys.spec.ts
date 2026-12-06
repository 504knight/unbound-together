import { describe, expect, it } from 'vitest';
import { HeldKeys } from './held-keys.ts';

function setup(running: boolean) {
	const calls: string[] = [];
	const core = {
		press: (b: string) => calls.push(`press ${b}`),
		release: (b: string) => calls.push(`release ${b}`)
	};
	const state = { running };
	return { calls, state, keys: new HeldKeys(core, () => state.running) };
}

describe('held keys', () => {
	it('tracks the held mask and passes keys to the core while free-running', () => {
		const t = setup(false);
		t.keys.press('A');
		t.keys.press('Left');
		t.keys.release('A');
		expect(t.keys.mask).toBe(1 << 5);
		expect(t.calls).toEqual(['press A', 'press Left', 'release A']);
	});

	it('during a battle neither press nor release reaches the core (keys go by key words only)', () => {
		const t = setup(true);
		t.keys.press('A');
		t.keys.release('A');
		t.keys.press('B');
		expect(t.keys.mask).toBe(1 << 1);
		expect(t.calls).toEqual([]);
	});
});
