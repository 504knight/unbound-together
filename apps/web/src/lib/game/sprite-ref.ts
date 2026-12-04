/**
 * The local player's overworld sprite (ADR 0003): the frame as a ROM address, so the partner's
 * client reads the pixels from its own, identical ROM and no game graphics are sent, plus the
 * player's 16 colours, which character customisation builds in RAM.
 */
import type { Read } from './checks';
import { candidate, EVENT_OBJECT_SIZE, OBJ_PALETTE_OFFSET, OBJ_VRAM, SPRITE_SIZE } from './symbols';

export interface SpriteRef {
	/** ROM address of the current frame's 4bpp tiles (width * height / 2 bytes). */
	tiles: number;
	/** ROM addresses of the sprite's animation and image tables (ADR 0004). */
	anims: number;
	images: number;
	/** The player's 16 colours, untinted: BGR555 little-endian, 32 bytes. */
	colors: Uint8Array;
	width: number;
	height: number;
	hFlip: boolean;
}

const ROM_START = 0x08000000;
const ROM_END = 0x0a000000;
const SIDES = [8, 16, 32, 64];
const MAX_PIXELS = 4096;
const MAX_EVENT_OBJECTS = 16;
const MAX_SPRITES = 64;
/** GBA OBJ sizes by [shape][size]: square, horizontal, vertical. */
const OBJ_DIMS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
	[
		[8, 8],
		[16, 16],
		[32, 32],
		[64, 64]
	],
	[
		[16, 8],
		[32, 8],
		[32, 16],
		[64, 32]
	],
	[
		[8, 16],
		[8, 32],
		[16, 32],
		[32, 64]
	]
];
export const inRom = (a: number, len: number) => a >= ROM_START && a + len <= ROM_END;

/** Untrusted input from the partner: a ROM frame of a GBA sprite size and 16 colours. */
export function validSpriteRef(r: unknown): r is SpriteRef {
	if (typeof r !== 'object' || r === null) return false;
	const { tiles, anims, images, colors, width, height, hFlip } = r as Record<string, unknown>;
	if (typeof hFlip !== 'boolean') return false;
	if (!(colors instanceof Uint8Array) || colors.length !== 32) return false;
	if (![tiles, anims, images, width, height].every((v) => Number.isInteger(v))) return false;
	const [t, a, im, w, h] = [tiles, anims, images, width, height] as number[];
	if (!SIDES.includes(w) || !SIDES.includes(h) || w * h > MAX_PIXELS) return false;
	if (a % 4 !== 0 || im % 4 !== 0 || !inRom(a, 4) || !inRom(im, 8)) return false;
	return t % 4 === 0 && inRom(t, (w * h) / 2);
}

const u32 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
const u16 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset).getUint16(o, true);
/**
 * Reads the player's sprite each frame. Stateful: it keeps the last checked sprite while VRAM
 * lags a new frame by one game frame.
 */
/** Consecutive VRAM mismatches that still count as the one-frame lag. */
export const MAX_LAGGED_READS = 4;

export class SpriteReader {
	#last: SpriteRef | null = null;
	#misses = 0;
	#slot: number | null = null;

	/** The OAM palette number of the frame `read` last returned (the scene's tint is read
	 * from it), or null when it returned none. Not sent: it is this client's own slot. */
	get paletteSlot(): number | null {
		return this.#slot;
	}

	read(read: Read): SpriteRef | null {
		let ref: SpriteRef | null;
		try {
			ref = this.#read(read);
		} catch {
			ref = null;
		}
		if (!ref) this.#slot = null;
		return ref;
	}

	#read(read: Read): SpriteRef | null {
		const id = read(candidate('gPlayerAvatar').address + 5, 1)[0];
		if (id >= MAX_EVENT_OBJECTS) return null;
		const spriteId = read(candidate('gEventObjects').address + id * EVENT_OBJECT_SIZE + 4, 1)[0];
		if (spriteId >= MAX_SPRITES) return null;
		const sp = read(candidate('gSprites').address + spriteId * SPRITE_SIZE, SPRITE_SIZE);
		const [attr0, attr1, attr2] = [u16(sp, 0), u16(sp, 2), u16(sp, 4)];
		const dims = OBJ_DIMS[attr0 >> 14]?.[attr1 >> 14];
		if (!dims) return null;
		const [width, height] = dims;
		const size = (width * height) / 2;
		const anims = u32(sp, 0x08);
		const images = u32(sp, 0x0c);
		if (!inRom(anims, 4) || !inRom(images, 8)) return null;
		const cmds = u32(read(anims + sp[0x2a] * 4, 4));
		if (!inRom(cmds, 4)) return null;
		const cmd = u32(read(cmds + sp[0x2b] * 4, 4));
		const entry = read(images + (cmd & 0xffff) * 8, 8);
		const tiles = u32(entry);
		if (u16(entry, 4) !== size || !inRom(tiles, size) || tiles % 4 !== 0) return null;

		const vram = read(OBJ_VRAM + (attr2 & 0x3ff) * 32, size);
		const rom = read(tiles, size);
		if (!rom.every((b, i) => b === vram[i])) {
			// VRAM lags the frame by one game frame; a few reads cover a 120 Hz display. Past
			// that the frame isn't what's shown (another sheet, hidden sprite): fail closed.
			return ++this.#misses <= MAX_LAGGED_READS ? this.#last : null;
		}
		this.#misses = 0;
		// A blank frame (an invisible player in a cutscene) matches blank VRAM: nothing to draw.
		if (rom.every((b) => b === 0)) return null;

		// The game's own colours, before the time-of-day tint (which only reaches hardware).
		const slot = candidate('gPlttBufferUnfaded').address + OBJ_PALETTE_OFFSET + (attr2 >> 12) * 32;
		const colors = read(slot, 32).slice();
		this.#slot = attr2 >> 12;
		this.#last = { tiles, anims, images, colors, width, height, hFlip: ((cmd >> 22) & 1) === 1 };
		return this.#last;
	}
}
