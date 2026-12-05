import { describe, expect, it } from 'vitest';
import { readBattleSnapshot, type BattleSnapshot } from '../game/battle-state';
import type { Read } from '../game/checks';
import {
	armTagConversion,
	checkGuestFighting,
	giveBank2ToHuman,
	returnBank2ToPartner,
	injectGuestMons,
	readSlots,
	tryConvertToTag,
	type Write
} from './tag-battle';

/** Fake bus that records writes and serves them back. */
function bus() {
	const mem = new Map<number, number>();
	const writes: { address: number; bytes: number[] }[] = [];
	const read: Read = (address, length) =>
		Uint8Array.from({ length }, (_, i) => mem.get(address + i) ?? 0);
	const write: Write = (address, data) => {
		writes.push({ address, bytes: Array.from(data) });
		data.forEach((b, i) => mem.set(address + i, b));
	};
	return { read, write, writes };
}

const snap = (over: Partial<BattleSnapshot>): BattleSnapshot => ({
	...readBattleSnapshot(bus().read, 0),
	...over
});
const le32 = (n: number) => Array.from(new Uint8Array(new Uint32Array([n]).buffer));
const mon = (fill: number) => new Uint8Array(100).fill(fill);
const BATTLE_LOOP = 0x08011101;
const PARTY = 0x2024284;

describe('armTagConversion', () => {
	it('clears gBattleTypeFlags', () => {
		const b = bus();
		armTagConversion(b.write);
		expect(b.writes).toEqual([{ address: 0x2022b4c, bytes: [0, 0, 0, 0] }]);
	});
});

describe('tryConvertToTag', () => {
	it('adds DOUBLE | INGAME_PARTNER once the game sets up a trainer battle', () => {
		const b = bus();
		expect(tryConvertToTag(snap({ battleTypeFlags: 0x8, callback2: 0x08000001 }), b.write)).toBe(
			true
		);
		expect(b.writes).toEqual([{ address: 0x2022b4c, bytes: le32(0x400009) }]);
	});

	it('does nothing in the battle loop, without the trainer bit, or when already converted', () => {
		const b = bus();
		expect(tryConvertToTag(snap({ battleTypeFlags: 0x8, callback2: BATTLE_LOOP }), b.write)).toBe(
			false
		);
		expect(tryConvertToTag(snap({ battleTypeFlags: 0 }), b.write)).toBe(false);
		expect(tryConvertToTag(snap({ battleTypeFlags: 0x400009 }), b.write)).toBe(false);
		expect(b.writes).toEqual([]);
	});
});

describe('injectGuestMons', () => {
	it('writes guest structs into party slots 3.. and zeroes the rest', () => {
		const b = bus();
		injectGuestMons(b.write, [mon(1), mon(2)]);
		const slots = readSlots(b.read, 3, 3);
		expect(slots.map((s) => s[0])).toEqual([1, 2, 0]);
		expect(slots[2].every((x) => x === 0)).toBe(true);
		expect(b.writes[0].address).toBe(PARTY + 300);
	});

	it('rejects 0 or 4 structs and structs that are not 100 bytes', () => {
		const b = bus();
		expect(() => injectGuestMons(b.write, [])).toThrow(/1 to 3/);
		expect(() => injectGuestMons(b.write, [mon(1), mon(1), mon(1), mon(1)])).toThrow(/1 to 3/);
		expect(() => injectGuestMons(b.write, [new Uint8Array(99)])).toThrow(/100/);
	});
});

describe('giveBank2ToHuman', () => {
	const IDLE = 0x08123457;
	it('hands bank 2 to the player controller when it is idle in the partner controller', () => {
		const b = bus();
		expect(
			giveBank2ToHuman(snap({ controllers: [1, 2, IDLE, 3], execBuffer: 0 }), b.write, IDLE)
		).toBe(true);
		expect(b.writes).toEqual([{ address: 0x3004fe8, bytes: le32(0x0802e3b5) }]);
	});

	it('waits while bank 2 is busy or not in the partner controller', () => {
		const b = bus();
		expect(
			giveBank2ToHuman(snap({ controllers: [1, 2, IDLE, 3], execBuffer: 0x4 }), b.write, IDLE)
		).toBe(false);
		expect(giveBank2ToHuman(snap({ controllers: [1, 2, 0x0802e3b5, 3] }), b.write, IDLE)).toBe(
			false
		);
		expect(b.writes).toEqual([]);
	});
});

describe('returnBank2ToPartner', () => {
	const IDLE = 0x08123457;
	const PLAYER = 0x0802e3b5;
	it('puts bank 2 back on the partner controller when it is idle in the player controller', () => {
		const b = bus();
		expect(
			returnBank2ToPartner(snap({ controllers: [1, 2, PLAYER, 3], execBuffer: 0 }), b.write, IDLE)
		).toBe(true);
		expect(b.writes).toEqual([{ address: 0x3004fe8, bytes: le32(IDLE) }]);
	});

	it('waits while bank 2 is busy or not in the player controller', () => {
		const b = bus();
		expect(
			returnBank2ToPartner(snap({ controllers: [1, 2, PLAYER, 3], execBuffer: 0x4 }), b.write, IDLE)
		).toBe(false);
		expect(returnBank2ToPartner(snap({ controllers: [1, 2, IDLE, 3] }), b.write, IDLE)).toBe(false);
		expect(b.writes).toEqual([]);
	});
});

describe('checkGuestFighting', () => {
	it('passes only when bank 2 is the guest’s first Pokémon', () => {
		expect(checkGuestFighting(snap({ battleMonSpecies: [496, 1, 346, 2] }), 346).pass).toBe(true);
		expect(checkGuestFighting(snap({ battleMonSpecies: [496, 1, 25, 2] }), 346).pass).toBe(false);
	});
});
