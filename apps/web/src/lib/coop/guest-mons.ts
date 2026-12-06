/**
 * Checks on the guest's Pokémon (design §4). The host checks each struct the guest sends before
 * it goes into the battle, and the guest's rules; the guest's picker uses `pickable`. Offsets
 * are the plain CFRU layout (`address-verification.md`: "Pokémon storage layout: plain-cfru").
 */
import { PARTY_MON_SIZE } from '../game/pokemon';

/**
 * Highest species ID: CFRU `include/constants/species.h` at b637a27, NUM_SPECIES =
 * SPECIES_URSHIFU_RAPID_GIGA (0x50D) + 1. Unbound's own count is unverified (candidate).
 */
export const MAX_SPECIES = 0x50d;
/** Highest move ID: CFRU `include/constants/moves.h` at b637a27, LAST_MOVE_INDEX = 0x39A (candidate). */
export const MAX_MOVE = 0x39a;

export interface MonCheck {
	ok: boolean;
	reason: string;
}

const OFF = {
	personality: 0x00,
	sanity: 0x13, // isBadEgg bit 0, hasSpecies bit 1, isEgg bit 2 (CFRU struct BoxPokemon)
	species: 0x20,
	moves: 0x2c, // 4 x u16
	ivWord: 0x48, // isEgg bit 30 (CFRU PokemonSubstruct3)
	level: 0x54,
	hp: 0x56,
	maxHp: 0x58
} as const;

const fail = (reason: string): MonCheck => ({ ok: false, reason });
const OK: MonCheck = { ok: true, reason: '' };
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Host side: a structural check on a guest struct before it is injected. */
export function checkGuestMon(bytes: Uint8Array): MonCheck {
	if (bytes.length !== PARTY_MON_SIZE) return fail(`A Pokémon is 100 bytes, got ${bytes.length}`);
	const v = view(bytes);
	if (v.getUint32(OFF.personality, true) === 0) return fail('Personality is 0');
	const species = v.getUint16(OFF.species, true);
	if (species < 1 || species > MAX_SPECIES) return fail(`Unknown species ${species}`);
	const level = bytes[OFF.level];
	if (level < 1 || level > 100) return fail(`Level ${level} is out of range`);
	for (let i = 0; i < 4; i++) {
		const move = v.getUint16(OFF.moves + i * 2, true);
		if (move > MAX_MOVE) return fail(`Unknown move ${move}`);
	}
	if (v.getUint16(OFF.hp, true) > v.getUint16(OFF.maxHp, true)) return fail('HP is above max HP');
	return OK;
}

/** Host side: the guest's EXP rules. A cap of 0 is accepted. */
export function checkGuestRules(r: { levelCap: number; gameClear: boolean }): MonCheck {
	if (!Number.isInteger(r.levelCap) || r.levelCap < 0 || r.levelCap > 100)
		return fail(`Level cap ${r.levelCap} is out of range`);
	return OK;
}

const isEgg = (b: Uint8Array) =>
	(b[OFF.sanity] & 0x04) !== 0 || (view(b).getUint32(OFF.ivWord, true) & (1 << 30)) !== 0;

const healthy = (b: Uint8Array | null): boolean =>
	b !== null &&
	b.length === PARTY_MON_SIZE &&
	view(b).getUint16(OFF.species, true) !== 0 &&
	!isEgg(b) &&
	view(b).getUint16(OFF.hp, true) > 0;

export const NEED_TWO = 'You need at least two healthy Pokémon: one stays home.';

/** Guest side: which party slots may be picked, how many, and why the guest can't join if none. */
export function pickable(party: readonly (Uint8Array | null)[]): {
	slots: number[];
	maxPick: number;
	reason: string;
} {
	const slots = party.flatMap((m, i) => (healthy(m) ? [i] : []));
	if (slots.length < 2) return { slots: [], maxPick: 0, reason: NEED_TWO };
	return { slots, maxPick: Math.min(3, slots.length - 1), reason: '' };
}
