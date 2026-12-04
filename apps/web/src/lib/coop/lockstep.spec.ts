import { describe, expect, it } from 'vitest';
import { INPUT_DELAY, Lockstep } from './lockstep';

describe('Lockstep', () => {
	it('runs the first INPUT_DELAY frames with no input', () => {
		const ls = new Lockstep(100);
		for (let i = 0; i < INPUT_DELAY; i++) {
			expect(ls.inputsForCurrent()).toEqual({ local: 0, remote: 0 });
			ls.advance();
		}
		expect(ls.current).toBe(100 + INPUT_DELAY);
	});

	it('waits until both players have input for the frame', () => {
		const ls = new Lockstep(0);
		expect(ls.scheduleLocal(0x1)).toBe(INPUT_DELAY);
		for (let i = 0; i < INPUT_DELAY; i++) ls.advance();
		expect(ls.inputsForCurrent()).toBeNull();
		ls.addRemote(INPUT_DELAY, 0x40);
		expect(ls.inputsForCurrent()).toEqual({ local: 0x1, remote: 0x40 });
	});

	it('ignores an identical duplicate and rejects a conflicting one', () => {
		const ls = new Lockstep(0);
		ls.addRemote(INPUT_DELAY, 0x2);
		expect(() => ls.addRemote(INPUT_DELAY, 0x2)).not.toThrow();
		expect(() => ls.addRemote(INPUT_DELAY, 0x3)).toThrow(/conflict/);
	});

	it('refuses to advance without both inputs, and rejects input for a past frame', () => {
		const ls = new Lockstep(0);
		for (let i = 0; i < INPUT_DELAY; i++) ls.advance();
		expect(() => ls.advance()).toThrow(/missing/);
		expect(() => ls.addRemote(1, 0)).toThrow(/past/);
	});
});
