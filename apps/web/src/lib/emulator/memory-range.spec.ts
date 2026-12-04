import { describe, expect, it } from 'vitest';
import { assertMemoryRange, MAX_TRANSFER } from './memory-range';

describe('assertMemoryRange', () => {
	it('accepts a normal EWRAM read', () => {
		expect(() => assertMemoryRange(0x02000000, 0x40000)).not.toThrow();
	});

	it('rejects non-integer or negative values', () => {
		expect(() => assertMemoryRange(0x02000000 + 0.5, 4)).toThrow(/address/);
		expect(() => assertMemoryRange(-1, 4)).toThrow(/address/);
		expect(() => assertMemoryRange(0x02000000, -4)).toThrow(/length/);
	});

	it('rejects transfers above the limit and ranges past 32 bits', () => {
		expect(() => assertMemoryRange(0x02000000, MAX_TRANSFER + 1)).toThrow(/length/);
		expect(() => assertMemoryRange(0xfffffffe, 4)).toThrow(/32-bit/);
	});
});
