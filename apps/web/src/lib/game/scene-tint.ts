/**
 * The scene's palette tint, so the partner dims with it (design 2026-12-04, ADR 0003).
 *
 * Unbound's day/night system (CFRU dns.c, FadeColourForDNS) and the game's screen fades write
 * each non-black sprite colour to hardware as c + (((blend − c) × coeff) >> 4) per 5-bit
 * channel, coeff 0–16. The local player's untinted colours (gPlttBufferUnfaded) and hardware
 * colours are both readable, so the blend is fitted from them and applied to the partner's.
 */
import type { Read } from './checks';
import { candidate, OBJ_PALETTE_OFFSET, OBJ_PALETTE_RAM } from './symbols';

export interface Tint {
	coeff: number;
	r: number;
	g: number;
	b: number;
}

export const NO_TINT: Tint = { coeff: 0, r: 0, g: 0, b: 0 };

/** Fewer untinted non-black colours than this can't pin a blend down. */
const MIN_COLOURS = 4;

const word = (b: Uint8Array, i: number) => (b[i * 2] | (b[i * 2 + 1] << 8)) & 0x7fff;
const channel = (w: number, k: number) => (w >> (5 * k)) & 31;
const mix = (c: number, to: number, coeff: number) => c + (((to - c) * coeff) >> 4);

/** The blend that turns `unfaded` into `hardware` (32 bytes each), or null if none fits. */
export function fitTint(unfaded: Uint8Array, hardware: Uint8Array): Tint | null {
	const idx = [...Array(16).keys()].filter((i) => word(unfaded, i) !== 0);
	if (idx.length < MIN_COLOURS) return null;
	let best: { tint: Tint; matched: number } | null = null;
	for (let coeff = 0; coeff <= 16; coeff++) {
		// Per channel, the blend value that explains the most colours.
		const to = [0, 1, 2].map((k) => {
			let bestV = 0;
			let bestN = -1;
			for (let v = 0; v < 32; v++) {
				const n = idx.filter(
					(i) => mix(channel(word(unfaded, i), k), v, coeff) === channel(word(hardware, i), k)
				).length;
				if (n > bestN) [bestV, bestN] = [v, n];
			}
			return bestV;
		});
		const tint = { coeff, r: to[0], g: to[1], b: to[2] };
		const matched = idx.filter(
			(i) => tintWord(word(unfaded, i), tint) === word(hardware, i)
		).length;
		if (!best || matched > best.matched) best = { tint, matched };
	}
	return best && best.matched * 4 >= idx.length * 3 ? best.tint : null;
}

function tintWord(w: number, t: Tint): number {
	if (w === 0) return 0;
	const to = [t.r, t.g, t.b];
	return [0, 1, 2].reduce((out, k) => out | (mix(channel(w, k), to[k], t.coeff) << (5 * k)), 0);
}

/** `colors` (32 bytes, BGR555 LE) as the scene would show them. Black stays black. */
export function applyTint(colors: Uint8Array, tint: Tint): Uint8Array {
	const out = new Uint8Array(32);
	for (let i = 0; i < 16; i++) {
		const w = tintWord(word(colors, i), tint);
		out[i * 2] = w & 0xff;
		out[i * 2 + 1] = w >> 8;
	}
	return out;
}

/**
 * The tint now, from the local player's OBJ palette slot. A pair that doesn't fit (read a
 * frame apart mid-fade) or no slot keeps the last tint, so the partner never flashes bright.
 */
export class TintTracker {
	#last: Tint = NO_TINT;

	at(read: Read, slot: number | null): Tint {
		if (slot === null) return this.#last;
		const unfaded = read(
			candidate('gPlttBufferUnfaded').address + OBJ_PALETTE_OFFSET + slot * 32,
			32
		);
		const hardware = read(OBJ_PALETTE_RAM + slot * 32, 32);
		this.#last = fitTint(unfaded, hardware) ?? this.#last;
		return this.#last;
	}
}
