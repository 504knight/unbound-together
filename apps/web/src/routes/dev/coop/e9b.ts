/**
 * Experiment E9b: the guest picks its own replacement when bank 2's Pokémon faints (owner chose
 * option b, 2026-12-05). Dev lab only. See docs/research/battle-spike.md, E9b.
 */
import {
	bank2Owner,
	replacementOptions,
	replacementStep,
	SWITCHOUT_INDEX,
	type GuestSlot,
	type ReplacementState
} from '#lib/coop/replacement.ts';
import { returnBank2ToPartner, UNBOUND_PARTNER_IDLE } from '#lib/coop/tag-battle.ts';
import type { BattleSnapshot } from '#lib/game/battle-state.ts';
import type { Read, Write } from '#lib/game/checks.ts';
import { PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import { BATTLE_MON_SIZE, candidate } from '#lib/game/symbols.ts';

const BATTLE_HP = 0x28;
const BATTLER_PARTY_INDEXES = 0x2023bce; // u16 per bank
const MON_TO_SWITCH_INTO = 0x5c; // gBattleStruct->monToSwitchIntoId[bank]
const BATTLE_BUFFER_A = 0x2022bc4; // 0x200 per bank

const u16 = (b: Uint8Array, at = 0) => b[at] | (b[at + 1] << 8);

/** `picks`: the guest's choice for each faint in turn (slots 3–5); past the list, the first option. */
export function createE9b(read: Read, write: Write, picks: readonly number[]) {
	const log: string[] = [];
	let state: ReplacementState = { armed: false, taken: false };
	let faints = 0;
	let lastActive = -1;
	const bs = () =>
		new DataView(read(candidate('gBattleStruct').address, 4).buffer).getUint32(0, true);

	/** Returns who should control bank 2 this frame; does the partner side itself. */
	function step(s: BattleSnapshot, frame: number): 'human' | 'partner' {
		const active = u16(read(BATTLER_PARTY_INDEXES + 4, 2));
		if (active !== lastActive) {
			if (lastActive >= 0) {
				const into = read(bs() + MON_TO_SWITCH_INTO + 2, 1)[0];
				const index = read(bs() + SWITCHOUT_INDEX, 2);
				log.push(
					`f${frame}: bank 2 slot ${lastActive} -> ${active} (monToSwitchIntoId[2] ${into}, switchoutIndex ${index[0]},${index[1]})`
				);
			}
			lastActive = active;
		}
		const mon = read(candidate('gBattleMons').address + 2 * BATTLE_MON_SIZE, BATTLE_MON_SIZE);
		const bank2 = { species: u16(mon), hp: u16(mon, BATTLE_HP) };
		const party = candidate('gPlayerParty').address;
		const slots: GuestSlot[] = [3, 4, 5].map((slot) => {
			const m = read(party + slot * PARTY_MON_SIZE, PARTY_MON_SIZE);
			const species = u16(m, 0x20);
			return species ? { species, hp: u16(m, 0x56) } : null;
		});
		const options = replacementOptions(slots, active);
		const owner = bank2Owner(bank2, options);
		if (owner === 'partner' && s.controllers[2] !== UNBOUND_PARTNER_IDLE) {
			if (returnBank2ToPartner(s, write, UNBOUND_PARTNER_IDLE))
				log.push(`f${frame}: bank 2 fainted (slot ${active}); back on the partner controller`);
		}
		const at = bs() + SWITCHOUT_INDEX;
		const input = {
			bank2,
			options,
			switchout0: read(at, 1)[0],
			bank2Command: read(BATTLE_BUFFER_A + 2 * 0x200, 1)[0]
		};
		const next = replacementStep(state, input, picks[faints] ?? null);
		if (next.write !== null) {
			write(at, Uint8Array.of(next.write));
			log.push(
				`f${frame}: guest pick slot ${next.write} written (options ${options.join(',')}; switchoutIndex[0] was ${input.switchout0}; bank 2 command 0x${input.bank2Command.toString(16)})`
			);
		}
		if (next.state.taken && !state.taken) {
			log.push(`f${frame}: bank 2 asked for its replacement`);
			faints++;
		}
		state = next.state;
		return owner;
	}

	return { step, log };
}
