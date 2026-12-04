import { describe, expect, it } from 'vitest';
import { hashMemory, maskAt } from './replay';

describe('maskAt', () => {
	const script = [
		{ frame: 0, mask: 1 },
		{ frame: 10, mask: 0x40 }
	];

	it('is 0 with no events', () => {
		expect(maskAt([], 5)).toBe(0);
	});

	it('holds each mask until the next event', () => {
		expect(maskAt(script, 9)).toBe(1);
		expect(maskAt(script, 10)).toBe(0x40);
	});
});

describe('hashMemory', () => {
	const ram = new Map<number, number>();
	const read = (address: number, length: number) => {
		const out = new Uint8Array(length);
		for (let i = 0; i < length; i++) out[i] = ram.get(address + i) ?? (address + i) & 0xff;
		return out;
	};

	it('is a stable sha1 hex that changes when one EWRAM byte changes', async () => {
		const a = await hashMemory(read);
		expect(a).toMatch(/^[0-9a-f]{40}$/);
		expect(await hashMemory(read)).toBe(a);
		ram.set(0x02012345, 0xee);
		expect(await hashMemory(read)).not.toBe(a);
	});
});
