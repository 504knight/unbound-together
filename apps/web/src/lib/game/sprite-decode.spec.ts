import { describe, expect, it } from 'vitest';
import { decodeSprite, firstOpaqueRow } from './sprite-decode';

/** 16-colour BGR555 palette with colour i at index i. */
function palette(colours: Record<number, number>): Uint8Array {
	const out = new Uint8Array(32);
	for (const [i, v] of Object.entries(colours)) {
		out[Number(i) * 2] = v & 0xff;
		out[Number(i) * 2 + 1] = v >> 8;
	}
	return out;
}
const rgbaAt = (px: Uint8ClampedArray, width: number, x: number, y: number) =>
	Array.from(px.slice((y * width + x) * 4, (y * width + x) * 4 + 4));

const RED = 0x001f;
const GREEN = 0x03e0;
const MAGENTA = 0x7c1f;

describe('decodeSprite', () => {
	it('reads 4bpp tiles low nibble first', () => {
		const tiles = new Uint8Array(32);
		tiles[0] = 0x21;
		const px = decodeSprite(tiles, palette({ 1: RED, 2: GREEN }), 8, 8, false);
		expect(rgbaAt(px, 8, 0, 0)).toEqual([255, 0, 0, 255]);
		expect(rgbaAt(px, 8, 1, 0)).toEqual([0, 255, 0, 255]);
	});

	it('makes colour 0 transparent', () => {
		const px = decodeSprite(new Uint8Array(32), palette({ 0: RED }), 8, 8, false);
		expect(rgbaAt(px, 8, 3, 3)[3]).toBe(0);
	});

	it('expands BGR555 to 8-bit RGB', () => {
		const tiles = new Uint8Array(32).fill(0x11);
		const px = decodeSprite(tiles, palette({ 1: MAGENTA }), 8, 8, false);
		expect(rgbaAt(px, 8, 5, 7)).toEqual([255, 0, 255, 255]);
	});

	it('lays tiles out row-major (1D mapping) for a 16×32 sprite', () => {
		const tiles = new Uint8Array((16 * 32) / 2);
		tiles[2 * 32] = 0x01; // tile 2, first pixel
		const px = decodeSprite(tiles, palette({ 1: RED }), 16, 32, false);
		expect(rgbaAt(px, 16, 0, 8)).toEqual([255, 0, 0, 255]);
		expect(rgbaAt(px, 16, 8, 0)[3]).toBe(0);
	});

	it('mirrors each row when hFlip is set', () => {
		const tiles = new Uint8Array((32 * 32) / 2);
		tiles[0] = 0x01; // (0, 0) of a 32×32 sprite
		const px = decodeSprite(tiles, palette({ 1: RED }), 32, 32, true);
		expect(rgbaAt(px, 32, 31, 0)).toEqual([255, 0, 0, 255]);
		expect(rgbaAt(px, 32, 0, 0)[3]).toBe(0);
	});
});

describe('firstOpaqueRow', () => {
	it('finds the top of the drawn pixels (where the name label goes above)', () => {
		const tiles = new Uint8Array((32 * 32) / 2);
		tiles[32 + 5 * 4] = 0x10; // tile 1 (x 8–15), row 5
		const px = decodeSprite(tiles, palette({ 1: RED }), 32, 32, false);
		expect(firstOpaqueRow(px, 32, 32)).toBe(5);
	});

	it('is the full height for an empty frame', () => {
		const px = decodeSprite(new Uint8Array(32), palette({}), 8, 8, false);
		expect(firstOpaqueRow(px, 8, 8)).toBe(8);
	});
});
