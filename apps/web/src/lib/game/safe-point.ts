/**
 * Whether the game is idle in the overworld, so shared progress can be written without a
 * script, menu, battle or save in flight overwriting it (technical-feasibility §5).
 * gMain.callback2 is CB2_Overworld and no script holds the player (ScriptContext2).
 * Candidates until docs/research/address-verification.md records the probe checks.
 */
import type { Read } from './checks';
import { decodeMain } from './main-struct';
import { candidate, codeAnchor } from './symbols';

export function isSafePoint(read: Read): boolean {
	const main = decodeMain(read(candidate('gMain').address, 0x2a));
	if (main.callback2 !== codeAnchor('CB2_Overworld')) return false;
	return read(candidate('sScriptContext2Enabled').address, 1)[0] === 0;
}
