import { describe, expect, it } from 'vitest';
import { diffSnapshots, readBattleSnapshot } from './battle-state';
import type { Read } from './checks';

function fakeBus(writes: Record<number, Uint8Array>): Read {
	return (address, length) => {
		const out = new Uint8Array(length);
		for (const [start, bytes] of Object.entries(writes)) {
			for (let i = 0; i < bytes.length; i++) {
				const at = Number(start) + i - address;
				if (at >= 0 && at < length) out[at] = bytes[i];
			}
		}
		return out;
	};
}
const u32s = (...n: number[]) => new Uint8Array(new Uint32Array(n).buffer);
const u16 = (n: number) => new Uint8Array(new Uint16Array([n]).buffer);

describe('readBattleSnapshot', () => {
	it('reads the battle fields at their candidate addresses', () => {
		const read = fakeBus({
			0x30030f4: u32s(0x08011101),
			0x2022b4c: u32s(0x400009),
			0x2023bcc: new Uint8Array([4]),
			0x2023bc4: new Uint8Array([2]),
			0x2023bc8: u32s(0x4),
			0x3004fe0: u32s(0x0802ea11, 0x08035a99, 0x0802e3b5, 0x08035a99),
			[0x2023be4 + 2 * 0x58]: u16(346),
			0x2023e8a: new Uint8Array([1])
		});
		const s = readBattleSnapshot(read, 7);
		expect(s).toMatchObject({
			frame: 7,
			callback2: 0x08011101,
			battleTypeFlags: 0x400009,
			battlersCount: 4,
			activeBattler: 2,
			execBuffer: 4,
			controllers: [0x0802ea11, 0x08035a99, 0x0802e3b5, 0x08035a99],
			partySpecies: [0, 0, 0, 0, 0, 0],
			battleMonSpecies: [0, 0, 346, 0],
			outcome: 1
		});
	});
});

describe('diffSnapshots', () => {
	const base = readBattleSnapshot(fakeBus({}), 1);

	it('names the changed fields and ignores the frame number', () => {
		expect(diffSnapshots(base, { ...base, frame: 2 })).toEqual([]);
		expect(diffSnapshots(base, { ...base, frame: 2, activeBattler: 2 })).toEqual(['activeBattler']);
		expect(diffSnapshots(base, { ...base, controllers: [0, 0, 1, 0] })).toEqual(['controllers']);
	});
});
