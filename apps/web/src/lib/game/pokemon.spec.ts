import { describe, expect, it } from 'vitest';
import { decodePartyMon } from './pokemon';

interface Fields {
	personality?: number;
	otId?: number;
	species: number;
	level: number;
	hp: number;
	maxHp: number;
}

function stats(mon: DataView, f: Fields) {
	mon.setUint8(0x54, f.level);
	mon.setUint16(0x56, f.hp, true);
	mon.setUint16(0x58, f.maxHp, true);
}

/** CFRU `struct Pokemon` view: unencrypted, Growth first at 0x20 (species is its first u16). */
function makePlainMon(f: Fields): Uint8Array {
	const bytes = new Uint8Array(100);
	const v = new DataView(bytes.buffer);
	v.setUint32(0, f.personality ?? 0x12345678, true);
	v.setUint32(4, f.otId ?? 0x0badf00d, true);
	v.setUint16(0x20, f.species, true);
	stats(v, f);
	return bytes;
}

/**
 * Vanilla Gen 3 box data: four 12-byte substructs at 0x20, encrypted with personality ^ otId,
 * checksum (u16 sum of decrypted words) at 0x1C. `growthSlot` is where Growth sits for this
 * personality, written out by hand so the test does not share the decoder's order table.
 */
function makeEncryptedMon(f: Fields & { growthSlot: number }): Uint8Array {
	const personality = f.personality ?? 0;
	const otId = f.otId ?? 0x0badf00d;
	const plain = new Uint8Array(48);
	const pv = new DataView(plain.buffer);
	pv.setUint16(f.growthSlot * 12, f.species, true);
	pv.setUint16(f.growthSlot * 12 + 2, 0x0d, true); // held item, just non-zero data
	let checksum = 0;
	for (let i = 0; i < 48; i += 2) checksum = (checksum + pv.getUint16(i, true)) & 0xffff;

	const bytes = new Uint8Array(100);
	const v = new DataView(bytes.buffer);
	v.setUint32(0, personality, true);
	v.setUint32(4, otId, true);
	v.setUint16(0x1c, checksum, true);
	const key = (personality ^ otId) >>> 0;
	for (let i = 0; i < 48; i += 4) v.setUint32(0x20 + i, (pv.getUint32(i, true) ^ key) >>> 0, true);
	stats(v, f);
	return bytes;
}

const pikachu = { species: 25, level: 12, hp: 30, maxHp: 34 };

describe('decodePartyMon', () => {
	it('decodes the plain CFRU layout', () => {
		expect(decodePartyMon(makePlainMon(pikachu))).toMatchObject({
			layout: 'plain-cfru',
			...pikachu
		});
	});

	it('decodes the encrypted vanilla layout for substruct orders GAEM (0) and MEAG (23)', () => {
		const order0 = makeEncryptedMon({ ...pikachu, personality: 0x00000000, growthSlot: 0 });
		const order23 = makeEncryptedMon({ ...pikachu, personality: 0x00000017, growthSlot: 3 });
		expect(decodePartyMon(order0)).toMatchObject({ layout: 'encrypted-vanilla', ...pikachu });
		expect(decodePartyMon(order23)).toMatchObject({ layout: 'encrypted-vanilla', ...pikachu });
	});

	it('rejects an encrypted mon with a corrupted byte instead of reading garbage', () => {
		const mon = makeEncryptedMon({ ...pikachu, personality: 0x00000017, growthSlot: 3 });
		mon[0x21] ^= 0xff;
		const decoded = decodePartyMon(mon);
		expect(decoded?.layout).not.toBe('encrypted-vanilla');
		expect(decoded?.species ?? 0).not.toBe(25);
	});

	it('returns null for an empty slot and for impossible stats', () => {
		expect(decodePartyMon(new Uint8Array(100))).toBeNull();
		expect(decodePartyMon(makePlainMon({ ...pikachu, level: 0 }))).toBeNull();
		expect(decodePartyMon(makePlainMon({ ...pikachu, hp: 40, maxHp: 34 }))).toBeNull();
		expect(decodePartyMon(makePlainMon({ ...pikachu, species: 0x0800 }))).toBeNull();
	});

	it('rejects input that is not a 100-byte party slot', () => {
		expect(() => decodePartyMon(new Uint8Array(80))).toThrow(/100/);
	});
});
