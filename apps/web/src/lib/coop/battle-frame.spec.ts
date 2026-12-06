import { describe, expect, it } from 'vitest';
import { readBattleFrame } from './battle-frame';
import { fakeBus } from './fake-bus.test-util';

describe('battle frame', () => {
	it('one frame costs at most two readBytes calls', () => {
		const bus = fakeBus();
		const f = readBattleFrame(bus.read);
		f.bufferA(2);
		void f.execBuffer;
		f.controller(2);
		f.battleMon(1);
		expect(bus.reads()).toBeLessThanOrEqual(2);
	});

	it('slices match the separate reads', () => {
		const bus = fakeBus();
		bus.u8(0x2022bc4 + 2 * 0x200, 0x16);
		bus.u8(0x2022bc4 + 2 * 0x200 + 1, 0x01);
		bus.u32(0x2023bc8, 0x4);
		bus.u8(0x2023e8a, 2);
		bus.u16(0x2023bce + 4, 3);
		bus.u16(0x2023be4 + 2 * 0x58, 346);
		bus.u32(0x3004fe0 + 8, 0x0802e311);
		bus.u32(0x2023fe8, 0x2030000);
		const f = readBattleFrame(bus.read);
		expect(Array.from(f.bufferA(2).subarray(0, 2))).toEqual([0x16, 0x01]);
		expect(f.bufferA(2)).toHaveLength(0x200);
		expect(f.execBuffer).toBe(0x4);
		expect(f.outcome).toBe(2);
		expect(f.partyIndex(2)).toBe(3);
		expect(f.battleMon(2)[0] | (f.battleMon(2)[1] << 8)).toBe(346);
		expect(f.controller(2)).toBe(0x0802e311);
		expect(f.battleStructPtr).toBe(0x2030000);
	});
});
