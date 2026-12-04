import { describe, expect, it } from 'vitest';
import { crc32 } from './crc32';

const ascii = (s: string) => new TextEncoder().encode(s);

describe('crc32', () => {
	it('matches the standard check value for "123456789"', () => {
		expect(crc32(ascii('123456789'))).toBe(0xcbf43926);
	});

	it('returns 0 for empty input', () => {
		expect(crc32(new Uint8Array())).toBe(0);
	});
});
