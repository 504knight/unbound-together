import { describe, expect, it } from 'vitest';
import {
	CATCH_UP_MAX,
	TurnLockstep,
	framesThisTick,
	ownerOf,
	packKeys,
	unpackKeys
} from './turn-lockstep';

describe('turn lockstep', () => {
	it('ownerOf follows the routing rule', () => {
		expect(ownerOf(0x4)).toBe('guest');
		for (const exec of [0x5, 0x1, 0x0, 0x7]) expect(ownerOf(exec)).toBe('host');
	});

	it('the owner plays at once and its words are batched', () => {
		const ls = new TurnLockstep('host', 0);
		expect(ls.playLocal(1)).toBe(1);
		ls.advance();
		ls.playLocal(2);
		ls.advance();
		expect(ls.takeOutgoing()).toEqual({ firstFrame: 0, words: [1, 2] });
		expect(ls.takeOutgoing()).toBeNull();
	});

	it('a hand-off: the batch after a gap starts at the new frame', () => {
		const ls = new TurnLockstep('host', 0);
		ls.playLocal(1);
		ls.advance();
		ls.playLocal(2);
		ls.advance();
		ls.addRemote(2, [5, 6]);
		expect(ls.remoteWord()).toBe(5);
		ls.advance();
		expect(ls.remoteWord()).toBe(6);
		ls.advance();
		ls.playLocal(3);
		ls.advance();
		expect(ls.takeOutgoing()).toEqual({ firstFrame: 0, words: [1, 2] });
		expect(ls.takeOutgoing()).toEqual({ firstFrame: 4, words: [3] });
		expect(ls.takeOutgoing()).toBeNull();
	});

	it('the non-owner waits, then replays', () => {
		const ls = new TurnLockstep('guest', 0);
		expect(ls.remoteWord()).toBeNull();
		ls.addRemote(0, [7]);
		expect(ls.remoteWord()).toBe(7);
	});

	it('rejects overlap, going backwards, and over-long batches', () => {
		const ls = new TurnLockstep('guest', 0);
		ls.addRemote(0, [1, 2]);
		expect(() => ls.addRemote(1, [3])).toThrow();
		expect(() => ls.addRemote(700, Array(601).fill(0))).toThrow();
		expect(() => ls.addRemote(800, [1 << 19])).toThrow();
		expect(() => ls.addRemote(900, [])).toThrow();
	});

	it('a partner who sends keys for a frame I played is caught', () => {
		const ls = new TurnLockstep('host', 0);
		ls.playLocal(1);
		ls.advance();
		expect(() => ls.addRemote(0, [1])).toThrow(/frame 0/);
	});

	it('a partner who skipped a frame it owned is caught', () => {
		const ls = new TurnLockstep('guest', 3);
		ls.addRemote(5, [1]);
		expect(() => ls.remoteWord()).toThrow(/skipped frame 3/);
	});

	it('a partner word for a frame I now own is caught', () => {
		const ls = new TurnLockstep('host', 0);
		ls.addRemote(0, [1]);
		expect(() => ls.playLocal(2)).toThrow(/frame 0/);
	});

	it("the pick bits travel only in the guest's own frames", () => {
		expect(unpackKeys(packKeys(0x1, 4))).toEqual({ keys: 0x1, pick: 4 });
		expect(unpackKeys(packKeys(0x2, null))).toEqual({ keys: 0x2, pick: null });
		expect(() => packKeys(0, 6)).toThrow(RangeError);
		const guest = new TurnLockstep('guest', 0);
		expect(() => guest.addRemote(0, [packKeys(0x1, 4)])).toThrow(/pick/);
		const host = new TurnLockstep('host', 0);
		host.addRemote(0, [packKeys(0x1, 4)]);
		expect(host.remoteWord()).toBe(packKeys(0x1, 4));
	});

	it('catch-up runs at most CATCH_UP_MAX frames per tick', () => {
		expect(framesThisTick(0)).toBe(1);
		expect(framesThisTick(2)).toBe(2);
		expect(framesThisTick(50)).toBe(CATCH_UP_MAX);
		expect(CATCH_UP_MAX).toBe(4);
	});

	it('backlog counts received frames not yet run', () => {
		const ls = new TurnLockstep('guest', 0);
		ls.addRemote(0, [1, 2, 3]);
		expect(ls.backlog).toBe(3);
		ls.remoteWord();
		ls.advance();
		expect(ls.backlog).toBe(2);
	});

	it('nextRemote: the first partner frame not received yet, never behind my own frame', () => {
		const ls = new TurnLockstep('host', 0);
		expect(ls.nextRemote).toBe(0);
		ls.addRemote(0, [1, 2, 3]);
		expect(ls.nextRemote).toBe(3);
		ls.remoteWord();
		ls.advance();
		ls.remoteWord();
		ls.advance();
		ls.remoteWord();
		ls.advance();
		ls.playLocal(0);
		ls.advance();
		expect(ls.nextRemote).toBe(4);
	});
});
