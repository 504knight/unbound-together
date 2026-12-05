/**
 * Experiment E8 (Phase 4 spike 2): evolutions after a co-op battle. Dev lab only.
 * See docs/research/battle-spike.md, E8.
 */
import { insertTask, NUM_TASKS, TASK_SIZE } from '#lib/coop/task-list.ts';
import type { Read, Write } from '#lib/game/checks.ts';
import { decodePartyMon, PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import { candidate } from '#lib/game/symbols.ts';

/** Bit n: party slot n levelled up this battle (CFRU src/exp.c). */
export const LEVELED_UP_IN_BATTLE = 0x3004fd4;
const G_MAIN = 0x30030f0; // callback1 +0, callback2 +4
const G_TASKS = 0x3005090;
const CB2_AFTER_EVOLUTION = 0x300537c;
/** ROM 0x080CDDA8 BeginEvolutionScene: CreateTask(this, 0); data[0] state, [2] species, [3] can stop, [10] slot. */
const TASK_BEGIN_EVOLUTION_SCENE = 0x080cdd29;
const CB2_BEGIN_EVOLUTION_SCENE = 0x080cdd19;
export const CB2_RETURN_TO_FIELD = 0x080567dd;
export const CB2_OVERWORLD = 0x080565b5;
/** Unbound's evolution table: 16 entries of { method, param, target, unused } per species. */
export const EVOLUTION_TABLE = 0x099f3a7a;
const EVO_LEVEL = 4;

const u32 = (b: Uint8Array) => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
const le32 = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);
const partySlot = (slot: number) => candidate('gPlayerParty').address + slot * PARTY_MON_SIZE;

export const callback2 = (read: Read) => u32(read(G_MAIN + 4, 4));
export const speciesAt = (read: Read, slot: number) =>
	decodePartyMon(read(partySlot(slot), PARTY_MON_SIZE))?.species ?? 0;

/** The first plain level-up evolution the species has, or null. */
export function levelEvolution(
	read: Read,
	species: number
): { level: number; target: number } | null {
	const t = read(EVOLUTION_TABLE + species * 16 * 8, 16 * 8);
	const v = new DataView(t.buffer, t.byteOffset);
	for (let i = 0; i < 16; i++) {
		if (v.getUint16(i * 8, true) === EVO_LEVEL)
			return { level: v.getUint16(i * 8 + 2, true), target: v.getUint16(i * 8 + 4, true) };
	}
	return null;
}

/** Host side: drop the level-up bits of slots 3-5 (the guest's), so post-battle code ignores them. */
export function clearGuestLevelUps(read: Read, write: Write): number {
	const bits = read(LEVELED_UP_IN_BATTLE, 1)[0];
	if (bits & 0x38) write(LEVELED_UP_IN_BATTLE, Uint8Array.of(bits & ~0x38));
	return bits;
}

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

/**
 * Candidate guest trigger: what BeginEvolutionScene does, as memory writes. Adds
 * Task_BeginEvolutionScene, returns to the field after the scene, and switches callback2.
 */
export function triggerEvolution(
	read: Read,
	write: Write,
	slot: number,
	target: number,
	canStop: boolean
): number {
	const { tasks, id } = insertTask(
		read(G_TASKS, NUM_TASKS * TASK_SIZE),
		TASK_BEGIN_EVOLUTION_SCENE,
		0,
		{
			2: target,
			3: canStop ? 1 : 0,
			10: slot
		}
	);
	write(G_TASKS, tasks);
	write(CB2_AFTER_EVOLUTION, le32(CB2_RETURN_TO_FIELD));
	write(G_MAIN + 4, le32(CB2_BEGIN_EVOLUTION_SCENE));
	return id;
}
