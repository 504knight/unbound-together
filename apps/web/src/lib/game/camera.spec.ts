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
	movement: 1,
	stepFrames: 16
});
/** Two frames standing at (16, 17), offset 272: the anchor is learned. */
function learned(): CameraTracker {
	const cam = new CameraTracker();
	cam.at(bus(false, 272, 0), at(16, 17), 1);
	cam.at(bus(false, 272, 0), at(16, 17), 2);
	return cam;
}

describe('CameraTracker', () => {
	it("is the player's tile when the camera offset is at rest", () => {
		const cam = new CameraTracker();
		cam.at(bus(false, 272, -664 & 0xffff), at(16, 17), 1);
		expect(cam.at(bus(false, 272, -664 & 0xffff), at(16, 17), 2)).toEqual({ x: 16, y: 17 });
	});

	it('is half a tile east halfway through an eastward step', () => {
		// The tile is already the destination; the offset falls 16 px per tile east.
		expect(learned().at(bus(true, 264, 0), at(17, 17), 10)).toEqual({ x: 16.5, y: 17 });
		expect(learned().at(bus(true, 280, 0), at(15, 17), 10)).toEqual({ x: 15.5, y: 17 });
	});

	it("doesn't learn from a step's first frame: the tile has moved before the step flag is set", () => {
		const cam = learned();
		expect(cam.at(bus(false, 270, 0), at(17, 17), 3)).toEqual({ x: 16.125, y: 17 });
		expect(cam.at(bus(true, 268, 0), at(17, 17), 4)).toEqual({ x: 16.25, y: 17 });
	});

	it('a second read of the same frame does not learn the anchor', () => {
		const cam = learned();
		// Frame 3 is a step's first frame, read twice (the display outpaces the emulator).
		expect(cam.at(bus(false, 270, 0), at(17, 17), 3)).toEqual({ x: 16.125, y: 17 });
		expect(cam.at(bus(false, 270, 0), at(17, 17), 3)).toEqual({ x: 16.125, y: 17 });
		expect(cam.at(bus(true, 268, 0), at(17, 17), 4)).toEqual({ x: 16.25, y: 17 });
	});

	it('glides at the step speed while the camera is unknown (just crossed into a connected map)', () => {
		const cam = learned();
		const east = (x: number) => at(x, 5, 2);
		expect(cam.at(bus(true, 0, 0), east(5), 10)).toEqual({ x: 4 + 1 / 16, y: 5 });
		expect(cam.at(bus(true, 0, 0), east(5), 17)).toEqual({ x: 4.5, y: 5 });
		expect(cam.at(bus(true, 0, 0), east(5), 40)).toEqual({ x: 5, y: 5 });
	});

	it('falls back to the glide when the offset is more than a tile out (warp, cutscene camera)', () => {
		const cam = learned();
		expect(cam.at(bus(true, 200, 0), at(17, 17), 10)).toEqual({ x: 16 + 1 / 16, y: 17 });
	});

	it('is the tile itself when nothing better is known', () => {
		expect(new CameraTracker().at(bus(true, 0, 0), at(5, 5), 1)).toEqual({ x: 5, y: 5 });
	});
});
