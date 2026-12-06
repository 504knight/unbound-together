/**
 * After a co-op battle (ADR 0006 writes 6–7, the design's rollback rules): what each side
 * does once the session has ended or stopped, the host's level-up clear, and the guest's
 * evolutions after write-back. The writes were found in E8 (docs/research/battle-spike.md).
 */
import type { Read, Write } from '../game/checks';
import { decodePartyMon, PARTY_MON_SIZE } from '../game/pokemon';
import { insertTask, NUM_TASKS, TASK_SIZE } from './task-list';
import type { Side } from './turn-lockstep';

/** Bit n: party slot n levelled up this battle (CFRU src/exp.c). */
export const LEVELED_UP_IN_BATTLE = 0x3004fd4;
const G_MAIN = 0x30030f0; // callback1 +0, callback2 +4
const G_TASKS = 0x3005090;
const CB2_AFTER_EVOLUTION = 0x300537c;
/** ROM 0x080CDDA8 BeginEvolutionScene: CreateTask(this, 0); data[0] state, [2] species, [3] can stop, [10] slot. */
const TASK_BEGIN_EVOLUTION_SCENE = 0x080cdd29;
const CB2_BEGIN_EVOLUTION_SCENE = 0x080cdd19;
export const CB2_RETURN_TO_FIELD = 0x080567dd;
/** Unbound's evolution table: 16 entries of { method, param, target, unused } per species. */
export const EVOLUTION_TABLE = 0x099f3a7a;
const EVO_LEVEL = 4;
const GUEST_SLOT_BITS = 0x38;

const le32 = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);

export type Ending = 'completed' | 'not-completed';

/** What each side does once the session has stopped or ended. */
export function afterBattleAction(
	side: Side,
	reachedOutcome: boolean,
	ending: Ending
):
	| { kind: 'host-continue' }
	| { kind: 'host-rollback' }
	| { kind: 'guest-restore-only' }
	| { kind: 'guest-restore-and-write-back' } {
	if (side === 'host') return { kind: reachedOutcome ? 'host-continue' : 'host-rollback' };
	return { kind: ending === 'completed' ? 'guest-restore-and-write-back' : 'guest-restore-only' };
}

/** Host side: drop the level-up bits of slots 3-5 (the guest's), so post-battle code ignores them. Returns the bits before. */
export function clearGuestLevelUps(read: Read, write: Write): number {
	const bits = read(LEVELED_UP_IN_BATTLE, 1)[0];
	if (bits & GUEST_SLOT_BITS) write(LEVELED_UP_IN_BATTLE, Uint8Array.of(bits & ~GUEST_SLOT_BITS));
	return bits;
}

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

/**
 * Guest, after restore + write-back: the slots whose Pokémon levelled up in the battle and have
 * reached their level-up evolution's level, as the game's own after-battle check would run them.
 */
export function evolutionsToRun(
	before: Uint8Array[],
	after: Uint8Array[],
	read: Read
): { slot: number; target: number }[] {
	const out: { slot: number; target: number }[] = [];
	after.forEach((bytes, slot) => {
		const was = before[slot]?.length === PARTY_MON_SIZE ? decodePartyMon(before[slot]) : null;
		const now = bytes.length === PARTY_MON_SIZE ? decodePartyMon(bytes) : null;
		if (!was || !now || was.personality !== now.personality || now.level <= was.level) return;
		const evo = levelEvolution(read, now.species);
		if (evo && now.level >= evo.level) out.push({ slot, target: evo.target });
	});
	return out;
}

/**
 * What BeginEvolutionScene does, as memory writes (E8): adds Task_BeginEvolutionScene (the player
 * can stop it with B), returns to the field after the scene, and switches callback2. Returns the task id.
 */
export function triggerEvolution(read: Read, write: Write, slot: number, target: number): number {
	const { tasks, id } = insertTask(
		read(G_TASKS, NUM_TASKS * TASK_SIZE),
		TASK_BEGIN_EVOLUTION_SCENE,
		0,
		{
			2: target,
			3: 1,
			10: slot
		}
	);
	write(G_TASKS, tasks);
	write(CB2_AFTER_EVOLUTION, le32(CB2_RETURN_TO_FIELD));
	write(G_MAIN + 4, le32(CB2_BEGIN_EVOLUTION_SCENE));
	return id;
}
