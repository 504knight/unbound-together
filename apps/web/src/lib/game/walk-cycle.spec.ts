import { describe, expect, it } from 'vitest';
import type { PartnerPose } from '../coop/step-player';
import type { Read } from './checks';
import type { SpriteRef } from './sprite-ref';
import { walkFrame } from './walk-cycle';

const ANIMS = 0x08300000;
const CMDS = 0x08310000;
const IMAGES = 0x08400000;
const FRAMES = 0x08500000;
const frameAddr = (f: number) => FRAMES + f * 0x200;
const END = 0xffff;
const JUMP = 0xfffe;

/** [image, frames, flip] cmds per animation, as measured for the player's sheet (ADR 0004). */
const face = (img: number, flip = false) => [[img, 16, flip], [END]];
const loop = (a: number, b: number, c: number, d: number, len: number[], flip = false) => [
	[a, len[0], flip],
	[b, len[1], flip],
	[c, len[2], flip],
	[d, len[3], flip],
	[JUMP]
];
const walk = [8, 8, 8, 8];
const run = [3, 5, 3, 5];
const PLAYER_TABLE: (number | boolean)[][][] = [
	face(0),
	face(1),
	face(2),
	face(2, true),
	loop(3, 0, 4, 0, walk),
	loop(5, 1, 6, 1, walk),
	loop(7, 2, 8, 2, walk),
	loop(7, 2, 8, 2, walk, true),
	...Array.from({ length: 12 }, () => face(0)),
	loop(9, 10, 9, 11, run),
	loop(12, 13, 12, 14, run),
	loop(15, 16, 15, 17, run),
	loop(15, 16, 15, 17, run, true)
];

function rom(table = PLAYER_TABLE): Read {
	const mem = new Map<number, number>();
	const put = (a: number, bytes: number[]) => bytes.forEach((b, i) => mem.set(a + i, b));
	const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
	table.forEach((cmds, a) => {
		put(ANIMS + a * 4, u32(CMDS + a * 0x40));
		cmds.forEach(([img, len = 0, flip = false], k) =>
			put(
				CMDS + a * 0x40 + k * 4,
				u32((img as number) | ((len as number) << 16) | (flip ? 1 << 22 : 0))
			)
		);
	});
	for (let f = 0; f < 18; f++) put(IMAGES + f * 8, [...u32(frameAddr(f)), 0x00, 0x02, 0, 0]);
	return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
}

const ref: SpriteRef = {
	tiles: frameAddr(0),
	anims: ANIMS,
	images: IMAGES,
	colors: new Uint8Array(32),
	width: 32,
	height: 32,
	hFlip: false
};
const standing: PartnerPose = {
	x: 10,
	y: 9,
	mapGroup: 3,
	mapNum: 1,
	facing: 1,
	stepProgress: null,
	stepFrames: 0,
	stepParity: 0,
	movement: 0x01
};
const stepping = (facing: number, stepProgress: number, more: Partial<PartnerPose> = {}) => ({
	...standing,
	facing,
	stepProgress,
	stepFrames: 16,
	...more
});

describe('walkFrame', () => {
	it('standing shows the face frame for the facing', () => {
		expect(walkFrame(rom(), ref, { ...standing, facing: 2 })).toEqual({
			tiles: frameAddr(1),
			hFlip: false
		});
	});

	it("mid-step shows the go animation's frame for that point in the step", () => {
		// West, first step after standing: the game starts on the loop's second half (8, 2).
		expect(walkFrame(rom(), ref, stepping(3, 0.25))?.tiles).toBe(frameAddr(8));
		expect(walkFrame(rom(), ref, stepping(3, 0.75))?.tiles).toBe(frameAddr(2));
		// The next step back to back plays the first half (7, 2).
		expect(walkFrame(rom(), ref, stepping(3, 0.25, { stepParity: 1 }))?.tiles).toBe(frameAddr(7));
	});

	it('running uses the run animation, 3 + 5 frames a step', () => {
		const running = { movement: 0x81, stepFrames: 8 };
		expect(walkFrame(rom(), ref, stepping(1, 0, running))?.tiles).toBe(frameAddr(9));
		expect(walkFrame(rom(), ref, stepping(1, 0.5, running))?.tiles).toBe(frameAddr(11));
	});

	it('east uses the flipped west frames', () => {
		expect(walkFrame(rom(), ref, stepping(4, 0.25))).toEqual({
			tiles: frameAddr(8),
			hFlip: true
		});
	});

	it("is null for bikes and surfing, bad pointers, or a table that isn't the player's", () => {
		expect(walkFrame(rom(), ref, stepping(1, 0.5, { movement: 0x02, stepFrames: 4 }))).toBeNull();
		expect(walkFrame(rom(), { ...ref, anims: 0x02000000 }, stepping(1, 0.5))).toBeNull();
		expect(walkFrame(rom(), { ...ref, images: 0x09fffff8 }, stepping(1, 0.5))).toBeNull();
		const other = PLAYER_TABLE.map((a, i) => (i === 4 ? loop(3, 0, 4, 0, [8, 8, 8, 9]) : a));
		expect(walkFrame(rom(other), ref, stepping(1, 0.5))).toBeNull();
		expect(walkFrame(rom(), ref, { ...standing, facing: 0 })).toBeNull();
	});
});
