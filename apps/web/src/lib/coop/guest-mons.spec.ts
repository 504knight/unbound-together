import { describe, expect, it } from 'vitest';
import { checkGuestMon, checkGuestRules, MAX_MOVE, MAX_SPECIES, pickable } from './guest-mons';

/** A party struct built from the plain CFRU offsets; never fixture or save bytes. */
function mon(
	o: {
		species?: number;
		level?: number;
		hp?: number;
		maxHp?: number;
		egg?: boolean;
		personality?: number;
		move?: number;
	} = {}
) {
	const b = new Uint8Array(100);
	const v = new DataView(b.buffer);
	v.setUint32(0, o.personality ?? 0x1234abcd, true);
	v.setUint16(0x20, o.species ?? 25, true);
	v.setUint16(0x2c, o.move ?? 33, true);
	if (o.egg) b[0x13] |= 0x04;
	b[0x54] = o.level ?? 10;
	v.setUint16(0x56, o.hp ?? 20, true);
	v.setUint16(0x58, o.maxHp ?? 30, true);
	return b;
}

describe('guest mons', () => {
	it('accepts a real struct', () => {
		expect(checkGuestMon(mon())).toEqual({ ok: true, reason: '' });
		expect(
			checkGuestMon(mon({ species: MAX_SPECIES, move: MAX_MOVE, level: 100, hp: 30 })).ok
		).toBe(true);
	});

	it('refuses wrong length, zero personality, species 0, level 0 or 101, a move past MAX_MOVE, hp above max', () => {
		for (const bad of [
			new Uint8Array(99),
			mon({ personality: 0 }),
			mon({ species: 0 }),
			mon({ species: MAX_SPECIES + 1 }),
			mon({ level: 0 }),
			mon({ level: 101 }),
			mon({ move: MAX_MOVE + 1 }),
			mon({ hp: 31, maxHp: 30 })
		]) {
			const r = checkGuestMon(bad);
			expect(r.ok).toBe(false);
			expect(r.reason).not.toBe('');
		}
	});

	it('rules accept cap 0 or 1-100, refuse 101', () => {
		for (const levelCap of [0, 1, 50, 100])
			expect(checkGuestRules({ levelCap, gameClear: false }).ok).toBe(true);
		expect(checkGuestRules({ levelCap: 101, gameClear: true }).ok).toBe(false);
		expect(checkGuestRules({ levelCap: -1, gameClear: false }).ok).toBe(false);
	});
});

describe('pickable', () => {
	it('3 healthy → maxPick 2; 4 healthy → 3; 1 healthy → none, with the reason; an egg and a fainted mon never count', () => {
		const three = [mon(), mon(), mon(), null, null, null];
		expect(pickable(three)).toEqual({ slots: [0, 1, 2], maxPick: 2, reason: '' });
		expect(pickable([mon(), mon(), mon(), mon(), null, null]).maxPick).toBe(3);
		const one = pickable([mon(), mon({ egg: true }), mon({ hp: 0 }), null, null, null]);
		expect(one).toEqual({
			slots: [],
			maxPick: 0,
			reason: 'You need at least two healthy Pokémon: one stays home.'
		});
		const ivEgg = mon();
		new DataView(ivEgg.buffer).setUint32(0x48, 1 << 30, true);
		expect(pickable([mon(), ivEgg, mon({ hp: 0 }), mon(), null, null])).toEqual({
			slots: [0, 3],
			maxPick: 1,
			reason: ''
		});
	});
});
