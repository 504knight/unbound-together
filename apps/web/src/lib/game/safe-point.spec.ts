import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import { isSafePoint } from './safe-point';

const CB2_OVERWORLD = 0x080565b5;

function bus(callback2: number, scriptContext2: number): Read {
	const mem = new Map<number, number>();
	const put = (a: number, v: number, n: number) => {
		for (let i = 0; i < n; i++) mem.set(a + i, (v >>> (8 * i)) & 0xff);
	};
	put(0x30030f0 + 4, callback2, 4); // gMain.callback2
	put(0x3000f9c, scriptContext2, 1); // sScriptContext2Enabled
	return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
}

describe('isSafePoint', () => {
	it('is true in the overworld with no script running', () => {
		expect(isSafePoint(bus(CB2_OVERWORLD, 0))).toBe(true);
	});

	it('is false while a script runs (an NPC talks, a menu is open, the game saves)', () => {
		expect(isSafePoint(bus(CB2_OVERWORLD, 1))).toBe(false);
	});

	it('is false outside the overworld (battle, bag, title screen)', () => {
		expect(isSafePoint(bus(0x08011101, 0))).toBe(false);
	});
});
