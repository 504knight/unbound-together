import { describe, expect, it } from 'vitest';
import { codeAnchor } from '../game/symbols';
import { createBattleWrites, encodeName } from './battle-writes';
import { fakeBus } from './fake-bus.test-util';
import { guestExpGain } from './guest-exp';
import { packKeys } from './turn-lockstep';

const BUFFER_A2 = 0x2022bc4 + 2 * 0x200;
const EXEC = 0x2023bc8;
const PARTY_IDX2 = 0x2023bce + 4;
const FUNCS2 = 0x3004fe0 + 8;
const BS_PTR = 0x2023fe8;
const BS = 0x2030000;
const SWITCHOUT = BS + 0x92;
const PARTY = 0x2024284;
const DUMMY = 0x0802e311;
const PARTNER = 0x089fb8ed;
const PLAYER = codeAnchor('PlayerBufferRunCommand');
const DISPLAYED = 0x202298c;

function setup(over: { guestName?: number[] | null; partnerName?: number[] | null } = {}) {
	const bus = fakeBus();
	bus.u32(BS_PTR, BS);
	bus.u8(SWITCHOUT, 6);
	for (const slot of [3, 4, 5]) {
		bus.u16(PARTY + slot * 100 + 0x20, 25 + slot); // species
		bus.u16(PARTY + slot * 100 + 0x56, 20); // hp
	}
	const w = createBattleWrites({
		read: bus.read,
		write: bus.write,
		rules: { levelCap: null, gameClear: false },
		guestCount: 3,
		guestName: over.guestName ?? null,
		partnerName: over.partnerName ?? null
	});
	return { bus, w };
}

/** Starts routing: bank 2's first action choice, pending on the player controller. */
function started(s: ReturnType<typeof setup>) {
	s.bus.u8(BUFFER_A2, 0x12);
	s.bus.u32(FUNCS2, PLAYER);
	s.bus.u32(EXEC, 0x4);
	s.w.afterFrame(0, 0);
}

/** Bank 2 parked with a forced replacement (CHOOSEPOKEMON case 1) waiting; slot 3 is in. */
function forced(s: ReturnType<typeof setup>, exec = 0x4) {
	started(s);
	s.bus.u32(FUNCS2, DUMMY);
	s.bus.u8(BUFFER_A2, 0x16);
	s.bus.u8(BUFFER_A2 + 1, 0x01);
	s.bus.u16(PARTY_IDX2, 3);
	s.bus.u32(EXEC, exec);
}

describe('battle writes', () => {
	it('before the first action choice, bank 2 is handed over as in ADR 0001', () => {
		const s = setup();
		s.bus.u32(FUNCS2, PARTNER);
		s.w.afterFrame(0, 0);
		expect(s.bus.get32(FUNCS2)).toBe(PLAYER);
	});

	it("a forced replacement waits and reports needsPick until the guest's pick arrives", () => {
		const s = setup();
		forced(s);
		const r = s.w.afterFrame(1, packKeys(0x1, null));
		expect(r).toEqual({ needsPick: true, pickOptions: [4, 5] });
		expect(s.bus.get32(FUNCS2)).toBe(DUMMY);
		expect(s.bus.read(SWITCHOUT, 1)[0]).toBe(6);
		const done = s.w.afterFrame(2, packKeys(0, 4));
		expect(done.needsPick).toBe(false);
		expect(s.bus.read(SWITCHOUT, 1)[0]).toBe(4);
		expect(s.bus.get32(FUNCS2)).toBe(PARTNER);
	});

	it('a pick sent on a host-owned frame is ignored and the request keeps waiting', () => {
		const s = setup();
		forced(s, 0x5);
		const r = s.w.afterFrame(1, packKeys(0, 4));
		expect(r.needsPick).toBe(true);
		expect(s.bus.read(SWITCHOUT, 1)[0]).toBe(6);
		expect(s.bus.get32(FUNCS2)).toBe(DUMMY);
	});

	it('an invalid pick is ignored', () => {
		const s = setup();
		forced(s);
		const r = s.w.afterFrame(1, packKeys(0, 3)); // slot 3 is the one fainted in battle
		expect(r.needsPick).toBe(true);
		expect(s.bus.read(SWITCHOUT, 1)[0]).toBe(6);
	});

	it('at the outcome frame bank 2 goes back to the player controller', () => {
		const s = setup();
		started(s);
		s.bus.u32(FUNCS2, DUMMY);
		s.bus.u8(BUFFER_A2, 0x10);
		s.bus.u8(0x2023e8a, 1);
		s.w.afterFrame(5, 0);
		expect(s.bus.get32(FUNCS2)).toBe(PLAYER);
	});

	it("the guest's EXP amount replaces the engine's for slots 3-5", () => {
		const s = setup();
		const { bus } = s;
		bus.u32(0x2022b4c, 0x400008); // INGAME_PARTNER | TRAINER
		bus.u8(PARTY + 3 * 100 + 0x54, 10); // recipient level
		bus.u8(0x2023d6d, 1); // the fainted bank
		bus.u16(0x2023be4 + 1 * 0x58, 25); // its species
		bus.u8(0x2023be4 + 1 * 0x58 + 0x2a, 12); // its level
		bus.u16(0x08a7ad60 + 25 * 2, 100); // base EXP
		bus.u8(0x2023fc4 + 0x1c, 1); // CheckCurrentMonDeserving
		s.w.afterFrame(0, 0);
		bus.u8(0x2023fc4 + 0x1c, 4); // SetStats
		bus.u8(BS + 0x10, 3); // getter: slot 3
		bus.u8(BS + 0x50, 0); // participants pass
		bus.u32(0x2023d50, 999); // the engine's amount
		s.w.afterFrame(1, 0);
		const want = guestExpGain(
			{
				baseExp: 100,
				faintedLevel: 12,
				recipientLevel: 10,
				pass: 'participant',
				trainerBattle: true,
				luckyEggLevel: null,
				friendship: 0,
				couldHaveEvolved: false
			},
			{ levelCap: null, gameClear: false }
		);
		expect(bus.get32(0x2023d50)).toBe(want);
		expect(want).not.toBe(999);
	});

	it("write 5 rewrites the partner's name only when both names are known", () => {
		const rival = encodeName('Rival')!;
		const ash = encodeName('Ash')!;
		const text = [0x00, ...rival, 0x00, 0xff];
		const without = setup({ partnerName: rival });
		without.bus.write(DISPLAYED, Uint8Array.from(text));
		without.w.afterFrame(0, 0);
		expect(Array.from(without.bus.read(DISPLAYED, text.length))).toEqual(text);
		const both = setup({ partnerName: rival, guestName: ash });
		both.bus.write(DISPLAYED, Uint8Array.from(text));
		both.w.afterFrame(0, 0);
		expect(Array.from(both.bus.read(DISPLAYED, 6))).toEqual([0x00, ...ash, 0x00, 0xff]);
	});

	it('encodeName: maps letters, digits and spaces; null for anything else', () => {
		expect(encodeName('Ab 1')).toEqual([0xbb, 0xd6, 0x00, 0xa2]);
		expect(encodeName('Zoë')).toBeNull();
		expect(encodeName('a-b')).toBeNull();
	});
});
