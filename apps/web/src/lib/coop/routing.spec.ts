import { describe, expect, it } from 'vitest';
import { routeKeys } from './routing';

// gBattleExecBuffer bits observed in the solo tag battle (docs/research/battle-spike.md):
// 0x1 / 0x9 while bank 0 chooses, 0x4 while bank 2 chooses, 0x7 during shared animations.
describe('routeKeys', () => {
	it('gives the guest the keypad while only bank 2 has a pending command', () => {
		expect(routeKeys({ execBuffer: 0x4 }, 0x1, 0x2)).toBe(0x2);
		expect(routeKeys({ execBuffer: 0xc }, 0x1, 0x2)).toBe(0x2);
	});

	it('gives the host the keypad whenever bank 0 is busy or nobody is', () => {
		expect(routeKeys({ execBuffer: 0x1 }, 0x1, 0x2)).toBe(0x1);
		expect(routeKeys({ execBuffer: 0x9 }, 0x1, 0x2)).toBe(0x1);
		expect(routeKeys({ execBuffer: 0x7 }, 0x1, 0x2)).toBe(0x1);
		expect(routeKeys({ execBuffer: 0 }, 0x1, 0x2)).toBe(0x1);
	});
});
