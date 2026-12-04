import { describe, expect, it } from 'vitest';
import {
	checkFlagLayout,
	checkBattleFlags,
	checkEnemyLead,
	checkBattleMons,
	checkHeldKeys,
	checkInBattleLoop,
	checkMainCounter,
	checkParty,
	checkPlayerStep,
	checkSaveBlockPointers,
	type Read
} from './checks';
import type { MainState } from './main-struct';

/** Sparse fake bus: unwritten bytes read as 0. */
function fakeBus(writes: Record<number, Uint8Array>): Read {
	return (address, length) => {
		const out = new Uint8Array(length);
		for (const [start, bytes] of Object.entries(writes)) {
			const s = Number(start);
			for (let i = 0; i < bytes.length; i++) {
				const at = s + i - address;
				if (at >= 0 && at < length) out[at] = bytes[i];
			}
		}
		return out;
	};
}

function plainMon(species: number, level: number): Uint8Array {
	const b = new Uint8Array(100);
	const v = new DataView(b.buffer);
	v.setUint32(0, 0x11111111, true);
	v.setUint16(0x20, species, true);
	v.setUint8(0x54, level);
	v.setUint16(0x56, 20, true);
	v.setUint16(0x58, 20, true);
	return b;
}

const u32 = (n: number) => new Uint8Array(new Uint32Array([n]).buffer);
const PARTY = 0x2024284;
const COUNT = 0x2024029;

describe('checkParty', () => {
	it('passes when the count matches the decodable slots', () => {
		const read = fakeBus({
			[COUNT]: new Uint8Array([2]),
			[PARTY]: plainMon(25, 12),
			[PARTY + 100]: plainMon(4, 8)
		});
		const results = checkParty(read, 'overworld');
		expect(results.every((r) => r.pass)).toBe(true);
		expect(results.map((r) => r.observed).join(' ')).toContain('species 25');
	});

	it('fails an impossible count', () => {
		const read = fakeBus({ [COUNT]: new Uint8Array([7]) });
		expect(checkParty(read, 'overworld').some((r) => !r.pass)).toBe(true);
	});

	it('fails when a slot past the count still holds a Pokémon', () => {
		const read = fakeBus({
			[COUNT]: new Uint8Array([1]),
			[PARTY]: plainMon(25, 12),
			[PARTY + 100]: plainMon(4, 8)
		});
		expect(checkParty(read, 'overworld').some((r) => !r.pass)).toBe(true);
	});
});

describe('checkSaveBlockPointers', () => {
	it('requires both pointers to land in EWRAM', () => {
		const ok = fakeBus({ 0x3005008: u32(0x0202552c), 0x300500c: u32(0x02024588) });
		const bad = fakeBus({ 0x3005008: u32(0x08000000), 0x300500c: u32(0x02024588) });
		expect(checkSaveBlockPointers(ok, 'overworld').every((r) => r.pass)).toBe(true);
		expect(checkSaveBlockPointers(bad, 'overworld').some((r) => !r.pass)).toBe(true);
	});
});

describe('checkBattleFlags', () => {
	it('outside battle accepts leftover flags from the last battle but never the link bit', () => {
		expect(checkBattleFlags(fakeBus({}), 'overworld', false).pass).toBe(true);
		expect(checkBattleFlags(fakeBus({ 0x2022b4c: u32(0x4) }), 'overworld', false).pass).toBe(true);
		expect(checkBattleFlags(fakeBus({ 0x2022b4c: u32(0x2) }), 'overworld', false).pass).toBe(false);
	});

	it('in a local trainer battle requires trainer and is-master bits and no link bit', () => {
		expect(checkBattleFlags(fakeBus({ 0x2022b4c: u32(0xc) }), 'battle', true).pass).toBe(true);
		expect(checkBattleFlags(fakeBus({ 0x2022b4c: u32(0x8) }), 'battle', true).pass).toBe(false);
		expect(checkBattleFlags(fakeBus({ 0x2022b4c: u32(0xe) }), 'battle', true).pass).toBe(false);
		expect(checkBattleFlags(fakeBus({}), 'battle', true).pass).toBe(false);
	});
});

describe('checkEnemyLead', () => {
	it('needs a decodable Pokémon in enemy slot 0', () => {
		expect(checkEnemyLead(fakeBus({ 0x202402c: plainMon(16, 5) }), 'battle').pass).toBe(true);
		expect(checkEnemyLead(fakeBus({}), 'battle').pass).toBe(false);
	});
});

describe('frame-driven gMain checks', () => {
	const main = (vblankCounter2: number, heldKeysRaw = 0): MainState => ({
		callback1: 0x08000001,
		callback2: 0x08000002,
		vblankCounter2,
		heldKeysRaw
	});

	it('requires the vblank counter to advance exactly once per stepped frame', () => {
		expect(checkMainCounter(main(100), main(160), 60, 'overworld').pass).toBe(true);
		expect(checkMainCounter(main(100), main(159), 60, 'overworld').pass).toBe(false);
	});

	it('requires the game to see exactly the keys we set', () => {
		expect(checkHeldKeys(main(0, 0x1), 0x1, 'overworld').pass).toBe(true);
		expect(checkHeldKeys(main(0, 0x0), 0x1, 'overworld').pass).toBe(false);
	});
});

describe('battle checks', () => {
	const u16 = (n: number) => new Uint8Array(new Uint16Array([n]).buffer);
	const main = (callback2: number): MainState => ({
		callback1: 0,
		callback2,
		vblankCounter2: 0,
		heldKeysRaw: 0
	});

	it('recognizes the battle main loop by gMain.callback2 === BattleMainCB2', () => {
		expect(checkInBattleLoop(main(0x08011101), 'battle').pass).toBe(true);
		expect(checkInBattleLoop(main(0x08000001), 'battle').pass).toBe(false);
	});

	it('matches each battler to the party Pokémon it was loaded from', () => {
		const base = {
			[PARTY]: plainMon(496, 12),
			0x2023bcc: new Uint8Array([2]),
			0x2023bce: new Uint8Array([0, 0, 0, 0])
		};
		const ok = fakeBus({ ...base, 0x2023be4: u16(496) });
		const bad = fakeBus({ ...base, 0x2023be4: u16(25) });
		expect(checkBattleMons(ok, 'battle')[0].pass).toBe(true);
		expect(checkBattleMons(bad, 'battle')[0].pass).toBe(false);
	});
});

describe('checkPlayerStep', () => {
	const before = { mapGroup: 3, mapNum: 1, x: 12, y: 9, facing: 1, movement: 1 };
	it('passes when holding Right moved the player east on the same map and turned it east', () => {
		expect(checkPlayerStep(before, { ...before, x: 13, facing: 4 }, 'overworld').pass).toBe(true);
	});
	it('fails when the player did not move, moved off-axis, changed map or faces elsewhere', () => {
		expect(checkPlayerStep(before, { ...before, facing: 4 }, 'overworld').pass).toBe(false);
		expect(checkPlayerStep(before, { ...before, x: 13, y: 10, facing: 4 }, 'overworld').pass).toBe(
			false
		);
		expect(
			checkPlayerStep(before, { ...before, x: 13, mapNum: 2, facing: 4 }, 'overworld').pass
		).toBe(false);
		expect(checkPlayerStep(before, { ...before, x: 13, facing: 3 }, 'overworld').pass).toBe(false);
		expect(checkPlayerStep(before, null, 'overworld').pass).toBe(false);
	});
});

describe('checkFlagLayout', () => {
	const SB1 = 0x202552c;
	const flags = (bytes: Record<number, number>) =>
		fakeBus({
			[0x3005008]: u32(SB1),
			...Object.fromEntries(
				Object.entries(bytes).map(([o, b]) => [SB1 + 0xee0 + Number(o), new Uint8Array([b])])
			)
		});

	it('passes when the Pokémon flag is set and the badge flags match the badge count', () => {
		const results = checkFlagLayout(flags({ 0x104: 0b0000_0110, 0x105: 0b1 }), 'overworld', 2);
		expect(results.map((r) => r.pass)).toEqual([true, true]);
		expect(results[1].observed).toBe('badges 2, 3 set (2)');
	});

	it('fails when the badge count differs or the Pokémon flag is clear', () => {
		const results = checkFlagLayout(flags({ 0x104: 0b1 }), 'overworld', 3);
		expect(results.map((r) => r.pass)).toEqual([false, false]);
	});
});
