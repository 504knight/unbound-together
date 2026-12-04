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
const OBJ_VRAM = 0x06010000;
const OBJ_PAL = 0x05000200;
const OBJ_PAL_UNFADED = 0x20373f8;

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

function world(opts: { colours?: number[][]; images?: number } = {}): World {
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
	// The game's own colours sit in the unfaded buffer; hardware gets the time-of-day tint.
	put(OBJ_PAL_UNFADED, pal(opts.colours ?? COLOURS_A));
	put(OBJ_PAL, pal(tint(opts.colours ?? COLOURS_A)));

	const read: Read = (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	const setFrame = (f: number, hFlip = false) => put(ANIM_CMDS, u32(f | (hFlip ? 1 << 22 : 0)));
	const showInVram = (f: number) => put(OBJ_VRAM, frameBytes(f));
	return { mem, put, read, setFrame, showInVram };
}

const expected = (frame: number, hFlip: boolean, colours = COLOURS_A): SpriteRef => ({
	tiles: frameAddr(frame),
	anims: ANIMS,
	images: IMAGES,
	colors: pal(colours),
	width: 32,
	height: 32,
	hFlip
});

describe('SpriteReader', () => {
	it("returns the current frame's tiles, colours, size and flip", () => {
		const w = world();
		w.setFrame(4, true);
		w.showInVram(4);
		expect(new SpriteReader().read(w.read)).toEqual(expected(4, true));
	});

	it("takes the player's own (customised) colours, untinted", () => {
		const w = world({ colours: COLOURS_B });
		w.setFrame(2);
		w.showInVram(2);
		expect(new SpriteReader().read(w.read)).toEqual(expected(2, false, COLOURS_B));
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

	it('reports the palette slot of the frame it read', () => {
		const w = world();
		w.put(SPRITES + 4, [0x00, 0x20]); // attr2 paletteNum 2
		w.setFrame(4);
		w.showInVram(4);
		const r = new SpriteReader();
		r.read(w.read);
		expect(r.paletteSlot).toBe(2);
	});

	it('has no palette slot when there is no sprite', () => {
		const w = world();
		w.setFrame(4);
		w.showInVram(4);
		const r = new SpriteReader();
		r.read(w.read);
		w.put(frameAddr(4), new Uint8Array(512));
		w.put(OBJ_VRAM, new Uint8Array(512));
		expect(r.read(w.read)).toBeNull();
		expect(r.paletteSlot).toBeNull();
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
		anims: 0x08300000,
		images: 0x08400000,
		colors: new Uint8Array(32),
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

	it('rejects animation tables outside ROM or misaligned', () => {
		expect(validSpriteRef({ ...ok, anims: 0x02000000 })).toBe(false);
		expect(validSpriteRef({ ...ok, images: 0x08000002 })).toBe(false);
		expect(validSpriteRef({ ...ok, anims: 0x09fffffe })).toBe(false);
		expect(validSpriteRef({ ...ok, images: undefined })).toBe(false);
	});

	it('rejects colours that are not 16 BGR555 values', () => {
		expect(validSpriteRef({ ...ok, colors: new Uint8Array(31) })).toBe(false);
		expect(validSpriteRef({ ...ok, colors: new Uint8Array(64) })).toBe(false);
		expect(validSpriteRef({ ...ok, colors: Array(32).fill(0) })).toBe(false);
		expect(validSpriteRef({ ...ok, colors: undefined })).toBe(false);
	});
});
