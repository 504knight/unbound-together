/**
 * Experiment E7 (Phase 4 spike 1): the guest's Pokémon in slots 3–5 earn EXP by the guest's own
 * rules, with memory writes only. The writes now live in lib/coop/battle-writes.ts (writes 1-3);
 * this file keeps the lab's helper. See docs/research/battle-spike.md, E7.
 */
import type { Read } from '#lib/game/checks.ts';

const EXPERIENCE_TABLES = 0x08253ae4; // 6 growth rates x 101 levels, u32 (vanilla FireRed)
const MON = { exp: 0x24, level: 0x54 } as const;
const u32 = (b: Uint8Array) => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;

/** Lab only: sets a mon's EXP one point below its next level (any growth rate that fits). */
export function primeLevelUp(read: Read, mon: Uint8Array): void {
	const v = new DataView(mon.buffer, mon.byteOffset);
	const level = mon[MON.level];
	const exp = v.getUint32(MON.exp, true);
	const exact: number[] = [];
	const fits: number[] = [];
	for (let rate = 0; rate < 6; rate++) {
		const row = EXPERIENCE_TABLES + rate * 101 * 4;
		const at = u32(read(row + level * 4, 4));
		const up = u32(read(row + (level + 1) * 4, 4));
		if (at === exp) exact.push(up);
		if (at <= exp && exp < up) fits.push(up);
	}
	// A trainer's Pokémon has exactly its level's EXP, which names the growth rate.
	const next = exact.length ? exact : fits;
	if (next.length) v.setUint32(MON.exp, Math.min(...next) - 1, true);
}

export { createExpWrites as createE7, readGuestRules } from '#lib/coop/battle-writes.ts';
