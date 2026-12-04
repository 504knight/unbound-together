import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import { MAX_LAGGED_READS, SpriteReader, validSpriteRef, type SpriteRef } from './sprite-ref';

const AVATAR = 0x2037078;
const EVENT_OBJECTS = 0x2036e38;
const SPRITES = 0x202063c;
const ANIMS = 0x08300000;
const ANIM_CMDS = 0x08300100;
const IMAGES = 0x08400000;
const FRAMES = 0x08500000;
const PAL_TABLE = 0x8eb9e9c;
const PAL_A = 0x08600000;
const PAL_B = 0x08600020;
const PAL_ZERO = 0x08600040;
const OBJ_VRAM = 0x06010000;
const OBJ_PAL = 0x05000200;

const frameAddr = (f: number) => FRAMES + f * 0x200;
const frameBytes = (f: number) => Uint8Array.from({ length: 512 }, (_, i) => (f * 7 + i) & 0xff);

/** 15 distinct colours (BGR555) for palette A, another 15 for palette B. */
const COLOURS_A = Array.from({ length: 15 }, (_, i) => [(i * 2) % 32, (i * 5) % 32, (31 - i) % 32]);
const COLOURS_B = Array.from({ length: 15 }, (_, i) => [
	(i * 7 + 3) % 32,
	(i * 3) % 32,
	(i * 11) % 32
]);
const pal = (colours: number[][]) => {
	const out = new Uint8Array(32);
	colours.forEach(([r, g, b], i) => {
		const v = r | (g << 5) | (b << 10);
		out[2 + i * 2] = v & 0xff;
		out[3 + i * 2] = v >> 8;
	});
	return out;
};
/** The game's evening tint: a per-channel linear map. */
const tint = (colours: number[][]) =>
	colours.map(([r, g, b]) => [
		Math.round(r * 0.75 + 1),
		Math.round(g * 0.6 + 2),
		Math.round(b * 0.9)
	]);

interface World {
	mem: Map<number, number>;
	put: (a: number, bytes: ArrayLike<number>) => void;
	read: Read;
	setFrame: (f: number, hFlip?: boolean) => void;
	showInVram: (f: number) => void;
}

function world(opts: { liveColours?: number[][]; images?: number } = {}): World {
	const mem = new Map<number, number>();
	const put = (a: number, bytes: ArrayLike<number>) =>
		Array.from(bytes).forEach((b, i) => mem.set(a + i, b));
	const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, v >>> 24];
	const u16 = (v: number) => [v & 0xff, v >> 8];

	put(AVATAR, [1, 0, 0, 0, 0, 0]); // on foot, event object 0
	put(EVENT_OBJECTS + 4, [0]); // spriteId 0
	// gSprites[0]: oam attr0 shape 0 (square), attr1 size 2 (32×32), attr2 tileNum 0 / paletteNum 0.
	put(SPRITES, [...u16(0x0000), ...u16(0x8000), ...u16(0x0000)]);
	put(SPRITES + 0x08, u32(ANIMS));
	put(SPRITES + 0x0c, u32(opts.images ?? IMAGES));
	put(SPRITES + 0x2a, [0, 0]); // animNum 0, animCmdIndex 0
	put(ANIMS, u32(ANIM_CMDS));
	for (let f = 0; f < 18; f++) {
		put(IMAGES + f * 8, [...u32(frameAddr(f)), ...u16(512), 0, 0]);
		put(frameAddr(f), frameBytes(f));
	}
	put(PAL_A, pal(COLOURS_A));
	put(PAL_B, pal(COLOURS_B));
	put(PAL_ZERO, new Uint8Array(32));
	for (let k = 0; k < 255; k++) {
		const data = k === 0 ? PAL_A : k === 1 ? PAL_B : PAL_ZERO;
		put(PAL_TABLE + k * 8, [...u32(data), ...u16(0x1100 + k), 0, 0]);
	}
	put(OBJ_PAL, pal(opts.liveColours ?? COLOURS_A));

	const read: Read = (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	const setFrame = (f: number, hFlip = false) => put(ANIM_CMDS, u32(f | (hFlip ? 1 << 22 : 0)));
	const showInVram = (f: number) => put(OBJ_VRAM, frameBytes(f));
	return { mem, put, read, setFrame, showInVram };
}

const expected = (frame: number, hFlip: boolean): SpriteRef => ({
	tiles: frameAddr(frame),
	palette: PAL_A,
	width: 32,
	height: 32,
	hFlip
});

describe('SpriteReader', () => {
	it("returns the current frame's tiles, palette, size and flip", () => {
		const w = world();
		w.setFrame(4, true);
		w.showInVram(4);
		expect(new SpriteReader().read(w.read)).toEqual(expected(4, true));
	});

	it('finds the palette when the game has tinted it', () => {
		const w = world({ liveColours: tint(COLOURS_A) });
		w.setFrame(2);
		w.showInVram(2);
		expect(new SpriteReader().read(w.read)).toEqual(expected(2, false));
	});

	it('keeps the last good sprite while VRAM lags the frame by one', () => {
		const w = world();
		const reader = new SpriteReader();
		w.setFrame(4);
		w.showInVram(4);
		expect(reader.read(w.read)).toEqual(expected(4, false));
		w.setFrame(5); // VRAM still shows frame 4
		expect(reader.read(w.read)).toEqual(expected(4, false));
		w.showInVram(5);
		expect(reader.read(w.read)).toEqual(expected(5, false));
	});

	it('stops reporting the last sprite when VRAM keeps disagreeing', () => {
		const w = world();
		const reader = new SpriteReader();
		w.setFrame(4);
		w.showInVram(4);
		expect(reader.read(w.read)).toEqual(expected(4, false));
		w.setFrame(5); // VRAM never catches up (another sheet, hidden sprite…)
		for (let i = 0; i < MAX_LAGGED_READS; i++) {
			expect(reader.read(w.read)).toEqual(expected(4, false)); // the one-frame lag
		}
		expect(reader.read(w.read)).toBeNull();
		w.showInVram(5);
		expect(reader.read(w.read)).toEqual(expected(5, false));
	});

	it('returns null for a blank frame (an invisible player), even though VRAM matches', () => {
		const w = world();
		w.put(frameAddr(4), new Uint8Array(512));
		w.put(OBJ_VRAM, new Uint8Array(512));
		w.setFrame(4);
		expect(new SpriteReader().read(w.read)).toBeNull();
	});

	it('returns null when VRAM never matched the frame (guard)', () => {
		const w = world();
		w.setFrame(4);
		w.showInVram(3);
		expect(new SpriteReader().read(w.read)).toBeNull();
	});

	it('returns null when a pointer is outside ROM', () => {
		const w = world({ images: 0x02000000 });
		w.setFrame(4);
		w.showInVram(4);
		expect(new SpriteReader().read(w.read)).toBeNull();
	});

	it('returns null when no palette fits confidently', () => {
		const noise = Array.from({ length: 15 }, (_, i) => [
			(i * 13) % 32,
			(i * 17 + 5) % 32,
			(i * 19) % 7
		]);
		const w = world({ liveColours: noise });
		w.setFrame(4);
		w.showInVram(4);
		expect(new SpriteReader().read(w.read)).toBeNull();
	});

	it('returns null when a read throws', () => {
		const reader = new SpriteReader();
		expect(
			reader.read(() => {
				throw new Error('no game');
			})
		).toBeNull();
	});
});

describe('validSpriteRef', () => {
	const ok: SpriteRef = {
		tiles: 0x08123450,
		palette: 0x08123400,
		width: 32,
		height: 32,
		hFlip: false
	};

	it('accepts a ROM sprite of a GBA size', () => {
		expect(validSpriteRef(ok)).toBe(true);
		expect(validSpriteRef({ ...ok, width: 16, height: 32 })).toBe(true);
	});

	it('rejects addresses outside ROM or misaligned', () => {
		expect(validSpriteRef({ ...ok, tiles: 0x07fffffc })).toBe(false);
		expect(validSpriteRef({ ...ok, palette: 0x0a000000 })).toBe(false);
		expect(validSpriteRef({ ...ok, tiles: 0x08000002 })).toBe(false);
		expect(validSpriteRef({ ...ok, tiles: 0x09ffff00 })).toBe(false); // runs past the end of ROM
	});

	it('rejects odd sizes, too many pixels and wrong types', () => {
		expect(validSpriteRef({ ...ok, width: 24 })).toBe(false);
		expect(validSpriteRef({ ...ok, width: 64, height: 128 })).toBe(false);
		expect(validSpriteRef({ ...ok, hFlip: 1 })).toBe(false);
		expect(validSpriteRef(null)).toBe(false);
		expect(validSpriteRef({ ...ok, tiles: 1.5 })).toBe(false);
	});
});
