import { describe, expect, it } from 'vitest';
import type { PlayerState } from '../game/player-state';
import { PLAYBACK_DELAY_MS as D, StepPlayer } from './step-player';

const ms = (frames: number) => (frames * 1000) / 60;
const at = (x: number, more: Partial<PlayerState> = {}): PlayerState => ({
	mapGroup: 3,
	mapNum: 1,
	x,
	y: 9,
	facing: 4,
	movement: 1,
	stepFrames: 16,
	...more
});

describe('StepPlayer', () => {
	it('is null before anything is pushed', () => {
		expect(new StepPlayer().at(0)).toBeNull();
	});

	it('plays a step at its own speed however late the update arrives', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11), 30);
		expect(p.at(30 + D)!.x).toBe(10);
		expect(p.at(30 + D + ms(8))!.x).toBeCloseTo(10.5);
		expect(p.at(30 + D + ms(8))!.stepProgress).toBeCloseTo(0.5);
		expect(p.at(30 + D + ms(16))).toMatchObject({ x: 11, stepProgress: null });
	});

	it('a run step is twice as fast as a walk step', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11, { stepFrames: 8 }), 0);
		expect(p.at(D + ms(4))!.x).toBeCloseTo(10.5);
		expect(p.at(D + ms(8))!.x).toBe(11);
	});

	it('each queued step keeps its own speed, back to back', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11), 0);
		p.push(at(12, { stepFrames: 8 }), ms(16) - 10); // started running as the walk step ended
		const secondStart = D + ms(16);
		expect(p.at(secondStart - 1)!.x).toBeLessThan(11);
		expect(p.at(secondStart + ms(4))!.x).toBeCloseTo(11.5);
		expect(p.at(secondStart + ms(4))!.stepFrames).toBe(8);
		expect(p.at(secondStart + ms(8))!.x).toBe(12);
	});

	it('keeps walking without a pause when the next step is later than the one before', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11), 0); // network delay 0
		p.push(at(12), ms(16) + 90); // the same step 90 ms later: still inside the buffer
		const end1 = D + ms(16);
		expect(p.at(end1 + 1)!.stepProgress).not.toBeNull();
		expect(p.at(end1 + ms(8))!.x).toBeGreaterThan(11.4); // eased a little: the buffer ran low
	});

	it('alternates feet on back-to-back steps and starts again after standing', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11), 0);
		p.push(at(12), 10);
		expect(p.at(D + ms(8))!.stepParity).toBe(0);
		expect(p.at(D + ms(24))!.stepParity).toBe(1);
		p.push(at(13), 5000);
		expect(p.at(5000 + D + ms(8))!.stepParity).toBe(0);
	});

	it('catches up after a burst without snapping', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		for (const x of [11, 12, 13]) p.push(at(x), 0);
		let x = 10;
		for (let t = D; t < D + 3 * ms(16); t += 4) {
			const next = p.at(t)!.x;
			expect(next - x).toBeLessThan(0.25);
			x = next;
		}
		expect(x).toBe(13);
	});

	it('snaps when too far behind, on a jump, or on a map change', () => {
		const behind = new StepPlayer();
		behind.push(at(10), 0);
		for (const x of [11, 12, 13, 14, 15]) behind.push(at(x), 0);
		expect(behind.at(1)).toMatchObject({ x: 15, stepProgress: null });

		const jump = new StepPlayer();
		jump.push(at(10), 0);
		jump.push(at(15), 0);
		expect(jump.at(1)).toMatchObject({ x: 15, stepProgress: null });

		const diagonal = new StepPlayer();
		diagonal.push(at(10), 0);
		diagonal.push(at(11, { y: 10 }), 0);
		expect(diagonal.at(1)).toMatchObject({ x: 11, y: 10, stepProgress: null });

		const warp = new StepPlayer();
		warp.push(at(10), 0);
		warp.push(at(11, { mapNum: 2 }), 0);
		expect(warp.at(1)).toMatchObject({ x: 11, mapNum: 2, stepProgress: null });
	});

	it('turns on the spot at once', () => {
		const p = new StepPlayer();
		p.push(at(10, { facing: 1 }), 0);
		p.push(at(10, { facing: 4 }), 50);
		expect(p.at(50)).toMatchObject({ x: 10, facing: 4, stepProgress: null });
	});

	it('faces the way of the step being played, then the latest way', () => {
		const p = new StepPlayer();
		p.push(at(10, { facing: 4 }), 0);
		p.push(at(11, { facing: 4 }), 0);
		p.push(at(11, { facing: 1 }), 20); // turned south after arriving
		expect(p.at(D + ms(8))!.facing).toBe(4);
		expect(p.at(D + ms(16))!.facing).toBe(1);
	});

	it('a burst after a finished step catches up instead of snapping', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(11), 0);
		expect(p.at(D + ms(16) + 10)!.x).toBe(11); // that step is over
		for (const x of [12, 13, 14, 15]) p.push(at(x), 2000);
		expect(p.at(2001)).toMatchObject({ x: 11 });
		expect(p.at(2000 + D + ms(8))!.x).toBeGreaterThan(11);
		expect(p.at(2000 + D + 4 * ms(16))!.x).toBe(15);
	});

	it('splits a straight jump of a few tiles into steps (a fast bike between updates)', () => {
		const p = new StepPlayer();
		p.push(at(10), 0);
		p.push(at(12, { stepFrames: 4 }), 0);
		// The first tile was passed a step before the update: it plays a step earlier.
		expect(p.at(D)!.x).toBeCloseTo(11);
		expect(p.at(D + ms(2))!.x).toBeCloseTo(11.5);
		expect(p.at(D + ms(4))!.x).toBe(12);
	});

	it('slows slightly instead of halting when the sender runs a little slow', () => {
		const every = ms(16) * 1.03; // the sender's steps arrive 3% further apart than 16 frames
		const q = new StepPlayer();
		q.push(at(0), 0);
		let next = 1;
		for (let t = 0; t < 60 * every; t += 4) {
			while (next <= 60 && next * every <= t) {
				q.push(at(next), next * every);
				next++;
			}
			const pose = q.at(t)!;
			if (t > every + D) expect(pose.stepProgress).not.toBeNull();
		}
	});
});
