/**
 * Experiment E9c: route every command for bank 2 through a parked controller, so forced
 * replacements (faint, U-turn, Eject Button...) take the guest's pick. Dev lab only.
 * See docs/research/battle-spike.md, E9c.
 */
import { routeBank2, routingStarted } from '#lib/coop/bank2-router.ts';
import {
	pickByte,
	replacementOptions,
	SWITCHOUT_INDEX,
	type GuestSlot
} from '#lib/coop/replacement.ts';
import { UNBOUND_PARTNER_IDLE } from '#lib/coop/tag-battle.ts';
import type { Read, Write } from '#lib/game/checks.ts';
import { PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import { candidate, codeAnchor } from '#lib/game/symbols.ts';

const BATTLE_BUFFER_A = 0x2022bc4; // 0x200 per bank
const EXEC_FLAGS = 0x2023bc8;
const BATTLER_PARTY_INDEXES = 0x2023bce;
const u16 = (b: Uint8Array, at = 0) => b[at] | (b[at + 1] << 8);
const u32 = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset).getUint32(0, true);

/** `picks`: the guest's choice for each forced replacement in turn; past the list, the first option. */
export function createE9c(read: Read, write: Write, picks: readonly number[]) {
	const log: string[] = [];
	const ctx = { partnerIdle: UNBOUND_PARTNER_IDLE, player: codeAnchor('PlayerBufferRunCommand') };
	const funcs = candidate('gBattlerControllerFuncs').address + 8;
	let forced = 0;
	let routed = 0;
	let started = false;

	/** Returns whether routing has started; before that, the caller runs the ordinary hand-over. */
	function step(frame: number): boolean {
		const buf = read(BATTLE_BUFFER_A + 2 * 0x200, 2);
		if (!started && routingStarted(started, buf[0]))
			log.push(`f${frame}: routing starts (first action choice)`);
		started = routingStarted(started, buf[0]);
		if (!started) return false;
		const f = {
			controller: u32(read(funcs, 4)),
			pending: (read(EXEC_FLAGS, 1)[0] & 0x4) !== 0,
			command: buf[0],
			caseId: buf[1],
			battleOver: read(candidate('gBattleOutcome').address, 1)[0] !== 0
		};
		let pick: number | null = null;
		if (f.command === 0x16 && (f.caseId & 0x0f) === 1) {
			const active = u16(read(BATTLER_PARTY_INDEXES + 4, 2));
			const party = candidate('gPlayerParty').address;
			const slots: GuestSlot[] = [3, 4, 5].map((slot) => {
				const m = read(party + slot * PARTY_MON_SIZE, PARTY_MON_SIZE);
				const species = u16(m, 0x20);
				return species ? { species, hp: u16(m, 0x56) } : null;
			});
			const options = replacementOptions(slots, active);
			pick = options.length ? pickByte(picks[forced] ?? options[0], options) : null;
		}
		const a = routeBank2(f, ctx, pick);
		if (a.switchoutIndex !== undefined) {
			const bs = u32(read(candidate('gBattleStruct').address, 4));
			write(bs + SWITCHOUT_INDEX, Uint8Array.of(a.switchoutIndex));
			forced++;
			log.push(
				`f${frame}: forced replacement (case 0x${f.caseId.toString(16)}): guest pick slot ${a.switchoutIndex}`
			);
		}
		if (a.controller !== undefined) {
			write(
				funcs,
				Uint8Array.of(a.controller, a.controller >>> 8, a.controller >>> 16, a.controller >>> 24)
			);
			if (a.controller === ctx.player) {
				routed++;
				if (f.command === 0x16)
					log.push(
						`f${frame}: voluntary switch menu (case 0x${f.caseId.toString(16)}) to the guest`
					);
			}
		}
		if (a.needsPick) log.push(`f${frame}: forced replacement waiting for a pick`);
		return true;
	}

	return { step, log, stats: () => ({ forced, routedToPlayer: routed }) };
}
