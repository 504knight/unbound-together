import { describe, expect, it } from 'vitest';
import { guestExpGain, guestLevelCap, type ExpInput, type GuestExpRules } from './guest-exp';

// The owner's trainer-battle.state: Snorunt (base EXP 60) Lv10 fainted; Gible Lv12 battled,
// Snorunt Lv9 was on the bench. Observed gains: 106 and 61 (docs/research/guest-exp.md).
const gible: ExpInput = {
	baseExp: 60,
	faintedLevel: 10,
	recipientLevel: 12,
	pass: 'participant',
	trainerBattle: true,
	luckyEggLevel: null,
	friendship: 70,
	couldHaveEvolved: false
};
const owner: GuestExpRules = { levelCap: 20, gameClear: false };

describe('guestExpGain', () => {
	it('matches the gains observed on the owner fixture', () => {
		expect(guestExpGain(gible, owner)).toBe(106);
		expect(guestExpGain({ ...gible, recipientLevel: 9, pass: 'expShare' }, owner)).toBe(61);
	});

	// Owner decision (2026-12-05): the guest's Pokémon follow the host's Exp. Share setting. The
	// engine runs the Exp. Share pass only when the host's is on, so every pass that runs pays out.
	it('pays the Exp. Share pass whatever the guest has set', () => {
		const rules = { levelCap: 20, gameClear: false };
		expect(guestExpGain({ ...gible, recipientLevel: 9, pass: 'expShare' }, rules)).toBe(61);
		expect(rules).not.toHaveProperty('expShare');
	});

	it('gives 1 at or above the guest level cap, and is uncapped with no cap', () => {
		expect(guestExpGain({ ...gible, recipientLevel: 20 }, owner)).toBe(1);
		expect(
			guestExpGain({ ...gible, recipientLevel: 20 }, { ...owner, levelCap: null })
		).toBeGreaterThan(1);
	});

	it('gives nothing to a level 100 Pokémon', () => {
		expect(guestExpGain({ ...gible, recipientLevel: 100 }, { ...owner, levelCap: null })).toBe(0);
	});

	it('applies the trainer and friendship bonuses only after the guest cleared the game', () => {
		expect(guestExpGain({ ...gible, friendship: 220 }, owner)).toBe(106);
		expect(guestExpGain(gible, { ...owner, gameClear: true })).toBe(156);
		expect(guestExpGain({ ...gible, friendship: 220 }, { ...owner, gameClear: true })).toBe(187);
	});

	it('applies the Lucky Egg by its level and the could-have-evolved bonus', () => {
		expect(guestExpGain({ ...gible, luckyEggLevel: 0 }, owner)).toBe(159);
		expect(guestExpGain({ ...gible, luckyEggLevel: 3 }, owner)).toBe(265);
		expect(guestExpGain({ ...gible, couldHaveEvolved: true }, owner)).toBe(127);
	});

	it('keeps the integer order of operations for large values', () => {
		const big = { ...gible, baseExp: 608, faintedLevel: 100, recipientLevel: 1, luckyEggLevel: 3 };
		const r = { levelCap: null, gameClear: true };
		expect(guestExpGain({ ...big, friendship: 255, couldHaveEvolved: true }, r)).toBe(329014);
	});
});

// Values from Unbound's GetCurrentLevelCap (0x08A10474) run in a Thumb interpreter.
const CHAIN_OTHER = [20, 26, 32, 36, 40, 45, 52, 57, 61, 75, 100];
const CHAIN_DIFF1 = [15, 22, 29, 33, 37, 43, 51, 55, 60, 66, 100];
const base = {
	hardCap: true,
	difficulty: 0,
	badges: [false, false, false, false, false, false, false, false],
	var5010: 0,
	gameClear: false,
	flag16E4: false,
	flag170B: false,
	partyLevels: [] as number[]
};
/** The state that passes the first n checks: badges 1–4, var 0x5010, badges 5–8, game clear. */
function passed(n: number, difficulty: number) {
	const badges = Array.from({ length: 8 }, (_, i) => (i < 4 ? i < n : i + 1 < n));
	return { ...base, difficulty, badges, var5010: n > 4 ? 1 : 0, gameClear: n > 9 };
}

describe('guestLevelCap', () => {
	it('is null with the hard cap off', () => {
		expect(guestLevelCap({ ...base, hardCap: false })).toBeNull();
	});

	it('follows the badge chain, by difficulty', () => {
		for (let n = 0; n <= 10; n++) {
			expect(guestLevelCap(passed(n, 0))).toBe(CHAIN_OTHER[n]);
			expect(guestLevelCap(passed(n, 1))).toBe(CHAIN_DIFF1[n]);
			expect(guestLevelCap(passed(n, 4))).toBe(CHAIN_OTHER[n]);
		}
	});

	it('stops at the first missing check', () => {
		const gap = { ...base, badges: [false, true, true, true, true, true, true, true], var5010: 1 };
		expect(guestLevelCap(gap)).toBe(20);
		expect(guestLevelCap({ ...passed(9, 0), var5010: 0 })).toBe(40);
	});

	it('rises to the highest party level from difficulty 3, unless flag 0x16E4', () => {
		const party = [30, 31, 32, 33, 34, 35];
		expect(guestLevelCap({ ...base, difficulty: 2, partyLevels: party })).toBe(20);
		expect(guestLevelCap({ ...base, difficulty: 3, partyLevels: party })).toBe(35);
		expect(guestLevelCap({ ...base, difficulty: 5, partyLevels: party })).toBe(35);
		expect(guestLevelCap({ ...base, difficulty: 3, partyLevels: party, flag16E4: true })).toBe(20);
	});

	it('counts only the party minus its last three slots with flag 0x170B', () => {
		const at = (n: number) => ({
			...base,
			difficulty: 3,
			flag170B: true,
			partyLevels: [30, 31, 32, 33, 34, 35].slice(0, n)
		});
		expect([1, 2, 3, 4, 5, 6].map((n) => guestLevelCap(at(n)))).toEqual([20, 20, 20, 30, 31, 32]);
	});
});
