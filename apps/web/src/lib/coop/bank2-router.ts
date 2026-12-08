/**
 * Routes each command the engine sends bank 2 (the guest's battler) to the right controller.
 *
 * Between commands bank 2 is parked on FireRed's BattleControllerDummy, a bare `bx lr` that the
 * game itself parks every battler on before a battle. A command sent to a parked battler waits
 * (its gBattleControllerExecFlags bit stays set), so the router sees it at the frame boundary and
 * hands it on one frame later:
 *
 * - a forced replacement (CONTROLLER_CHOOSEPOKEMON with PARTY_MUST_CHOOSE_MON: after a faint,
 *   U-turn, Baton Pass, Eject Button, Emergency Exit...) goes to Unbound's partner controller with
 *   the guest's pick in gBattleStruct->switchoutIndex[0], which that controller honours (CFRU
 *   src/multi.c). The player controller's party menu would refuse the guest's Pokémon (E9 2c).
 * - everything else goes to the player controller, driven by the guest's keys.
 *
 * See docs/research/battle-spike.md, E9c, and ADR 0006 write 4.
 */

/** FireRed's BattleControllerDummy (nullsub_8, `bx lr`), Thumb address. */
export const BATTLE_CONTROLLER_DUMMY = 0x0802e311;
/** CONTROLLER_CHOOSEACTION. */
export const CHOOSE_ACTION = 0x12;
/** CONTROLLER_CHOOSEPOKEMON. */
export const CHOOSE_POKEMON = 0x16;
/** The low nibble of CHOOSEPOKEMON's case byte for a replacement that must be made. */
export const PARTY_MUST_CHOOSE_MON = 1;

export interface Bank2Frame {
	/** gBattlerControllerFuncs[2]. */
	controller: number;
	/** Bank 2's bit in gBattleControllerExecFlags: a command is waiting or running. */
	pending: boolean;
	/** gBattleBufferA[2][0]. */
	command: number;
	/** gBattleBufferA[2][1]: for CHOOSEPOKEMON, the party menu case. */
	caseId: number;
	/** gBattleOutcome is set. The session stops on this frame and nothing routes after it. */
	battleOver?: boolean;
}

export interface Bank2Context {
	/** Unbound's partner controller, idle (PlayerPartnerBufferRunCommand). */
	partnerIdle: number;
	/** The player controller, idle (PlayerBufferRunCommand). */
	player: number;
}

export interface Bank2Action {
	/** New value for gBattlerControllerFuncs[2]. */
	controller?: number;
	/** Value for gBattleStruct->switchoutIndex[0], written before the controller. */
	switchoutIndex?: number;
	/** A forced replacement is waiting for the guest's pick. */
	needsPick?: true;
}

/** One frame of routing. `pick`: the guest's chosen slot for a forced replacement, if any yet. */
export function routeBank2(f: Bank2Frame, ctx: Bank2Context, pick: number | null): Bank2Action {
	if (f.battleOver)
		return f.controller === BATTLE_CONTROLLER_DUMMY ? { controller: ctx.player } : {};
	const forced = f.command === CHOOSE_POKEMON && (f.caseId & 0x0f) === PARTY_MUST_CHOOSE_MON;
	const idleController = f.controller === ctx.player || f.controller === ctx.partnerIdle;
	if (idleController && !f.pending) return { controller: BATTLE_CONTROLLER_DUMMY };
	// Unbound puts bank 2 back on its partner controller as a command completes, sometimes in
	// the frame the next command arrives (Fight, then the move request): take that one back
	// before the partner's AI answers it. Only a forced replacement belongs to the partner.
	if (f.controller === ctx.partnerIdle && !forced) return { controller: ctx.player };
	if (f.controller !== BATTLE_CONTROLLER_DUMMY || !f.pending) return {};
	if (!forced) return { controller: ctx.player };
	if (pick === null) return { needsPick: true };
	return { controller: ctx.partnerIdle, switchoutIndex: pick };
}

/**
 * Whether routing has begun. The battle intro sends bank 0 and bank 2 out together, and a parked
 * bank 2 stalls it (E9c), so until bank 2's first action choice the ordinary hand-over
 * (giveBank2ToHuman) runs instead. `command`: gBattleBufferA[2][0] this frame.
 */
export function routingStarted(started: boolean, command: number): boolean {
	return started || command === CHOOSE_ACTION;
}
