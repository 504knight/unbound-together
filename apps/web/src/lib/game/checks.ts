/**
 * Runtime checks for address candidates. Each takes memory via `read`, so the same
 * code runs against the live emulator and against fake buses in tests.
 */
import type { MainState } from './main-struct';
import { decodePartyMon, PARTY_MON_SIZE } from './pokemon';
import { candidate } from './symbols';

export type Read = (address: number, length: number) => Uint8Array;

export interface CheckResult {
	symbol: string;
	check: string;
	fixture: string;
	observed: string;
	pass: boolean;
}

// CFRU include/constants/battle.h. IS_MASTER is "always set" in non-link battles, and the
// game never clears the flags after a battle, so outside battle they hold the last battle's.
const BATTLE_TYPE_LINK = 0x2;
const BATTLE_TYPE_IS_MASTER = 0x4;
const BATTLE_TYPE_TRAINER = 0x8;
const EWRAM_START = 0x02000000;
const EWRAM_END = 0x0203ffff;

const hex = (n: number) => `0x${n.toString(16)}`;
const u32 = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);

export function checkParty(read: Read, fixture: string): CheckResult[] {
	const count = read(candidate('gPlayerPartyCount').address, 1)[0];
	const results: CheckResult[] = [
		{ symbol: 'gPlayerPartyCount', check: 'count is 1..6', fixture, observed: String(count), pass: count >= 1 && count <= 6 }
	];
	const base = candidate('gPlayerParty').address;
	for (let slot = 0; slot < 6; slot++) {
		const mon = decodePartyMon(read(base + slot * PARTY_MON_SIZE, PARTY_MON_SIZE));
		const expectMon = slot < count;
		results.push({
			symbol: 'gPlayerParty',
			check: `slot ${slot} ${expectMon ? 'decodes' : 'is empty'}`,
			fixture,
			observed: mon ? `species ${mon.species} lv ${mon.level} hp ${mon.hp}/${mon.maxHp} (${mon.layout})` : 'empty',
			pass: expectMon === (mon !== null)
		});
	}
	return results;
}

export function checkSaveBlockPointers(read: Read, fixture: string): CheckResult[] {
	return (['gSaveBlock1', 'gSaveBlock2'] as const).map((name) => {
		const ptr = u32(read(candidate(name).address, 4));
		return {
			symbol: name,
			check: 'pointer lands in EWRAM',
			fixture,
			observed: hex(ptr),
			pass: ptr >= EWRAM_START && ptr <= EWRAM_END
		};
	});
}

export function checkBattleFlags(read: Read, fixture: string, inTrainerBattle: boolean): CheckResult {
	const flags = u32(read(candidate('gBattleTypeFlags').address, 4));
	return {
		symbol: 'gBattleTypeFlags',
		check: inTrainerBattle ? 'trainer (0x8) + is-master (0x4) set, link (0x2) clear' : 'link bit (0x2) clear',
		fixture,
		observed: hex(flags),
		pass:
			(flags & BATTLE_TYPE_LINK) === 0 &&
			(!inTrainerBattle || ((flags & BATTLE_TYPE_TRAINER) !== 0 && (flags & BATTLE_TYPE_IS_MASTER) !== 0))
	};
}

export function checkEnemyLead(read: Read, fixture: string): CheckResult {
	const mon = decodePartyMon(read(candidate('gEnemyParty').address, PARTY_MON_SIZE));
	return {
		symbol: 'gEnemyParty',
		check: 'slot 0 decodes in a trainer battle',
		fixture,
		observed: mon ? `species ${mon.species} lv ${mon.level} (${mon.layout})` : 'empty',
		pass: mon !== null
	};
}

export function checkMainCounter(before: MainState, after: MainState, frames: number, fixture: string): CheckResult {
	const delta = (after.vblankCounter2 - before.vblankCounter2) >>> 0;
	return {
		symbol: 'gMain',
		check: `vblankCounter2 advances ${frames} over ${frames} stepped frames`,
		fixture,
		observed: String(delta),
		pass: delta === frames
	};
}

export function checkHeldKeys(main: MainState, expectedMask: number, fixture: string): CheckResult {
	return {
		symbol: 'gMain',
		check: `heldKeysRaw equals the mask we set (${hex(expectedMask)})`,
		fixture,
		observed: hex(main.heldKeysRaw),
		pass: main.heldKeysRaw === expectedMask
	};
}
