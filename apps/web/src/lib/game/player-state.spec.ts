import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import {
	readPlayerState,
	samePlayerState,
	stepFramesFrom,
	StepTimer,
	type PlayerState
} from './player-state';

const SAVE_BLOCK_1 = 0x202552c;

/** Fake bus: gSaveBlock1 → map 3.1, avatar on foot as event object 0 at (12, 9) facing 4. */
function overworld(saveBlockPtr = SAVE_BLOCK_1, action = 0): Read {
	const mem = new Map<number, number>();
	const put = (a: number, bytes: number[]) => bytes.forEach((b, i) => mem.set(a + i, b));
	put(0x3005008, [
		saveBlockPtr & 0xff,
		(saveBlockPtr >> 8) & 0xff,
		(saveBlockPtr >> 16) & 0xff,
		saveBlockPtr >>> 24
	]);
	put(SAVE_BLOCK_1 + 4, [3, 1]);
	put(0x2037078, [1, 0, 0, 0, 0, 0]); // flags = on foot, eventObjectId = 0
	put(0x2036e38 + 0x10, [12, 0, 9, 0]);
	put(0x2036e38 + 0x18, [0x44]); // facing 4 (low nibble), movement direction 4 (high)
	put(0x2036e38 + 0x1c, [action]); // movementActionId
	return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
}

const at: PlayerState = { mapGroup: 3, mapNum: 1, x: 12, y: 9, facing: 4, movement: 1 };

describe('readPlayerState', () => {
	it('reads map, tile, facing and avatar flags', () => {
		expect(readPlayerState(overworld())).toEqual({ ...at, stepFrames: 0 });
	});

	it('reads stepFrames from the movement action (walk 16, run 8, unknown 0)', () => {
		expect(readPlayerState(overworld(SAVE_BLOCK_1, 19))?.stepFrames).toBe(16);
		expect(readPlayerState(overworld(SAVE_BLOCK_1, 63))?.stepFrames).toBe(8);
		expect(readPlayerState(overworld(SAVE_BLOCK_1, 33))?.stepFrames).toBe(0);
	});

	it('is null when gSaveBlock1 does not point into EWRAM', () => {
		expect(readPlayerState(overworld(0))).toBeNull();
	});
});

describe('samePlayerState', () => {
	it('sees a change of sprite frame on the same tile', () => {
		const sprite = {
			tiles: 0x08ef3ec8,
			anims: 0x083a3470,
			images: 0x08ec0ff0,
			colors: new Uint8Array(32),
			width: 32,
			height: 32,
			hFlip: false
		};
		expect(samePlayerState({ ...at, sprite }, { ...at, sprite: { ...sprite } })).toBe(true);
		expect(
			samePlayerState({ ...at, sprite }, { ...at, sprite: { ...sprite, tiles: 0x08ef40c8 } })
		).toBe(false);
		expect(samePlayerState({ ...at, sprite }, { ...at, sprite: { ...sprite, hFlip: true } })).toBe(
			false
		);
		const recoloured = new Uint8Array(32);
		recoloured[2] = 1;
		expect(
			samePlayerState({ ...at, sprite }, { ...at, sprite: { ...sprite, colors: recoloured } })
		).toBe(false);
		expect(
			samePlayerState(
				{ ...at, sprite },
				{ ...at, sprite: { ...sprite, colors: new Uint8Array(32) } }
			)
		).toBe(true);
		expect(samePlayerState({ ...at, sprite }, at)).toBe(false);
	});

	it('is true only when every field matches', () => {
		expect(samePlayerState(at, { ...at })).toBe(true);
		expect(samePlayerState(null, null)).toBe(true);
		expect(samePlayerState(at, null)).toBe(false);
		for (const k of ['mapGroup', 'mapNum', 'x', 'y', 'facing', 'movement'] as const) {
			expect(samePlayerState(at, { ...at, [k]: at[k] + 1 })).toBe(false);
		}
	});
});

describe('StepTimer', () => {
	const ms = (frames: number) => (frames * 1000) / 60;

	it('keeps a speed the movement action gave', () => {
		expect(new StepTimer().stamp({ ...at, stepFrames: 8 }, 0)).toBe(8);
	});

	it('times steps it has no speed for: the gap between the last two tile changes', () => {
		const t = new StepTimer();
		expect(t.stamp({ ...at, x: 10, stepFrames: 0 }, 0)).toBe(0);
		expect(t.stamp({ ...at, x: 11, stepFrames: 0 }, 1000)).toBe(0);
		expect(t.stamp({ ...at, x: 12, stepFrames: 0 }, 1000 + ms(4) + 5)).toBe(4);
		expect(t.stamp({ ...at, x: 12, stepFrames: 0 }, 1100)).toBe(4); // no tile change: same speed
	});

	it('ignores a gap that included standing still', () => {
		const t = new StepTimer();
		t.stamp({ ...at, x: 10, stepFrames: 0 }, 0);
		t.stamp({ ...at, x: 11, stepFrames: 0 }, 100);
		t.stamp({ ...at, x: 12, stepFrames: 0 }, 100 + ms(8));
		expect(t.stamp({ ...at, x: 13, stepFrames: 0 }, 5000)).toBe(8);
	});
});

describe('stepFramesFrom', () => {
	it('keeps 1–64 and zeroes anything else from the partner', () => {
		expect([8, 16, 1, 64].map(stepFramesFrom)).toEqual([8, 16, 1, 64]);
		expect([0, 65, 1.5, -8, NaN, '8', undefined].map(stepFramesFrom)).toEqual([
			0, 0, 0, 0, 0, 0, 0
		]);
	});
});
