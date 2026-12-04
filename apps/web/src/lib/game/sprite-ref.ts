/**
 * The local player's overworld sprite as ROM addresses (ADR 0003). The partner's client reads
 * the pixels from its own, identical ROM, so no game graphics are ever sent.
 */
import type { Read } from './checks';
import {
	candidate,
	EVENT_OBJECT_SIZE,
	OBJ_PALETTE_RAM,
	OBJ_VRAM,
	OBJECT_EVENT_PALETTE_COUNT,
	SPRITE_SIZE
} from './symbols';

export interface SpriteRef {
	/** ROM address of the current frame's 4bpp tiles (width * height / 2 bytes). */
	tiles: number;
	/** ROM address of the 16-colour palette (32 bytes). */
	palette: number;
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
/** Fit acceptance (ADR 0003): observed 0–3.7 for the right palette, ≥ 392 for the next. */
const FIT_MAX_ERROR = 16;
const FIT_MIN_NEXT = 100;

const inRom = (a: number, len: number) => a >= ROM_START && a + len <= ROM_END;

/** Untrusted input from the partner: true only for ROM addresses and a GBA sprite size. */
export function validSpriteRef(r: unknown): r is SpriteRef {
	if (typeof r !== 'object' || r === null) return false;
	const { tiles, palette, width, height, hFlip } = r as Record<string, unknown>;
	if (typeof hFlip !== 'boolean') return false;
	if (![tiles, palette, width, height].every((v) => Number.isInteger(v))) return false;
	const [t, p, w, h] = [tiles, palette, width, height] as number[];
	if (!SIDES.includes(w) || !SIDES.includes(h) || w * h > MAX_PIXELS) return false;
	return t % 4 === 0 && p % 4 === 0 && inRom(t, (w * h) / 2) && inRom(p, 32);
}

type Rgb = [number, number, number];

function colours(pal: Uint8Array): Rgb[] {
	const out: Rgb[] = [];
	for (let i = 2; i < 32; i += 2) {
		const v = pal[i] | (pal[i + 1] << 8);
		out.push([v & 31, (v >> 5) & 31, (v >> 10) & 31]);
	}
	return out;
}

/** Squared error of the best per-channel linear map from rom to live (colours 1–15). */
function fitError(rom: Rgb[], live: Rgb[]): number {
	let err = 0;
	for (let ch = 0; ch < 3; ch++) {
		const xs = rom.map((c) => c[ch]);
		const ys = live.map((c) => c[ch]);
		const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
		const my = ys.reduce((a, b) => a + b, 0) / ys.length;
		let sxy = 0;
		let sxx = 0;
		for (let i = 0; i < xs.length; i++) {
			sxy += (xs[i] - mx) * (ys[i] - my);
			sxx += (xs[i] - mx) ** 2;
		}
		const a = sxx ? sxy / sxx : 0;
		const b = my - a * mx;
		for (let i = 0; i < xs.length; i++) err += (ys[i] - (a * xs[i] + b)) ** 2;
	}
	return err;
}

const u32 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);
const u16 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset).getUint16(o, true);
const hexKey = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

interface PaletteEntry {
	address: number;
	key: string;
	colours: Rgb[];
}

/**
 * Reads the player's sprite each frame. Stateful: it keeps the last checked sprite while VRAM
 * lags a new frame by one, and caches the palette fit by the live palette's bytes.
 */
/** Consecutive VRAM mismatches that still count as the one-frame lag. */
export const MAX_LAGGED_READS = 4;

export class SpriteReader {
	#last: SpriteRef | null = null;
	#misses = 0;
	#table: PaletteEntry[] | null = null;
	#fit = new Map<string, number | null>();

	read(read: Read): SpriteRef | null {
		try {
			return this.#read(read);
		} catch {
			return null;
		}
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

		const palette = this.#palette(read, read(OBJ_PALETTE_RAM + (attr2 >> 12) * 32, 32));
		if (palette === null) return null;
		this.#last = { tiles, palette, width, height, hFlip: ((cmd >> 22) & 1) === 1 };
		return this.#last;
	}

	#palette(read: Read, live: Uint8Array): number | null {
		const key = hexKey(live);
		const cached = this.#fit.get(key);
		if (cached !== undefined) return cached;
		const liveColours = colours(live);
		let best: { e: PaletteEntry; err: number } | null = null;
		const errs: { e: PaletteEntry; err: number }[] = [];
		for (const e of this.#entries(read)) {
			const err = fitError(e.colours, liveColours);
			errs.push({ e, err });
			if (!best || err < best.err) best = { e, err };
		}
		let result: number | null = null;
		if (best && best.err <= FIT_MAX_ERROR) {
			const bestKey = best.e.key;
			const next = Math.min(...errs.filter((x) => x.e.key !== bestKey).map((x) => x.err));
			if (next >= FIT_MIN_NEXT) result = best.e.address;
		}
		this.#fit.set(key, result);
		return result;
	}

	#entries(read: Read): PaletteEntry[] {
		if (this.#table) return this.#table;
		const raw = read(candidate('gObjectEventPalettes').address, OBJECT_EVENT_PALETTE_COUNT * 8);
		const out: PaletteEntry[] = [];
		for (let k = 0; k < OBJECT_EVENT_PALETTE_COUNT; k++) {
			const address = u32(raw, k * 8);
			if (!inRom(address, 32) || address % 4 !== 0) continue;
			const bytes = read(address, 32);
			out.push({ address, key: hexKey(bytes), colours: colours(bytes) });
		}
		this.#table = out;
		return out;
	}
}
