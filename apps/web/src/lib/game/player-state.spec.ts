import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import { readPlayerState, samePlayerState, type PlayerState } from './player-state';

const SAVE_BLOCK_1 = 0x202552c;

/** Fake bus: gSaveBlock1 → map 3.1, avatar on foot as event object 0 at (12, 9) facing 4. */
function overworld(saveBlockPtr = SAVE_BLOCK_1): Read {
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
	return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
}

const at: PlayerState = { mapGroup: 3, mapNum: 1, x: 12, y: 9, facing: 4, movement: 1 };

describe('readPlayerState', () => {
	it('reads map, tile, facing and avatar flags', () => {
		expect(readPlayerState(overworld())).toEqual(at);
	});

	it('is null when gSaveBlock1 does not point into EWRAM', () => {
		expect(readPlayerState(overworld(0))).toBeNull();
	});
});

describe('samePlayerState', () => {
	it('sees a change of sprite frame on the same tile', () => {
		const sprite = {
			tiles: 0x08ef3ec8,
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
