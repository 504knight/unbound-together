import { describe, expect, it } from 'vitest';
import { keysToMask } from './keys';

describe('keysToMask', () => {
	it('maps buttons to GBA KEYINPUT bits', () => {
		expect(keysToMask([])).toBe(0);
		expect(keysToMask(['A'])).toBe(0x001);
		expect(keysToMask(['Start', 'Up'])).toBe(0x048);
	});

	it('ignores duplicates', () => {
		expect(keysToMask(['L', 'R', 'A', 'A'])).toBe(0x301);
	});
});
