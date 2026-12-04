/**
 * Decodes a GBA 4bpp sprite (1D tile mapping) with a 16-colour BGR555 palette into RGBA.
 * The bytes come from the local player's own ROM at runtime; nothing is bundled.
 */
export function decodeSprite(
	tiles: Uint8Array,
	palette: Uint8Array,
	width: number,
	height: number,
	hFlip: boolean
): Uint8ClampedArray<ArrayBuffer> {
	const rgba: number[][] = [];
	for (let i = 0; i < 16; i++) {
		const v = palette[i * 2] | (palette[i * 2 + 1] << 8);
		const ch = (c: number) => (c << 3) | (c >> 2);
		rgba.push([ch(v & 31), ch((v >> 5) & 31), ch((v >> 10) & 31), i === 0 ? 0 : 255]);
	}
	const out = new Uint8ClampedArray(width * height * 4);
	const tilesWide = width / 8;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const tile = Math.floor(y / 8) * tilesWide + Math.floor(x / 8);
			const byte = tiles[tile * 32 + (y % 8) * 4 + Math.floor((x % 8) / 2)] ?? 0;
			const index = x % 2 === 0 ? byte & 0xf : byte >> 4;
			const dx = hFlip ? width - 1 - x : x;
			out.set(rgba[index], (y * width + dx) * 4);
		}
	}
	return out;
}

/** The first row with any visible pixel, or height when the frame is empty. */
export function firstOpaqueRow(rgba: Uint8ClampedArray, width: number, height: number): number {
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3] !== 0) return y;
	}
	return height;
}
