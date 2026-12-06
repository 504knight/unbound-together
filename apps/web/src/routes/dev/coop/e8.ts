/**
 * Experiment E8 (Phase 4 spike 2): evolutions after a co-op battle. The writes now live in
 * lib/coop/after-battle.ts; this file keeps the lab's helpers. See docs/research/battle-spike.md, E8.
 */
import { levelEvolution } from '#lib/coop/after-battle.ts';
import type { Read, Write } from '#lib/game/checks.ts';
import { decodePartyMon, PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import { candidate } from '#lib/game/symbols.ts';

export {
	CB2_RETURN_TO_FIELD,
	clearGuestLevelUps,
	EVOLUTION_TABLE,
	LEVELED_UP_IN_BATTLE,
	levelEvolution,
	triggerEvolution
} from '#lib/coop/after-battle.ts';

const G_MAIN = 0x30030f0; // callback1 +0, callback2 +4
export const CB2_OVERWORLD = 0x080565b5;

const u32 = (b: Uint8Array) => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
const partySlot = (slot: number) => candidate('gPlayerParty').address + slot * PARTY_MON_SIZE;

export const callback2 = (read: Read) => u32(read(G_MAIN + 4, 4));
export const speciesAt = (read: Read, slot: number) =>
	decodePartyMon(read(partySlot(slot), PARTY_MON_SIZE))?.species ?? 0;

/**
 * Lab stand-in for host-six-trainer.state: slot 2 = copy of slot 1, slot 3 = copy of slot 0
 * with its level byte raised past its evolution level, party count 4.
 */
export function plantEvolvableHostMon(read: Read, write: Write): number {
	const lead = read(partySlot(0), PARTY_MON_SIZE).slice();
	const evo = levelEvolution(read, speciesAt(read, 0));
	if (!evo) throw new Error('The host lead has no level-up evolution');
	lead[0x54] = evo.level + 6;
	write(partySlot(2), read(partySlot(1), PARTY_MON_SIZE));
	write(partySlot(3), lead);
	write(candidate('gPlayerPartyCount').address, Uint8Array.of(4));
	return evo.target;
}
