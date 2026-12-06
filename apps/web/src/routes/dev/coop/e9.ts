/**
 * Experiment E9 (Phase 4 spike 4): party edge cases, with lab stand-ins for the fixtures the
 * owner hasn't made yet. Dev lab only. See docs/research/battle-spike.md, E9.
 */
import type { Read, Write } from '#lib/game/checks.ts';
import { PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import { BATTLE_MON_SIZE, candidate } from '#lib/game/symbols.ts';

const partySlot = (slot: number) => candidate('gPlayerParty').address + slot * PARTY_MON_SIZE;
const PARTY_HP = 0x56;
const BATTLE_HP = 0x28;

/**
 * Stand-in for a 2–3 Pokémon guest: copies of the first guest Pokémon with a new personality
 * each (Unbound keeps the substructs unencrypted, so the copy stays valid).
 */
export function cloneGuest(first: Uint8Array, count: number): Uint8Array[] {
	return Array.from({ length: count }, (_, i) => {
		const m = first.slice();
		if (i > 0)
			new DataView(m.buffer).setUint32(
				0,
				(new DataView(first.buffer, first.byteOffset).getUint32(0, true) ^ (i << 16)) >>> 0,
				true
			);
		return m;
	});
}

/** Stand-in for host-six-trainer.state: slots 2–5 filled with copies of slots 0–1, count 6. */
export function plantHostSix(read: Read, write: Write): void {
	const a = read(partySlot(0), PARTY_MON_SIZE);
	const b = read(partySlot(1), PARTY_MON_SIZE);
	[b, a, b, a].forEach((m, i) => write(partySlot(i + 2), m));
	write(candidate('gPlayerPartyCount').address, Uint8Array.of(6));
}

/** Loss setup, before the battle: the host's benched slots 1–5 start fainted. */
export function faintHostBench(read: Read, write: Write): void {
	for (let slot = 1; slot < 6; slot++) {
		const m = read(partySlot(slot), PARTY_MON_SIZE);
		if (m[0x20] | m[0x21]) write(partySlot(slot) + PARTY_HP, Uint8Array.of(0, 0));
	}
}

/** Each battle frame (identical on both windows): the given banks drop to 1 HP. */
export function weakenBanks(read: Read, write: Write, banks: readonly number[]): void {
	for (const bank of banks) {
		const at = candidate('gBattleMons').address + bank * BATTLE_MON_SIZE;
		const m = read(at, BATTLE_MON_SIZE);
		const hp = m[BATTLE_HP] | (m[BATTLE_HP + 1] << 8);
		if (m[0] | m[1] && hp > 1) write(at + BATTLE_HP, Uint8Array.of(1, 0));
	}
}

/** Lab only: keeps each bank's Pokémon at full HP (e.g. ?heal=0, so the host's lead can't faint). */
export function healBanks(read: Read, write: Write, banks: readonly number[]): void {
	for (const bank of banks) {
		const at = candidate('gBattleMons').address + bank * BATTLE_MON_SIZE;
		const m = read(at, BATTLE_MON_SIZE);
		const hp = m[BATTLE_HP] | (m[BATTLE_HP + 1] << 8);
		const max = m[BATTLE_HP + 4] | (m[BATTLE_HP + 5] << 8); // maxHP follows hp (CFRU BattlePokemon)
		if (m[0] | m[1] && hp > 0 && hp < max)
			write(at + BATTLE_HP, Uint8Array.of(max & 0xff, max >> 8));
	}
}
