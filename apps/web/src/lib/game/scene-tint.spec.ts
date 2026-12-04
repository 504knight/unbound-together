import { describe, expect, it } from 'vitest';
import type { Read } from './checks';
import { applyTint, fitTint, NO_TINT, TintTracker } from './scene-tint';

/** BGR555 words <-> little-endian bytes. */
const bytes = (w: number[]) => Uint8Array.from(w.flatMap((v) => [v & 0xff, v >> 8]));
const words = (b: Uint8Array) =>
	Array.from({ length: b.length / 2 }, (_, i) => b[i * 2] | (b[i * 2 + 1] << 8));
const rgb = (r: number, g: number, b: number) => r | (g << 5) | (b << 10);
const channels = (w: number) => [w & 31, (w >> 5) & 31, (w >> 10) & 31];

/** The game's blend (CFRU dns.c FadeColourForDNS), black left alone: the test's own copy. */
function blend(p: Uint8Array, coeff: number, r: number, g: number, b: number): Uint8Array {
	const to = [r, g, b];
	return bytes(
		words(p).map((w) => {
			if ((w & 0x7fff) === 0) return w;
			const [cr, cg, cb] = channels(w).map((c, i) => c + (((to[i] - c) * coeff) >> 4));
			return rgb(cr, cg, cb);
		})
	);
}
const maxChannelDiff = (a: Uint8Array, b: Uint8Array) =>
	Math.max(
		...words(a).flatMap((w, i) => channels(w).map((c, k) => Math.abs(c - channels(words(b)[i])[k])))
	);

// prettier-ignore
const palette = bytes([
	0, rgb(30, 28, 26), rgb(24, 10, 6), rgb(14, 22, 30), rgb(6, 6, 8), rgb(28, 20, 12),
	rgb(2, 18, 9), 0, rgb(19, 3, 25), rgb(11, 29, 15), rgb(25, 25, 2), rgb(8, 13, 21),
	rgb(17, 7, 13), rgb(4, 27, 28), rgb(22, 16, 19), rgb(10, 2, 4)
]);
// prettier-ignore
const partner = bytes([
	0, rgb(29, 27, 25), rgb(20, 5, 3), rgb(5, 9, 24), rgb(3, 3, 4), rgb(31, 24, 18),
	rgb(26, 14, 9), rgb(12, 12, 12), rgb(7, 20, 7), rgb(16, 16, 26), rgb(30, 30, 30), rgb(1, 1, 1),
	rgb(18, 9, 22), rgb(9, 24, 30), rgb(23, 21, 14), rgb(14, 6, 2)
]);
const withBit15 = (p: Uint8Array) => bytes(words(p).map((w) => (w ? w | 0x8000 : w)));
const scrambled = (p: Uint8Array) =>
	bytes(words(p).map((w, i) => (w ? rgb((i * 7) % 32, (i * 13) % 32, (i * 5 + 3) % 32) : w)));
const keep = (tinted: Uint8Array, original: Uint8Array, idx: number[]) =>
	bytes(words(tinted).map((w, i) => (idx.includes(i) ? words(original)[i] : w)));

describe('fitTint and applyTint', () => {
	it('fits a night tint exactly', () => {
		const night = blend(palette, 8, 5, 5, 15);
		const t = fitTint(palette, night)!;
		expect(t.coeff).toBeGreaterThan(0);
		expect(applyTint(palette, t)).toEqual(night);
		// Another palette (the partner's) comes out within 1 per channel of the true blend.
		expect(maxChannelDiff(applyTint(partner, t), blend(partner, 8, 5, 5, 15))).toBeLessThanOrEqual(
			1
		);
	});

	it('is no tint indoors or by day', () => {
		expect(applyTint(partner, fitTint(palette, palette)!)).toEqual(partner);
	});

	it('fits a fade to black', () => {
		const black = blend(palette, 16, 0, 0, 0);
		expect(applyTint(partner, fitTint(palette, black)!)).toEqual(blend(partner, 16, 0, 0, 0));
	});

	it('leaves black black', () => {
		expect(words(applyTint(palette, { coeff: 16, r: 31, g: 31, b: 31 }))[7]).toBe(0);
	});

	it('ignores bit 15', () => {
		expect(fitTint(withBit15(palette), blend(palette, 8, 5, 5, 15))).not.toBeNull();
	});

	it('is null when the colours do not fit one blend', () => {
		expect(fitTint(palette, scrambled(palette))).toBeNull();
	});

	it('tolerates a couple of exempt colours', () => {
		const night = blend(palette, 8, 5, 5, 15);
		expect(fitTint(palette, keep(night, palette, [3, 9]))).not.toBeNull(); // 2 of 14 untinted
	});
});

describe('TintTracker', () => {
	const UNFADED_OBJ = 0x20371f8 + 0x200;
	const HW_OBJ = 0x05000200;
	const SLOT = 2;
	function bus(unfaded: Uint8Array, hardware: Uint8Array): Read {
		const mem = new Map<number, number>();
		unfaded.forEach((b, i) => mem.set(UNFADED_OBJ + SLOT * 32 + i, b));
		hardware.forEach((b, i) => mem.set(HW_OBJ + SLOT * 32 + i, b));
		return (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	}
	const night = blend(palette, 8, 5, 5, 15);

	it('keeps the last tint when a read does not fit', () => {
		const t = new TintTracker();
		const first = t.at(bus(palette, night), SLOT);
		expect(first.coeff).toBeGreaterThan(0);
		expect(t.at(bus(palette, scrambled(palette)), SLOT)).toEqual(first);
	});

	it('keeps the last tint when there is no palette slot', () => {
		const t = new TintTracker();
		const first = t.at(bus(palette, night), SLOT);
		expect(t.at(bus(palette, palette), null)).toEqual(first);
	});

	it('starts with no tint', () => {
		expect(new TintTracker().at(bus(palette, palette), null)).toEqual(NO_TINT);
	});
});
