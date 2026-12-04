import { describe, expect, it } from 'vitest';
import type { PlayerState } from '../game/player-state';
import {
	interpolate,
	partnerScreenPos,
	PLAYER_ANCHOR,
	PresencePublisher,
	PUBLISH_MIN_MS
} from './presence';

const at = (x: number, y = 9, over: Partial<PlayerState> = {}): PlayerState => ({
	mapGroup: 3,
	mapNum: 1,
	x,
	y,
	facing: 4,
	movement: 1,
	...over
});

describe('PresencePublisher', () => {
	it('sends on change only, at most once per PUBLISH_MIN_MS, latest wins', () => {
		let clock = 0;
		const sent: number[] = [];
		const p = new PresencePublisher(
			(s) => sent.push(s.x),
			() => clock
		);
		p.offer(at(1), 0);
		p.offer(at(1), 1);
		expect(sent).toEqual([1]);
		clock = 10;
		p.offer(at(2), 2);
		clock = 30;
		p.offer(at(3), 3);
		clock = 50;
		p.offer(at(4), 4);
		expect(sent).toEqual([1]);
		clock = PUBLISH_MIN_MS;
		p.offer(at(4), 5);
		expect(sent).toEqual([1, 4]);
		p.offer(null, 6);
		expect(sent).toEqual([1, 4]);
	});

	it('resends the current state after reset (a partner joined)', () => {
		const sent: number[] = [];
		const p = new PresencePublisher(
			(s) => sent.push(s.x),
			() => 1000
		);
		p.offer(at(1), 0);
		p.reset();
		p.offer(at(1), 1);
		expect(sent).toEqual([1, 1]);
	});
});

describe('interpolate', () => {
	it('is halfway at stepMs/2 and clamps at the target', () => {
		const prev = { state: at(10), atMs: 0 };
		const cur = { state: at(11), atMs: 1000 };
		expect(interpolate(prev, cur, 1000 + 100, 200)).toEqual({ x: 10.5, y: 9 });
		expect(interpolate(prev, cur, 5000, 200)).toEqual({ x: 11, y: 9 });
		expect(interpolate(null, cur, 1000)).toEqual({ x: 11, y: 9 });
	});

	it('jumps when the partner warped (another map or more than one tile)', () => {
		const cur = { state: at(30), atMs: 0 };
		expect(interpolate({ state: at(10), atMs: 0 }, cur, 10)).toEqual({ x: 30, y: 9 });
		expect(interpolate({ state: at(29, 9, { mapNum: 2 }), atMs: 0 }, cur, 10)).toEqual({
			x: 30,
			y: 9
		});
	});
});

describe('partnerScreenPos', () => {
	it('places the partner 16 px per tile from the player anchor on the same map', () => {
		expect(partnerScreenPos(at(10), { ...at(12, 8) })).toEqual({
			x: PLAYER_ANCHOR.x + 32,
			y: PLAYER_ANCHOR.y - 16
		});
	});

	it('is null when the partner is on another map', () => {
		expect(partnerScreenPos(at(10), at(10, 9, { mapNum: 2 }))).toBeNull();
	});
});
