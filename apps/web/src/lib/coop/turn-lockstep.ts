/**
 * Turn-aware lockstep (Phase 4 slice 1). One player owns each frame: the guest while bank 2
 * waits for input and bank 0 does not (routing.ts), the host otherwise. Both phones work
 * the owner out from identical memory. The owner runs its frame at once and streams its
 * key word; the other phone waits for that word, then runs the same frame.
 */
export type Side = 'host' | 'guest';

export const KEY_BITS = 0x3ff;
/** The guest's replacement pick (slot 3-5) rides in its own key words, bits 16-18. */
export const PICK_SHIFT = 16;
export const MAX_KEYS_PER_BATCH = 600;
export const CATCH_UP_MAX = 4;

const PICK_MASK = 0x7 << PICK_SHIFT;
const WORD_MASK = KEY_BITS | PICK_MASK;

export function ownerOf(execBuffer: number): Side {
	return (execBuffer & 0x4) !== 0 && (execBuffer & 0x1) === 0 ? 'guest' : 'host';
}

export function packKeys(keys: number, pick: number | null): number {
	if (pick !== null && (pick < 3 || pick > 5 || !Number.isInteger(pick)))
		throw new RangeError(`pick ${pick} is not a party slot 3-5`);
	return (keys & KEY_BITS) | ((pick ?? 0) << PICK_SHIFT);
}

export function unpackKeys(word: number): { keys: number; pick: number | null } {
	const p = (word & PICK_MASK) >>> PICK_SHIFT;
	return { keys: word & KEY_BITS, pick: p === 0 ? null : p };
}

function validWord(word: number): boolean {
	if (!Number.isInteger(word) || word < 0 || (word & ~WORD_MASK) !== 0) return false;
	const { pick } = unpackKeys(word);
	return pick === null || (pick >= 3 && pick <= 5);
}

/** Frames to run this display frame: 1, or up to CATCH_UP_MAX while behind. */
export function framesThisTick(backlog: number): number {
	return Math.max(1, Math.min(backlog, CATCH_UP_MAX));
}

export class TurnLockstep {
	readonly #me: Side;
	#frame: number;
	readonly #remote = new Map<number, number>();
	/** Highest frame the partner has sent, -1 before any. */
	#remoteHigh = -1;
	/** Frames this phone played, as [first, last] ranges in order. */
	readonly #played: [number, number][] = [];
	/** Played words not yet flushed, as contiguous batches. */
	readonly #outgoing: { firstFrame: number; words: number[] }[] = [];

	constructor(me: Side, startFrame: number) {
		this.#me = me;
		this.#frame = startFrame;
	}

	get frame(): number {
		return this.#frame;
	}

	get backlog(): number {
		return this.#remote.size;
	}

	/** The first partner frame not received yet (what to ask for after a reconnect). */
	get nextRemote(): number {
		return Math.max(this.#frame, this.#remoteHigh + 1);
	}

	/** Frame `frame` is mine: record my word, return it to run. */
	playLocal(word: number): number {
		const f = this.#frame;
		if (this.#remote.has(f)) throw new Error(`Partner sent keys for frame ${f}, which is mine`);
		if (!validWord(word) || (this.#me === 'host' && unpackKeys(word).pick !== null))
			throw new Error(`Bad local key word 0x${word.toString(16)}`);
		const last = this.#played.at(-1);
		if (last && last[1] === f - 1) last[1] = f;
		else this.#played.push([f, f]);
		const batch = this.#outgoing.at(-1);
		if (batch && batch.firstFrame + batch.words.length === f) batch.words.push(word);
		else this.#outgoing.push({ firstFrame: f, words: [word] });
		return word;
	}

	/** The word for `frame` when the partner owns it, or null while it hasn't arrived. Throws on a lie. */
	remoteWord(): number | null {
		const f = this.#frame;
		const w = this.#remote.get(f);
		if (w !== undefined) return w;
		if (this.#remoteHigh > f) throw new Error(`Partner skipped frame ${f}`);
		return null;
	}

	advance(): void {
		this.#remote.delete(this.#frame);
		this.#frame++;
	}

	/** Validates and stores a partner batch. Throws on overlap, going backwards, a bad length or word. */
	addRemote(firstFrame: number, words: readonly number[]): void {
		if (words.length < 1 || words.length > MAX_KEYS_PER_BATCH)
			throw new Error(`Partner batch of ${words.length} frames`);
		if (!Number.isInteger(firstFrame) || firstFrame <= this.#remoteHigh || firstFrame < this.#frame)
			throw new Error(`Partner batch at frame ${firstFrame} goes backwards`);
		const lastFrame = firstFrame + words.length - 1;
		for (let i = this.#played.length - 1; i >= 0; i--) {
			const [lo, hi] = this.#played[i];
			if (hi < firstFrame) break;
			if (lo <= lastFrame)
				throw new Error(`Partner sent keys for frame ${Math.max(lo, firstFrame)}, which I played`);
		}
		for (const w of words) {
			if (!validWord(w)) throw new Error(`Bad partner key word 0x${w.toString(16)}`);
			if (this.#me === 'guest' && unpackKeys(w).pick !== null)
				throw new Error('The host sent a replacement pick');
		}
		words.forEach((w, i) => this.#remote.set(firstFrame + i, w));
		this.#remoteHigh = lastFrame;
	}

	/** My words since the last flush, as one contiguous batch, or null. */
	takeOutgoing(): { firstFrame: number; words: number[] } | null {
		return this.#outgoing.shift() ?? null;
	}
}
