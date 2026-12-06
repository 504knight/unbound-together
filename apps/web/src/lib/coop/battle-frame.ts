/**
 * The battle state the in-battle writes need, read in one block per frame (ADR 0005: deciding
 * reads use readBytes, which pauses the core; one read instead of four keeps that pause short).
 * The EWRAM window runs from gBattleBufferA to the end of the gBattleStruct pointer; the
 * controller table is in IWRAM, so it is a second read.
 */
import type { Read } from '../game/checks';
import { BATTLE_MON_SIZE, candidate } from '../game/symbols';

const WINDOW = 0x2022bc4; // gBattleBufferA
const WINDOW_END = 0x2023fec; // gBattleStruct pointer + 4
const BUFFER_SIZE = 0x200; // per bank
const EXEC_BUFFER = 0x2023bc8;
const PARTY_INDEXES = 0x2023bce;

export interface BattleFrame {
	/** gBattleBufferA[bank], 0x200 bytes. */
	bufferA(bank: number): Uint8Array;
	execBuffer: number;
	outcome: number;
	/** gBattlerPartyIndexes[bank]. */
	partyIndex(bank: number): number;
	battleMon(bank: number): Uint8Array;
	controller(bank: number): number;
	battleStructPtr: number;
}

export function readBattleFrame(read: Read): BattleFrame {
	const w = read(WINDOW, WINDOW_END - WINDOW);
	const funcs = read(candidate('gBattlerControllerFuncs').address, 16);
	const view = new DataView(w.buffer, w.byteOffset, w.byteLength);
	const fv = new DataView(funcs.buffer, funcs.byteOffset, funcs.byteLength);
	const at = (addr: number) => addr - WINDOW;
	const mons = candidate('gBattleMons').address;
	return {
		bufferA: (bank) => w.subarray(bank * BUFFER_SIZE, (bank + 1) * BUFFER_SIZE),
		execBuffer: view.getUint32(at(EXEC_BUFFER), true),
		outcome: w[at(candidate('gBattleOutcome').address)],
		partyIndex: (bank) => view.getUint16(at(PARTY_INDEXES) + bank * 2, true),
		battleMon: (bank) =>
			w.subarray(at(mons) + bank * BATTLE_MON_SIZE, at(mons) + (bank + 1) * BATTLE_MON_SIZE),
		controller: (bank) => fv.getUint32(bank * 4, true),
		battleStructPtr: view.getUint32(at(candidate('gBattleStruct').address), true)
	};
}
