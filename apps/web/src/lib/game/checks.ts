/**
 * Runtime checks for address candidates. Each takes memory via `read`, so the same
 * code runs against the live emulator and against fake buses in tests.
 */
import type { MainState } from './main-struct';
import type { PlayerState } from './player-state';
import { FLAG_BADGE, FLAG_SYS_POKEMON_GET, readFlag } from './flags';
import { decodePartyMon, PARTY_MON_SIZE } from './pokemon';
import { BATTLE_MON_SIZE, candidate, codeAnchor } from './symbols';

export type Read = (address: number, length: number) => Uint8Array;
export type Write = (address: number, data: Uint8Array) => void;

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
const u32 = (bytes: Uint8Array) =>
	new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);

export function checkParty(read: Read, fixture: string): CheckResult[] {
	const count = read(candidate('gPlayerPartyCount').address, 1)[0];
	const results: CheckResult[] = [
		{
			symbol: 'gPlayerPartyCount',
			check: 'count is 1..6',
			fixture,
			observed: String(count),
			pass: count >= 1 && count <= 6
		}
	];
	const base = candidate('gPlayerParty').address;
	for (let slot = 0; slot < 6; slot++) {
		const mon = decodePartyMon(read(base + slot * PARTY_MON_SIZE, PARTY_MON_SIZE));
		const expectMon = slot < count;
		results.push({
			symbol: 'gPlayerParty',
			check: `slot ${slot} ${expectMon ? 'decodes' : 'is empty'}`,
			fixture,
			observed: mon
				? `species ${mon.species} lv ${mon.level} hp ${mon.hp}/${mon.maxHp} (${mon.layout})`
				: 'empty',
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

export function checkBattleFlags(
	read: Read,
	fixture: string,
	inTrainerBattle: boolean
): CheckResult {
	const flags = u32(read(candidate('gBattleTypeFlags').address, 4));
	return {
		symbol: 'gBattleTypeFlags',
		check: inTrainerBattle
			? 'trainer (0x8) + is-master (0x4) set, link (0x2) clear'
			: 'link bit (0x2) clear',
		fixture,
		observed: hex(flags),
		pass:
			(flags & BATTLE_TYPE_LINK) === 0 &&
			(!inTrainerBattle ||
				((flags & BATTLE_TYPE_TRAINER) !== 0 && (flags & BATTLE_TYPE_IS_MASTER) !== 0))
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

export function checkMainCounter(
	before: MainState,
	after: MainState,
	frames: number,
	fixture: string
): CheckResult {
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

export function checkInBattleLoop(main: MainState, fixture: string): CheckResult {
	const expected = codeAnchor('BattleMainCB2');
	return {
		symbol: 'BattleMainCB2',
		check: `gMain.callback2 is BattleMainCB2 (${hex(expected)}) in battle`,
		fixture,
		observed: hex(main.callback2),
		pass: main.callback2 === expected
	};
}

/** Each active battler's species must equal the party Pokémon it was loaded from (even banks: player, odd: enemy). */
export function checkBattleMons(read: Read, fixture: string): CheckResult[] {
	const count = read(candidate('gBattlersCount').address, 1)[0];
	const indexes = new DataView(read(candidate('gBattlerPartyIndexes').address, 8).buffer);
	const results: CheckResult[] = [];
	for (let bank = 0; bank < Math.min(count, 4); bank++) {
		const slot = indexes.getUint16(bank * 2, true);
		const party = candidate(bank % 2 === 0 ? 'gPlayerParty' : 'gEnemyParty').address;
		const mon =
			slot < 6 ? decodePartyMon(read(party + slot * PARTY_MON_SIZE, PARTY_MON_SIZE)) : null;
		const bytes = read(candidate('gBattleMons').address + bank * BATTLE_MON_SIZE, 2);
		const species = bytes[0] | (bytes[1] << 8);
		results.push({
			symbol: 'gBattleMons',
			check: `bank ${bank} species matches its party slot ${slot}`,
			fixture,
			observed: `battler ${species}, party ${mon?.species ?? 'empty'}`,
			pass: mon !== null && species === mon.species
		});
	}
	return results;
}

/** FireRed DIR_EAST (CFRU include/global.fieldmap.h enum: SOUTH 1, NORTH 2, WEST 3, EAST 4). */
export const DIR_EAST = 4;

/** Holding Right on open ground moves the player east on the same map and turns it east. */
export function checkPlayerStep(
	before: PlayerState | null,
	after: PlayerState | null,
	fixture: string
): CheckResult {
	const pass =
		before !== null &&
		after !== null &&
		after.x >= before.x + 1 &&
		after.y === before.y &&
		after.mapGroup === before.mapGroup &&
		after.mapNum === before.mapNum &&
		after.facing === DIR_EAST;
	const show = (p: PlayerState | null) =>
		p ? `map ${p.mapGroup}.${p.mapNum} (${p.x}, ${p.y}) facing ${p.facing}` : 'null';
	return {
		symbol: 'gEventObjects',
		check: 'holding Right moves the player ≥1 tile east and faces it east',
		fixture,
		observed: `${show(before)} → ${show(after)}`,
		pass
	};
}

/**
 * SaveBlock1 flag layout: a save with a party has FLAG_SYS_POKEMON_GET set, and the set
 * badge flags match the badges the trainer card shows (expectedBadges, from the owner).
 */
export function checkFlagLayout(
	read: Read,
	fixture: string,
	expectedBadges: number
): CheckResult[] {
	const set = [1, 2, 3, 4, 5, 6, 7, 8].filter((n) => readFlag(read, FLAG_BADGE(n)));
	return [
		{
			symbol: 'SaveBlock1.flags',
			check: 'FLAG_SYS_POKEMON_GET (0x828) is set in a save with a party',
			fixture,
			observed: String(readFlag(read, FLAG_SYS_POKEMON_GET)),
			pass: readFlag(read, FLAG_SYS_POKEMON_GET)
		},
		{
			symbol: 'SaveBlock1.flags',
			check: `badge flags 0x820–0x827 match the trainer card (${expectedBadges})`,
			fixture,
			observed: `badges ${set.join(', ') || 'none'} set (${set.length})`,
			pass: set.length === expectedBadges
		}
	];
}
