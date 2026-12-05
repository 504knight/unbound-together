import { GET_EXP } from '../game/symbols';

/**
 * The EXP award's fields read at a frame boundary (docs/research/guest-exp.md). Under
 * BATTLE_TYPE_INGAME_PARTNER the engine stops after slot 2; these decisions extend it to the
 * guest's slots and give them the guest's own amounts.
 */
export interface ExpLoopState {
	/** gBattleScripting.expStateTracker this frame and the frame before. */
	tracker: number;
	prevTracker: number;
	/** gBattleStruct->expGetterMonId. */
	getter: number;
	/** gBattleStruct->expValue: 0 participants pass, 1 Exp. Share pass. */
	pass: number;
	/** gBattleTypeFlags has BATTLE_TYPE_INGAME_PARTNER. */
	partner: boolean;
}

export type ExpLoopAction =
	| { write: 'none' }
	/** Set expStateTracker to GET_EXP.checkCurrentMonDeserving. */
	| { write: 'continue' }
	/** Set gBattleMoveDamage to `amount`. */
	| { write: 'amount'; amount: number };

const PARTNER_FIRST_SLOT = 3;

export function expLoopAction(
	s: ExpLoopState,
	guestSlots: readonly number[],
	amount: (slot: number, pass: 'participant' | 'expShare') => number
): ExpLoopAction {
	if (!s.partner || guestSlots.length === 0) return { write: 'none' };
	// PrepareLoop moves past slot 2 and ends the pass in one call, so the boundary shows End at 3.
	if (s.tracker === GET_EXP.end && s.getter === PARTNER_FIRST_SLOT) return { write: 'continue' };
	// A fresh calculation goes from CheckCurrentMonDeserving to SetStats in one call; EXP left
	// over after a level-up comes back to SetStats from PrepareLoop and is left alone.
	if (
		s.tracker === GET_EXP.setStats &&
		s.prevTracker === GET_EXP.checkCurrentMonDeserving &&
		guestSlots.includes(s.getter)
	)
		return { write: 'amount', amount: amount(s.getter, s.pass === 0 ? 'participant' : 'expShare') };
	return { write: 'none' };
}
