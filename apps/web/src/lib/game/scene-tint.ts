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

/** `colors` with each tint applied in turn (a screen fade, then the time of day). */
export function applyTints(colors: Uint8Array, tints: readonly Tint[]): Uint8Array {
	return tints.reduce(applyTint, colors);
}

const sameTint = (a: Tint, b: Tint) =>
	a.coeff === b.coeff && a.r === b.r && a.g === b.g && a.b === b.b;
const sameBytes = (a: Uint8Array | null, b: Uint8Array) =>
	!!a && a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * The scene's tint now, from the local player's OBJ palette slot, in two stages as the game
 * applies them:
 * - **fade:** gPlttBufferUnfaded → gPlttBufferFaded: screen fades (the same blend) or weather.
 *   A change that is not one blend (weather) counts as none.
 * - **scene:** gPlttBufferFaded → hardware: Unbound's time of day (CFRU dns.c), which writes
 *   hardware in VBlank right after copying the faded colours there untinted.
 *
 * A read can land between that copy and the tint and fit "no tint", so a new scene tint is
 * taken only once reads in different emulator frames agree, and "no tint" only after
 * NO_TINT_FRAMES of them: the display and the game can stay in step for several frames,
 * while a real end of the tint (dawn, going indoors behind a fade) is rare and slow. A read that fits nothing, or
 * no palette slot, keeps the last tint, so the partner never flashes bright at night. Fits
 * are redone only when the colours change: nearly never, frame to frame.
 */
/** Emulator frames "no tint" must hold before a tint is dropped: half a second. */
const NO_TINT_FRAMES = 30;

export class TintTracker {
	#fade: Tint = NO_TINT;
	#scene: Tint = NO_TINT;
	#pending: { tint: Tint; since: number } | null = null;
	#fadeIn: Uint8Array | null = null;
	#sceneIn: Uint8Array | null = null;
	#sceneFit: Tint | null = null;

	at(read: Read, slot: number | null, frame: number): readonly Tint[] {
		if (slot !== null) this.#update(read, slot, frame);
		return [this.#fade, this.#scene];
	}

	#update(read: Read, slot: number, frame: number): void {
		const unfaded = read(
			candidate('gPlttBufferUnfaded').address + OBJ_PALETTE_OFFSET + slot * 32,
			32
		);
		const faded = read(candidate('gPlttBufferFaded').address + OBJ_PALETTE_OFFSET + slot * 32, 32);
		const hardware = read(OBJ_PALETTE_RAM + slot * 32, 32);
		const both = (a: Uint8Array, b: Uint8Array) => Uint8Array.of(...a, ...b);
		const fadeIn = both(unfaded, faded);
		if (!sameBytes(this.#fadeIn, fadeIn)) {
			this.#fadeIn = fadeIn;
			this.#fade = fitTint(unfaded, faded) ?? NO_TINT;
		}
		const sceneIn = both(faded, hardware);
		if (!sameBytes(this.#sceneIn, sceneIn)) {
			this.#sceneIn = sceneIn;
			this.#sceneFit = fitTint(faded, hardware);
		}
		const fit = this.#sceneFit;
		if (!fit || sameTint(fit, this.#scene)) {
			this.#pending = null;
			return;
		}
		const p = this.#pending;
		if (!p || !sameTint(p.tint, fit)) {
			this.#pending = { tint: fit, since: frame };
		} else if (frame - p.since >= (fit.coeff === 0 ? NO_TINT_FRAMES : 1)) {
			this.#scene = fit;
			this.#pending = null;
		}
	}
}
