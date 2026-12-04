import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import type { PlayerState } from './player-state';
import { CameraTracker } from './camera';

/** Fake bus: tileTransitionState and gSpriteCoordOffsetX/Y. */
function bus(moving: boolean, ox: number, oy: number): Read {
	const mem = new Map<number, number>();
	const put = (a: number, bytes: number[]) => bytes.forEach((b, i) => mem.set(a + i, b));
	put(0x2037078 + 3, [moving ? 1 : 0]);
	put(0x2021bc8, [ox & 0xff, (ox >> 8) & 0xff, oy & 0xff, (oy >> 8) & 0xff]);
	return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
}
const at = (x: number, y: number, mapNum = 1): PlayerState => ({
	mapGroup: 3,
	mapNum,
	x,
	y,
	facing: 4,
	movement: 1
});

describe('CameraTracker', () => {
	it("is the player's tile when the camera offset is at rest", () => {
		const cam = new CameraTracker();
		cam.at(bus(false, 272, -664 & 0xffff), at(16, 17));
		expect(cam.at(bus(false, 272, -664 & 0xffff), at(16, 17))).toEqual({ x: 16, y: 17 });
	});

	it('is half a tile east halfway through an eastward step', () => {
		const cam = new CameraTracker();
		cam.at(bus(false, 272, 0), at(16, 17));
		cam.at(bus(false, 272, 0), at(16, 17));
		// The tile is already the destination; the offset falls 16 px per tile east.
		expect(cam.at(bus(true, 264, 0), at(17, 17))).toEqual({ x: 16.5, y: 17 });
		expect(cam.at(bus(true, 280, 0), at(15, 17))).toEqual({ x: 15.5, y: 17 });
	});

	it('is null until it has seen the player at rest on this map', () => {
		const cam = new CameraTracker();
		expect(cam.at(bus(true, 264, 0), at(17, 17))).toBeNull();
		cam.at(bus(false, 272, 0), at(16, 17));
		cam.at(bus(false, 272, 0), at(16, 17));
		expect(cam.at(bus(true, 0, 0), at(5, 5, 2))).toBeNull();
	});

	it("doesn't learn from a step's first frame: the tile has moved before the step flag is set", () => {
		const cam = new CameraTracker();
		cam.at(bus(false, 272, 0), at(16, 17));
		cam.at(bus(false, 272, 0), at(16, 17));
		expect(cam.at(bus(false, 270, 0), at(17, 17))).toEqual({ x: 16.125, y: 17 });
		expect(cam.at(bus(true, 268, 0), at(17, 17))).toEqual({ x: 16.25, y: 17 });
	});

	it('is null when the offset is outside one tile (warp, cutscene camera)', () => {
		const cam = new CameraTracker();
		cam.at(bus(false, 272, 0), at(16, 17));
		cam.at(bus(false, 272, 0), at(16, 17));
		expect(cam.at(bus(true, 200, 0), at(17, 17))).toBeNull();
	});
});
