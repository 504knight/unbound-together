import { describe, expect, it } from 'vitest';
import type { Read, Write } from './checks';
import {
	FLAG_SYS_POKEMON_GET,
	FLAGS_OFFSET,
	readFlag,
	readVar,
	VARS_OFFSET,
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

	it('rejects flags outside the 288-byte array', () => {
		const { read, write } = bus();
		expect(() => readFlag(read, 0x900)).toThrow(RangeError);
		expect(() => writeFlag(read, write, -1, candidate)).toThrow(RangeError);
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
