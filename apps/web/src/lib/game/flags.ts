/**
 * Story flags and variables in the save, in two regions each:
 * - **SaveBlock1** (CFRU include/global.h: flags[288] at 0xEE0, vars[256] at 0x1000): flags
 *   below 0x900 and vars 0x4000–0x40FF. Flags verified (badge flags 0x820 and 0x827 light
 *   badges 1 and 8 on the trainer card); vars candidate (no runtime check yet).
 * - **CFRU's expanded storage** (SAVE_BLOCK_EXPANSION, src/save.c): flags 0x900–0x18FF at
 *   0x0203B174 and vars 0x5000–0x51FF at 0x0203B374, fixed addresses. Both verified: the
 *   ROM's own lookup code and a save round trip, address-verification.md "Expanded flags
 *   and vars".
 * Writes are refused unless that region's layout is verified (or the DEV override is on).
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

export const EXPANDED_FLAGS = 0x0203b174;
const EXPANDED_FLAGS_START = FLAGS_BYTES * 8; // 0x900: right after the vanilla array
export const EXPANDED_FLAGS_END = 0x1900;
export const EXPANDED_VARS = 0x0203b374;
export const EXPANDED_VARS_START = 0x5000;
export const EXPANDED_VARS_END = 0x5200;
const EXPANDED_STATUS: LayoutStatus = 'verified';

const isInt = (n: number) => Number.isInteger(n);
const inVanillaFlags = (f: number) => isInt(f) && f >= 0 && f < EXPANDED_FLAGS_START;
const inExpandedFlags = (f: number) =>
	isInt(f) && f >= EXPANDED_FLAGS_START && f < EXPANDED_FLAGS_END;
const inVanillaVars = (v: number) => isInt(v) && v >= VARS_START && v < VARS_START + VARS_COUNT;
const inExpandedVars = (v: number) => isInt(v) && v >= EXPANDED_VARS_START && v < EXPANDED_VARS_END;

/** Whether writes to this flag's region are allowed without the DEV override. */
export function flagStatus(flag: number): LayoutStatus {
	if (inVanillaFlags(flag)) return FLAGS_STATUS;
	if (inExpandedFlags(flag)) return EXPANDED_STATUS;
	throw new RangeError(`flag 0x${flag.toString(16)} out of range`);
}

/** Whether writes to this var's region are allowed without the DEV override. */
export function varStatus(id: number): LayoutStatus {
	if (inVanillaVars(id)) return VARS_STATUS;
	if (inExpandedVars(id)) return EXPANDED_STATUS;
	throw new RangeError(`var 0x${id.toString(16)} out of range`);
}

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
	const bit = 1 << (flag & 7);
	if (inExpandedFlags(flag))
		return { address: EXPANDED_FLAGS + ((flag - EXPANDED_FLAGS_START) >> 3), bit };
	flagStatus(flag); // throws out of range
	return { address: saveBlock1(read) + FLAGS_OFFSET + (flag >> 3), bit };
}

function varAddress(read: Read, id: number): number {
	if (inExpandedVars(id)) return EXPANDED_VARS + (id - EXPANDED_VARS_START) * 2;
	varStatus(id); // throws out of range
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
	assertWritable('flag', flagStatus(flag), opts);
	write(address, Uint8Array.of(read(address, 1)[0] | bit));
}

export function clearFlag(read: Read, write: Write, flag: number, opts?: WriteOptions): void {
	const { address, bit } = flagByte(read, flag);
	assertWritable('flag', flagStatus(flag), opts);
	write(address, Uint8Array.of(read(address, 1)[0] & ~bit));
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
	assertWritable('var', varStatus(id), opts);
	write(address, Uint8Array.of(value & 0xff, value >> 8));
}
