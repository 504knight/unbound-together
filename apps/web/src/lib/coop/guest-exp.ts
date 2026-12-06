/**
 * EXP for the guest's Pokémon by the guest's own rules (design: "Decided by the owner").
 * Ported from Unbound's EXP award (ROM 0x089E1C4C, CFRU src/exp.c scaled formula) and level cap
 * (ROM 0x08A10474); see docs/research/guest-exp.md. The trade bonus is never applied: in the
 * guest's own game these Pokémon are the player's own.
 */

export interface GuestExpRules {
	/** The guest's own cap (`guestLevelCap`), or null when the guest has no hard cap. */
	levelCap: number | null;
	/** The guest's flag 0x82C: enables the trainer and friendship bonuses. */
	gameClear: boolean;
}

export interface ExpInput {
	baseExp: number;
	faintedLevel: number;
	recipientLevel: number;
	/**
	 * Which pass of the award: the battle participants, or the Exp. Share pass (half). The guest's
	 * Pokémon follow the host's Exp. Share setting (owner, 2026-12-05): the engine runs that pass
	 * only when the host's flag 0x9F2 is on, so the guest's own setting isn't used.
	 */
	pass: 'participant' | 'expShare';
	trainerBattle: boolean;
	/** Null when the recipient doesn't hold a Lucky Egg; otherwise the guest's var 0x50F6. */
	luckyEggLevel: number | null;
	friendship: number;
	/** The recipient is at or past a level it could have evolved at. */
	couldHaveEvolved: boolean;
}

const MAX_LEVEL = 100;
const u32 = (a: number, b: number) => Math.imul(a, b) >>> 0;
const udiv = (a: number, b: number) => Math.floor((a >>> 0) / (b >>> 0));

/** EXP the recipient gains for one fainted enemy in one pass; 0 when it gains none. */
export function guestExpGain(i: ExpInput, rules: GuestExpRules): number {
	if (i.recipientLevel >= MAX_LEVEL) return 0;
	if (rules.levelCap !== null && i.recipientLevel >= rules.levelCap) return 1;

	const a = i.trainerBattle && rules.gameClear ? 15 : 10;
	const t = 10;
	const e =
		i.luckyEggLevel === null ? 10 : 15 + (i.luckyEggLevel >= 2 ? (i.luckyEggLevel - 1) * 5 : 0);
	const f = rules.gameClear && i.friendship >= 220 ? 12 : 10;
	const v = i.couldHaveEvolved ? 12 : 10;
	const s = i.pass === 'participant' ? 1 : 2;
	const L = i.faintedLevel;
	const Lp = i.recipientLevel;

	let x = udiv(u32(u32(a, i.baseExp), L), 50 * s);
	const top = (2 * L + 10) * (2 * L + 10);
	const bottom = u32((L + Lp + 10) * (L + Lp + 10), isqrt(L + Lp + 10));
	x = udiv(u32(x, top), bottom);
	x = (u32(x, isqrt(2 * L + 10)) + 1) >>> 0;
	x = udiv(u32(udiv(u32(u32(u32(x, t), e), v), 1000), f), 10);
	return Math.max(1, Math.min(1_640_000, x));
}

/** The GBA BIOS Sqrt (swi 8): floor of the square root. */
function isqrt(n: number): number {
	return Math.floor(Math.sqrt(n));
}

export interface LevelCapState {
	/** Flag 0x16E0. */
	hardCap: boolean;
	/** Var 0x50DF. */
	difficulty: number;
	/** Badge flags 0x820–0x827, gym 1 first. */
	badges: readonly boolean[];
	var5010: number;
	/** Flag 0x82C. */
	gameClear: boolean;
	flag16E4: boolean;
	flag170B: boolean;
	/** Levels of the party's Pokémon in slot order, without empty slots and eggs. */
	partyLevels: readonly number[];
}

const CHAIN_DIFF1 = [15, 22, 29, 33, 37, 43, 51, 55, 60, 66, 100];
const CHAIN_OTHER = [20, 26, 32, 36, 40, 45, 52, 57, 61, 75, 100];

/** The guest's own level cap, as Unbound's GetCurrentLevelCap computes it outside a tag battle. */
export function guestLevelCap(s: LevelCapState): number | null {
	if (!s.hardCap) return null;
	const checks = [...s.badges.slice(0, 4), s.var5010 !== 0, ...s.badges.slice(4, 8), s.gameClear];
	const passed = checks.findIndex((ok) => !ok);
	const n = passed < 0 ? checks.length : passed;
	if (s.difficulty === 1) return CHAIN_DIFF1[n];
	const cap = CHAIN_OTHER[n];
	if (s.difficulty <= 2 || s.flag16E4) return cap;
	const counted = s.flag170B ? Math.max(0, s.partyLevels.length - 3) : 6;
	return Math.max(cap, ...s.partyLevels.slice(0, counted));
}
