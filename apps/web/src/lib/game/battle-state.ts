/** One decoded view of the battle-relevant memory, taken once per stepped frame. */
import type { Read } from './checks';
import { decodeMain } from './main-struct';
import { decodePartyMon, PARTY_MON_SIZE } from './pokemon';
import { BATTLE_MON_SIZE, candidate } from './symbols';

export interface BattleSnapshot {
	frame: number;
	callback2: number;
	battleTypeFlags: number;
	battlersCount: number;
	activeBattler: number;
	execBuffer: number;
	controllers: [number, number, number, number];
	/** gPlayerParty slots 0..5; 0 = empty or undecodable. */
	partySpecies: number[];
	/** gBattleMons[0..3].species */
	battleMonSpecies: number[];
	/** gBattleOutcome (0 while the battle runs). */
	outcome: number;
}

const u32 = (b: Uint8Array, at = 0) =>
	new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);
const u16 = (b: Uint8Array, at = 0) =>
	new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(at, true);
const byte = (read: Read, name: Parameters<typeof candidate>[0]) =>
	read(candidate(name).address, 1)[0];

export function readBattleSnapshot(read: Read, frame: number): BattleSnapshot {
	const ctrl = read(candidate('gBattlerControllerFuncs').address, 16);
	const party = read(candidate('gPlayerParty').address, 6 * PARTY_MON_SIZE);
	const mons = read(candidate('gBattleMons').address, 4 * BATTLE_MON_SIZE);
	return {
		frame,
		callback2: decodeMain(read(candidate('gMain').address, 0x2a)).callback2,
		battleTypeFlags: u32(read(candidate('gBattleTypeFlags').address, 4)),
		battlersCount: byte(read, 'gBattlersCount'),
		activeBattler: byte(read, 'gActiveBattler'),
		execBuffer: u32(read(candidate('gBattleExecBuffer').address, 4)),
		controllers: [u32(ctrl, 0), u32(ctrl, 4), u32(ctrl, 8), u32(ctrl, 12)],
		partySpecies: Array.from(
			{ length: 6 },
			(_, i) =>
				decodePartyMon(party.subarray(i * PARTY_MON_SIZE, (i + 1) * PARTY_MON_SIZE))?.species ?? 0
		),
		battleMonSpecies: Array.from({ length: 4 }, (_, b) => u16(mons, b * BATTLE_MON_SIZE)),
		outcome: byte(read, 'gBattleOutcome')
	};
}

/** Names of the fields that differ, ignoring `frame`. */
export function diffSnapshots(a: BattleSnapshot, b: BattleSnapshot): string[] {
	return (Object.keys(a) as (keyof BattleSnapshot)[]).filter(
		(k) => k !== 'frame' && JSON.stringify(a[k]) !== JSON.stringify(b[k])
	);
}
