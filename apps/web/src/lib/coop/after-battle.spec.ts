import { describe, expect, it } from 'vitest';
import {
	afterBattleAction,
	clearGuestLevelUps,
	EVOLUTION_TABLE,
	evolutionsToRun,
	triggerEvolution
} from './after-battle';
import { fakeBus } from './fake-bus.test-util';
import { NUM_TASKS, TASK_SIZE } from './task-list';

const LEVELED_UP = 0x3004fd4;

function mon(species: number, level: number) {
	const b = new Uint8Array(100);
	const v = new DataView(b.buffer);
	v.setUint32(0, 0xabc, true);
	v.setUint16(0x20, species, true);
	b[0x54] = level;
	v.setUint16(0x56, 10, true);
	v.setUint16(0x58, 10, true);
	return b;
}

describe('after battle', () => {
	it('the decision table', () => {
		expect(afterBattleAction('host', true, 'completed')).toEqual({ kind: 'host-continue' });
		expect(afterBattleAction('host', true, 'not-completed')).toEqual({ kind: 'host-continue' });
		expect(afterBattleAction('host', false, 'completed')).toEqual({ kind: 'host-rollback' });
		expect(afterBattleAction('host', false, 'not-completed')).toEqual({ kind: 'host-rollback' });
		expect(afterBattleAction('guest', true, 'completed')).toEqual({
			kind: 'guest-restore-and-write-back'
		});
		expect(afterBattleAction('guest', false, 'not-completed')).toEqual({
			kind: 'guest-restore-only'
		});
	});

	it('clears bits 3-5 of gLeveledUpInBattle and keeps 0-2', () => {
		const bus = fakeBus();
		bus.u8(LEVELED_UP, 0b111111);
		expect(clearGuestLevelUps(bus.read, bus.write)).toBe(0b111111);
		expect(bus.read(LEVELED_UP, 1)[0]).toBe(0b000111);
	});

	it("evolutionsToRun lists a slot whose level crossed its level-evolution and skips one that didn't", () => {
		const bus = fakeBus();
		const entry = (species: number, level: number, target: number) => {
			const at = EVOLUTION_TABLE + species * 16 * 8;
			bus.u16(at, 4); // method: level
			bus.u16(at + 2, level);
			bus.u16(at + 4, target);
		};
		entry(4, 16, 5); // Charmander-like: evolves at 16
		entry(7, 16, 8);
		const before = [mon(4, 15), mon(7, 13), mon(25, 20)];
		const after = [mon(4, 16), mon(7, 15), mon(25, 21)];
		expect(evolutionsToRun(before, after, bus.read)).toEqual([{ slot: 0, target: 5 }]);
		// no level gained: no evolution even past the level
		expect(evolutionsToRun([mon(4, 20)], [mon(4, 20)], bus.read)).toEqual([]);
	});

	it('triggerEvolution writes the task, the after-callback and callback2 as E8 did', () => {
		const bus = fakeBus();
		for (let i = 0; i < NUM_TASKS; i++) {
			bus.u8(0x3005090 + i * TASK_SIZE + 5, 0xfe);
			bus.u8(0x3005090 + i * TASK_SIZE + 6, 0xff);
		}
		triggerEvolution(bus.read, bus.write, 4, 5);
		expect(bus.get32(0x3005090)).toBe(0x080cdd29); // Task_BeginEvolutionScene
		expect(bus.read(0x3005090 + 4, 1)[0]).toBe(1); // active
		const data = (i: number) =>
			new DataView(bus.read(0x3005090 + 8 + i * 2, 2).buffer).getInt16(0, true);
		expect([data(2), data(3), data(10)]).toEqual([5, 1, 4]);
		expect(bus.get32(0x300537c)).toBe(0x080567dd); // CB2_ReturnToField
		expect(bus.get32(0x30030f0 + 4)).toBe(0x080cdd19); // CB2_BeginEvolutionScene
	});
});
