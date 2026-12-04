import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findLiteralRefs } from './literals';
import { CANDIDATES, CODE_ANCHORS } from './symbols';

describe('findLiteralRefs', () => {
	it('returns ROM addresses of 4-byte-aligned little-endian occurrences only', () => {
		const rom = new Uint8Array(16);
		const v = new DataView(rom.buffer);
		v.setUint32(4, 0x02024029, true);
		rom.set([0x29, 0x40, 0x02, 0x02], 9); // unaligned copy: not a literal-pool entry
		expect(findLiteralRefs(rom, 0x02024029)).toEqual([0x08000004]);
	});
});

const romPath = process.env.UT_UNBOUND_ROM;
describe.skipIf(!romPath)('literal references in the real ROM (UT_UNBOUND_ROM)', () => {
	it('counts references for every candidate', () => {
		const rom = new Uint8Array(readFileSync(romPath as string));
		const counts = Object.fromEntries(
			[...CANDIDATES, ...CODE_ANCHORS].map((c) => [c.name, findLiteralRefs(rom, c.address).length])
		);
		console.log(JSON.stringify(counts));
		expect(Object.keys(counts)).toHaveLength(CANDIDATES.length + CODE_ANCHORS.length);
	});
});
