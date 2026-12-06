/**
 * Memory-only operations that turn the host's trainer battle into a co-op tag battle.
 * Each one reads a BattleSnapshot and writes through `write`, so the same code runs on
 * the emulator and on fake buses in tests. Timing comes from the start-of-battle trace
 * (docs/research/battle-spike.md).
 */
import type { BattleSnapshot } from '../game/battle-state';
import type { CheckResult, Read } from '../game/checks';
import { PARTY_MON_SIZE } from '../game/pokemon';
import { candidate, codeAnchor } from '../game/symbols';

import type { Write } from '../game/checks';
export type { Write };

/** BATTLE_TYPE_DOUBLE | BATTLE_TYPE_INGAME_PARTNER (CFRU include/constants/battle.h). */
export const TAG_BITS = 0x400001;
const BATTLE_TYPE_TRAINER = 0x8;
/** gBattleExecBuffer has one "command pending" bit per battler. */
const BANK2_EXEC_BIT = 1 << 2;

const le32 = (n: number) => new Uint8Array(new Uint32Array([n >>> 0]).buffer);

/** Clears stale flags from the last battle, so the game's next trainer setup is unambiguous. */
export function armTagConversion(write: Write): void {
	write(candidate('gBattleTypeFlags').address, le32(0));
}

/** Once the game has set up a trainer battle (before the battle loop), add the tag bits. */
export function tryConvertToTag(s: BattleSnapshot, write: Write): boolean {
	const settingUp =
		(s.battleTypeFlags & BATTLE_TYPE_TRAINER) !== 0 &&
		(s.battleTypeFlags & TAG_BITS) !== TAG_BITS &&
		s.callback2 !== codeAnchor('BattleMainCB2');
	if (!settingUp) return false;
	write(candidate('gBattleTypeFlags').address, le32(s.battleTypeFlags | TAG_BITS));
	return true;
}

/** Puts 1–3 guest Pokémon into gPlayerParty[3..5]; unused partner slots are zeroed. */
export function injectGuestMons(write: Write, mons: readonly Uint8Array[]): void {
	if (mons.length < 1 || mons.length > 3)
		throw new RangeError(`A guest brings 1 to 3 Pokémon, got ${mons.length}`);
	const block = new Uint8Array(3 * PARTY_MON_SIZE);
	mons.forEach((m, i) => {
		if (m.length !== PARTY_MON_SIZE)
			throw new RangeError(`A party slot is 100 bytes, got ${m.length}`);
		block.set(m, i * PARTY_MON_SIZE);
	});
	write(candidate('gPlayerParty').address + 3 * PARTY_MON_SIZE, block);
}

/**
 * Idle pointer of Unbound's AI partner controller (PlayerPartnerBufferRunCommand), observed
 * in gBattlerControllerFuncs[2] during the solo tag experiment. Not in CFRU's BPRE.ld.
 */
export const UNBOUND_PARTNER_IDLE = 0x089fb8ed;

/**
 * Swaps bank 2 from the AI partner controller to the player controller, but only while
 * it sits idle in the partner controller with no command pending. Call it every battle
 * frame: the game puts bank 2 back on the partner controller after many commands
 * (28 times in a 3-turn battle), always while idle, so re-applying keeps the AI out.
 */
export function giveBank2ToHuman(s: BattleSnapshot, write: Write, partnerIdle: number): boolean {
	if (s.controllers[2] !== partnerIdle || (s.execBuffer & BANK2_EXEC_BIT) !== 0) return false;
	write(
		candidate('gBattlerControllerFuncs').address + 8,
		le32(codeAnchor('PlayerBufferRunCommand'))
	);
	return true;
}

/**
 * Puts bank 2 back on the AI partner controller, the reverse of giveBank2ToHuman, while it sits
 * idle in the player controller. Used while the guest's fainted Pokémon awaits its replacement
 * (lib/coop/replacement.ts).
 */
export function returnBank2ToPartner(
	s: BattleSnapshot,
	write: Write,
	partnerIdle: number
): boolean {
	const player = codeAnchor('PlayerBufferRunCommand');
	if (s.controllers[2] !== player || (s.execBuffer & BANK2_EXEC_BIT) !== 0) return false;
	write(candidate('gBattlerControllerFuncs').address + 8, le32(partnerIdle));
	return true;
}

export function readSlots(read: Read, first: number, count: number): Uint8Array[] {
	const base = candidate('gPlayerParty').address;
	return Array.from({ length: count }, (_, i) =>
		read(base + (first + i) * PARTY_MON_SIZE, PARTY_MON_SIZE)
	);
}

/** Evidence that injection worked: the battler on the guest's side is the guest's lead. */
export function checkGuestFighting(s: BattleSnapshot, guestSlot3Species: number): CheckResult {
	return {
		symbol: 'gBattleMons',
		check: `bank 2 is the guest's first Pokémon (species ${guestSlot3Species})`,
		fixture: `frame ${s.frame}`,
		observed: `species ${s.battleMonSpecies[2]}`,
		pass: s.battleMonSpecies[2] === guestSlot3Species
	};
}
