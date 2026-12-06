/**
 * Experiment E10 (Phase 4 spike 5): show the guest's name for the battle partner with RAM writes
 * only, never the save block. Dev lab only. See docs/research/battle-spike.md, E10.
 *
 * CFRU's default VAR_PARTNER (0x5011) is NOT the partner var in Unbound: there 0x5011 is the story
 * var (address-verification.md, gExpandedVars). Where Unbound keeps its partner is unknown.
 */
import type { Read, Write } from '#lib/game/checks.ts';
const DISPLAYED = 0x202298c;
const DISPLAYED_LENGTH = 0x100;
const EOS = 0xff;

/** ASCII letters, digits and spaces to the game's charset (lab only). */
export function encodeName(s: string): number[] {
	return [...s].map((c) => {
		if (c >= 'A' && c <= 'Z') return 0xbb + c.charCodeAt(0) - 65;
		if (c >= 'a' && c <= 'z') return 0xd5 + c.charCodeAt(0) - 97;
		if (c >= '0' && c <= '9') return 0xa1 + c.charCodeAt(0) - 48;
		return 0x00; // space
	});
}

const SAVE_BLOCK1_PTR = 0x3005008;
const RIVAL_NAME = 0x3a4c; // FireRed SaveBlock1.rivalName

const untilEos = (b: Uint8Array) => {
	const a = Array.from(b);
	const end = a.indexOf(EOS);
	return end < 0 ? a : a.slice(0, end);
};

/**
 * The name the game printed for the partner in the one battle seen: the host's rival name
 * ("Rival B"). Other partners may print another name.
 */
export function partnerNames(read: Read): number[][] {
	const sb1 = new DataView(read(SAVE_BLOCK1_PTR, 4).buffer).getUint32(0, true);
	return [untilEos(read(sb1 + RIVAL_NAME, 8))].filter((n) => n.length > 0);
}

const isLetter = (c: number | undefined) => c !== undefined && c >= 0xa1 && c <= 0xee;

/** Rewrites each whole-word copy of `from` in gDisplayedStringBattle; returns how many. */
export function patchDisplayedName(read: Read, write: Write, from: number[], to: number[]): number {
	if (!from.length) return 0;
	let s = Array.from(read(DISPLAYED, DISPLAYED_LENGTH));
	let count = 0;
	for (let i = 0; i + from.length <= s.length && s[i] !== EOS; i++) {
		if (!from.every((c, k) => s[i + k] === c)) continue;
		if (isLetter(s[i - 1]) || isLetter(s[i + from.length])) continue;
		s = [...s.slice(0, i), ...to, ...s.slice(i + from.length)].slice(0, DISPLAYED_LENGTH);
		i += to.length - 1;
		count++;
	}
	if (count) write(DISPLAYED, Uint8Array.from(s));
	return count;
}
