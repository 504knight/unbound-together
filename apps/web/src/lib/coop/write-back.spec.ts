import { describe, expect, it } from 'vitest';
import { writeBack } from './write-back';

/** A 100-byte party struct with personality at +0, OT ID at +4 and a marker byte at +0x56 (HP). */
function mon(personality: number, otId: number, hp: number): Uint8Array {
	const b = new Uint8Array(100);
	const v = new DataView(b.buffer);
	v.setUint32(0, personality, true);
	v.setUint32(4, otId, true);
	b[0x56] = hp;
	return b;
}

describe('writeBack', () => {
	const party = [mon(1, 9, 30), mon(2, 9, 40), mon(3, 9, 50)];

	it('replaces the slot whose personality and OT ID match and leaves the rest untouched', () => {
		const out = writeBack(party, [mon(2, 9, 7)]);
		expect(out[1][0x56]).toBe(7);
		expect(out[0]).toEqual(party[0]);
		expect(out[2]).toEqual(party[2]);
		expect(party[1][0x56]).toBe(40);
	});

	it('refuses a struct that matches no slot', () => {
		expect(() => writeBack(party, [mon(2, 8, 7)])).toThrow(/no matching/);
		expect(() => writeBack(party, [mon(4, 9, 7)])).toThrow(/no matching/);
	});

	it('refuses an ambiguous party', () => {
		expect(() => writeBack([mon(1, 9, 1), mon(1, 9, 2)], [mon(1, 9, 3)])).toThrow(/ambiguous/);
	});

	it('ignores duplicate slots that no returning Pokémon matches', () => {
		const junk = mon(0, 0, 5);
		const out = writeBack([mon(2, 9, 40), junk, junk.slice()], [mon(2, 9, 7)]);
		expect(out[0][0x56]).toBe(7);
		expect(out[1]).toEqual(junk);
	});
});
