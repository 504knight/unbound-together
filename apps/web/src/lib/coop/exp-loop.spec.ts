import { describe, expect, it } from 'vitest';
import { GET_EXP } from '../game/symbols';
import { expLoopAction, type ExpLoopState } from './exp-loop';

const guest = [3, 4, 5];
const amount = (slot: number, pass: 'participant' | 'expShare') =>
	slot * 10 + (pass === 'expShare' ? 1 : 0);
const at = (s: Partial<ExpLoopState>): ExpLoopState => ({
	tracker: GET_EXP.end,
	prevTracker: GET_EXP.prepareLoop,
	getter: 3,
	pass: 0,
	partner: true,
	...s
});

describe('expLoopAction', () => {
	it('keeps the loop going into the guest slots when the engine stops at slot 3', () => {
		expect(expLoopAction(at({}), guest, amount)).toEqual({ write: 'continue' });
		expect(expLoopAction(at({ pass: 1 }), guest, amount)).toEqual({ write: 'continue' });
	});

	it('replaces the amount on the frame a guest slot is calculated, in each pass', () => {
		const calc = { tracker: GET_EXP.setStats, prevTracker: GET_EXP.checkCurrentMonDeserving };
		expect(expLoopAction(at({ ...calc, getter: 4 }), guest, amount)).toEqual({
			write: 'amount',
			amount: 40
		});
		expect(expLoopAction(at({ ...calc, getter: 5, pass: 1 }), guest, amount)).toEqual({
			write: 'amount',
			amount: 51
		});
	});

	it('leaves the EXP left over after a level-up alone', () => {
		const leftover = { tracker: GET_EXP.setStats, prevTracker: GET_EXP.prepareLoop, getter: 4 };
		expect(expLoopAction(at(leftover), guest, amount)).toEqual({ write: 'none' });
	});

	it('does nothing for host slots, outside a partner battle, or after slot 5', () => {
		const calc = { tracker: GET_EXP.setStats, prevTracker: GET_EXP.checkCurrentMonDeserving };
		expect(expLoopAction(at({ ...calc, getter: 2 }), guest, amount)).toEqual({ write: 'none' });
		expect(expLoopAction(at({ partner: false }), guest, amount)).toEqual({ write: 'none' });
		expect(expLoopAction(at({ ...calc, getter: 4, partner: false }), guest, amount)).toEqual({
			write: 'none'
		});
		expect(expLoopAction(at({ getter: 6 }), guest, amount)).toEqual({ write: 'none' });
	});

	it('does nothing without guest Pokémon', () => {
		expect(expLoopAction(at({}), [], amount)).toEqual({ write: 'none' });
	});
});
