import { describe, expect, it } from 'vitest';
import type { Read, Write } from '../game/checks';
import { FLAGS_OFFSET, VARS_OFFSET } from '../game/flags';
import { diffProgress } from './diff';

const SB1 = 0x202552c;

function bus() {
	const mem = new Map<number, number>();
	const write: Write = (a, d) => d.forEach((b, i) => mem.set(a + i, b));
	const read: Read = (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	write(0x3005008, Uint8Array.of(0x2c, 0x55, 0x02, 0x02));
	return { read, write };
}

describe('diffProgress', () => {
	it('lists flags set and cleared and vars changed between two saves', () => {
		const before = bus();
		const after = bus();
		before.write(SB1 + FLAGS_OFFSET + 0x10, Uint8Array.of(0b0000_0001)); // flag 0x80
		after.write(SB1 + FLAGS_OFFSET + 0x104, Uint8Array.of(0b0000_0001)); // flag 0x820
		after.write(SB1 + FLAGS_OFFSET + 0x11f, Uint8Array.of(0b1000_0000)); // flag 0x8ff
		before.write(SB1 + VARS_OFFSET + 2, Uint8Array.of(1, 0));
		after.write(SB1 + VARS_OFFSET + 2, Uint8Array.of(2, 1));
		expect(diffProgress(before.read, after.read)).toEqual({
			flagsSet: [0x820, 0x8ff],
			flagsCleared: [0x80],
			vars: [{ id: 0x4001, before: 1, after: 0x102 }]
		});
	});

	it("also covers CFRU's expanded flags and vars (leader and story flags, var 0x5011)", () => {
		const before = bus();
		const after = bus();
		after.write(0x0203b174 + 0x1b9, Uint8Array.of(1 << 5)); // flag 0x16cd
		before.write(0x0203b174 + 0x1ff, Uint8Array.of(0x80)); // flag 0x18ff
		after.write(0x0203b374 + 0x22, Uint8Array.of(21, 0)); // var 0x5011
		before.write(0x0203b374 + 0x3fe, Uint8Array.of(1, 0)); // var 0x51ff
		expect(diffProgress(before.read, after.read)).toEqual({
			flagsSet: [0x16cd],
			flagsCleared: [0x18ff],
			vars: [
				{ id: 0x5011, before: 0, after: 21 },
				{ id: 0x51ff, before: 1, after: 0 }
			]
		});
	});

	it('is empty for identical saves', () => {
		const a = bus();
		expect(diffProgress(a.read, a.read)).toEqual({ flagsSet: [], flagsCleared: [], vars: [] });
	});
});
