import { describe, expect, it } from 'vitest';
import type { Read, Write } from './checks';
import {
	clearFlag,
	FLAG_SYS_POKEMON_GET,
	flagStatus,
	FLAGS_OFFSET,
	readFlag,
	readVar,
	VARS_OFFSET,
	varStatus,
	writeFlag,
	writeVar
} from './flags';

const SAVE_BLOCK_1 = 0x202552c;

/** Fake bus with a writable memory and gSaveBlock1 → SAVE_BLOCK_1. */
function bus() {
	const mem = new Map<number, number>();
	const write: Write = (a, data) => data.forEach((b, i) => mem.set(a + i, b));
	const read: Read = (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	write(0x3005008, Uint8Array.of(0x2c, 0x55, 0x02, 0x02));
	return { mem, read, write };
}

const candidate = { allowCandidate: true };

describe('flags', () => {
	it('finds flag 0x828 at byte 0x105, bit 0 of SaveBlock1.flags', () => {
		const { read, write } = bus();
		write(SAVE_BLOCK_1 + FLAGS_OFFSET + 0x105, Uint8Array.of(0b1));
		expect(readFlag(read, FLAG_SYS_POKEMON_GET)).toBe(true);
		expect(readFlag(read, FLAG_SYS_POKEMON_GET + 1)).toBe(false);
	});

	it('sets one bit and leaves its neighbours alone', () => {
		const { read, write, mem } = bus();
		const byte = SAVE_BLOCK_1 + FLAGS_OFFSET + 0x104;
		write(byte, Uint8Array.of(0b1000_0001));
		writeFlag(read, write, 0x822, candidate);
		expect(mem.get(byte)).toBe(0b1000_0101);
		expect(readFlag(read, 0x822)).toBe(true);
	});

	it('follows gSaveBlock1 on every call (the game moves it)', () => {
		const { read, write } = bus();
		write(0x3005008, Uint8Array.of(0x00, 0x60, 0x02, 0x02));
		writeFlag(read, write, 0x828, candidate);
		expect(read(0x2026000 + FLAGS_OFFSET + 0x105, 1)[0]).toBe(1);
	});

	it('writes flags without an override: their layout is verified', () => {
		const { read, write } = bus();
		writeFlag(read, write, 0x820);
		expect(readFlag(read, 0x820)).toBe(true);
	});

	it('refuses to write vars until their layout is verified', () => {
		const { read, write } = bus();
		expect(() => writeVar(read, write, 0x4001, 1)).toThrow(/not verified/);
	});
});

describe('vars', () => {
	it('reads var 0x4001 little-endian at SaveBlock1.vars + 2', () => {
		const { read, write } = bus();
		write(SAVE_BLOCK_1 + VARS_OFFSET + 2, Uint8Array.of(0x34, 0x12));
		expect(readVar(read, 0x4001)).toBe(0x1234);
	});

	it('writes a u16 and rejects ids and values out of range', () => {
		const { read, write } = bus();
		writeVar(read, write, 0x40ff, 0xbeef, candidate);
		expect(readVar(read, 0x40ff)).toBe(0xbeef);
		expect(() => readVar(read, 0x3fff)).toThrow(RangeError);
		expect(() => readVar(read, 0x4100)).toThrow(RangeError);
		expect(() => writeVar(read, write, 0x4000, 0x10000, candidate)).toThrow(RangeError);
	});
});

describe('expanded flags and vars (CFRU SAVE_BLOCK_EXPANSION)', () => {
	it('finds flag 0x16CD at 0x0203B174 + 0x1B9, bit 5, without gSaveBlock1', () => {
		const { read, write } = bus();
		writeFlag(read, write, 0x16cd); // verified: no override
		expect(read(0x0203b174 + 0x1b9, 1)[0]).toBe(1 << 5);
		expect(readFlag(read, 0x16cd)).toBe(true);
	});

	it('clears one bit and leaves its neighbours alone', () => {
		const { read, write, mem } = bus();
		write(0x0203b174 + 0x14, Uint8Array.of(0xff)); // flags 0x9A0–0x9A7
		clearFlag(read, write, 0x9a6);
		expect(mem.get(0x0203b174 + 0x14)).toBe(0b1011_1111);
	});

	it('reads and writes var 0x5011 at 0x0203B374 + 0x22 without an override', () => {
		const { read, write } = bus();
		writeVar(read, write, 0x5011, 21);
		expect([...read(0x0203b374 + 0x22, 2)]).toEqual([21, 0]);
		expect(readVar(read, 0x5011)).toBe(21);
	});

	it('picks the region from the id, and rejects the gaps and ends', () => {
		expect(flagStatus(0x8ff)).toBe('verified');
		expect(flagStatus(0x900)).toBe('verified');
		expect(flagStatus(0x18ff)).toBe('verified');
		expect(() => flagStatus(0x1900)).toThrow(RangeError);
		expect(() => flagStatus(-1)).toThrow(RangeError);
		expect(varStatus(0x40ff)).toBe('candidate');
		expect(() => varStatus(0x4100)).toThrow(RangeError);
		expect(() => varStatus(0x4fff)).toThrow(RangeError);
		expect(varStatus(0x5000)).toBe('verified');
		expect(varStatus(0x51ff)).toBe('verified');
		expect(() => varStatus(0x5200)).toThrow(RangeError);
	});
});
