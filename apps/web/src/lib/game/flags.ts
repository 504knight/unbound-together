/**
 * Story flags and variables in the save (SaveBlock1). Layout from CFRU include/global.h
 * (struct SaveBlock1: flags[288] at 0xEE0, vars[256] at 0x1000) and include/constants/flags.h.
 * Writes are refused unless docs/research/address-verification.md records runtime evidence
 * for that part of the layout. Flags: verified (badge flags 0x820 and 0x827 light badges 1
 * and 8 on the trainer card). Vars: candidate (no runtime check yet).
 */
import type { Read, Write } from './checks';
import { candidate } from './symbols';

export const FLAGS_OFFSET = 0x0ee0;
export const FLAGS_BYTES = 288;
export const VARS_OFFSET = 0x1000;
export const VARS_START = 0x4000;
export const VARS_COUNT = 256;

export type LayoutStatus = 'candidate' | 'verified';
export const FLAGS_STATUS: LayoutStatus = 'verified';
export const VARS_STATUS: LayoutStatus = 'candidate';

/** FLAG_BADGE01_GET … FLAG_BADGE08_GET = SYS_FLAGS (0x800) + 0x20 … (CFRU); verified for Unbound. */
export const FLAG_BADGE = (n: number): number => 0x81f + n;
export const FLAG_SYS_POKEMON_GET = 0x828;

export interface WriteOptions {
	/** DEV-only override for testing candidate layouts and recipes. */
	allowCandidate?: boolean;
}

const EWRAM_START = 0x02000000;
const EWRAM_END = 0x02040000;

function saveBlock1(read: Read): number {
	const ptr = new DataView(read(candidate('gSaveBlock1').address, 4).buffer).getUint32(0, true);
	if (ptr < EWRAM_START || ptr >= EWRAM_END)
		throw new Error(`gSaveBlock1 points outside EWRAM: 0x${ptr.toString(16)}`);
	return ptr;
}

function flagByte(read: Read, flag: number): { address: number; bit: number } {
	if (!Number.isInteger(flag) || flag < 0 || flag >= FLAGS_BYTES * 8)
		throw new RangeError(`flag 0x${flag.toString(16)} out of range`);
	return { address: saveBlock1(read) + FLAGS_OFFSET + (flag >> 3), bit: 1 << (flag & 7) };
}

function varAddress(read: Read, id: number): number {
	if (!Number.isInteger(id) || id < VARS_START || id >= VARS_START + VARS_COUNT)
		throw new RangeError(`var 0x${id.toString(16)} out of range`);
	return saveBlock1(read) + VARS_OFFSET + (id - VARS_START) * 2;
}

function assertWritable(what: string, status: LayoutStatus, opts?: WriteOptions): void {
	if (status !== 'verified' && !opts?.allowCandidate) {
		throw new Error(
			`The ${what} layout is not verified for this game; refusing to write the save.`
		);
	}
}

export function readFlag(read: Read, flag: number): boolean {
	const { address, bit } = flagByte(read, flag);
	return (read(address, 1)[0] & bit) !== 0;
}

export function writeFlag(read: Read, write: Write, flag: number, opts?: WriteOptions): void {
	const { address, bit } = flagByte(read, flag);
	assertWritable('flag', FLAGS_STATUS, opts);
	write(address, Uint8Array.of(read(address, 1)[0] | bit));
}

export function readVar(read: Read, id: number): number {
	const b = read(varAddress(read, id), 2);
	return b[0] | (b[1] << 8);
}

export function writeVar(
	read: Read,
	write: Write,
	id: number,
	value: number,
	opts?: WriteOptions
): void {
	const address = varAddress(read, id);
	if (!Number.isInteger(value) || value < 0 || value > 0xffff)
		throw new RangeError(`var value ${value} out of range`);
	assertWritable('var', VARS_STATUS, opts);
	write(address, Uint8Array.of(value & 0xff, value >> 8));
}
