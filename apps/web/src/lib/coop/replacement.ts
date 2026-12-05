/**
 * The guest picks its own replacement when its Pokémon (bank 2) faints (owner, 2026-12-05;
 * docs/research/battle-spike.md E9b). On the player controller the party menu refuses the
 * guest's Pokémon, so bank 2 goes back to Unbound's partner controller for the replacement, and
 * the guest's pick is written where that controller takes a pre-chosen replacement:
 * gBattleStruct->switchoutIndex[side] (CFRU src/multi.c PlayerPartnerHandleChoosePokemon), which
 * the controller resets to PARTY_SIZE once used.
 */

/** Offset of `switchoutIndex[2]` in `struct BattleStruct` (CFRU include/battle.h). */
export const SWITCHOUT_INDEX = 0x92;
/** PARTY_SIZE: no pick set. */
export const NO_PICK = 6;
const GUEST_SLOTS = [3, 4, 5] as const;

/** One of the guest's party slots 3–5, or null when the slot is empty. */
export type GuestSlot = { species: number; hp: number } | null;

/** Guest party slots that can replace bank 2's Pokémon: present, not fainted, not already in. */
export function replacementOptions(slots: readonly GuestSlot[], activeSlot: number): number[] {
	return GUEST_SLOTS.filter((slot, i) => {
		const mon = slots[i];
		return (
			mon !== null && mon !== undefined && mon.species !== 0 && mon.hp > 0 && slot !== activeSlot
		);
	});
}

/** Bank 2's Pokémon in gBattleMons: species 0 until the battle has loaded it. */
export interface Bank2Mon {
	species: number;
	hp: number;
}

/** CONTROLLER_CHOOSEPOKEMON, the command byte in gBattleBufferA[bank] asking for a replacement. */
export const CHOOSE_POKEMON = 0x16;

const fainted = (mon: Bank2Mon, options: readonly number[]) =>
	mon.species !== 0 && mon.hp === 0 && options.length > 0;

/**
 * Who should control bank 2 now. While its Pokémon has fainted and another can come in, the
 * partner controller must already be in place when the engine asks for the replacement: the
 * request is handled in the frame it is sent.
 */
export function bank2Owner(mon: Bank2Mon, options: readonly number[]): 'human' | 'partner' {
	return fainted(mon, options) ? 'partner' : 'human';
}

/** The byte to write to switchoutIndex[0]; throws on a slot the guest can't send in. */
export function pickByte(pick: number, options: readonly number[]): number {
	if (!options.includes(pick))
		throw new RangeError(`Slot ${pick} can't replace the guest's Pokémon`);
	return pick;
}

export interface ReplacementState {
	/** The pick has been written for this faint. */
	armed: boolean;
	/** The engine has asked bank 2 for its replacement, so the pick was used. */
	taken: boolean;
}

export interface ReplacementInput {
	bank2: Bank2Mon;
	options: readonly number[];
	/** gBattleStruct->switchoutIndex[0]. */
	switchout0: number;
	/** gBattleBufferA[2][0], the last command sent to bank 2. */
	bank2Command: number;
}

/**
 * One frame of the guest's replacement pick: what to write to switchoutIndex[0], if anything.
 * The engine clears switchoutIndex at every turn's end (CFRU end_turn.c), which can fall between
 * the faint and the request, so the pick is written again until bank 2 has been asked.
 * `pick` null takes the first option.
 */
export function replacementStep(
	state: ReplacementState,
	input: ReplacementInput,
	pick: number | null
): { state: ReplacementState; write: number | null } {
	if (!fainted(input.bank2, input.options))
		return { state: { armed: false, taken: false }, write: null };
	if (state.taken || (state.armed && input.bank2Command === CHOOSE_POKEMON))
		return { state: { armed: true, taken: true }, write: null };
	if (input.switchout0 !== NO_PICK) return { state, write: null };
	return {
		state: { armed: true, taken: false },
		write: pickByte(pick ?? input.options[0], input.options)
	};
}
