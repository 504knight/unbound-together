import { describe, expect, it } from 'vitest';
import { routeKeys } from './routing';

describe('routeKeys', () => {
	it('gives the host the keypad outside the battle loop', () => {
		expect(routeKeys({ inBattleLoop: false, activeBattler: 2 }, 0x1, 0x2)).toBe(0x1);
	});

	it('gives the guest the keypad while bank 2 is active in the battle loop', () => {
		expect(routeKeys({ inBattleLoop: true, activeBattler: 2 }, 0x1, 0x2)).toBe(0x2);
		expect(routeKeys({ inBattleLoop: true, activeBattler: 0 }, 0x1, 0x2)).toBe(0x1);
	});
});
