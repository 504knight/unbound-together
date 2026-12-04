/**
 * Lockstep bookkeeping: a frame runs only when both players' keys for it are known.
 * Keys sampled now apply INPUT_DELAY frames later, which hides the message round trip.
 */
export const INPUT_DELAY = 4;

export class Lockstep {
	#current: number;
	readonly #start: number;
	readonly #local = new Map<number, number>();
	readonly #remote = new Map<number, number>();

	constructor(startFrame: number) {
		this.#current = startFrame;
		this.#start = startFrame;
	}

	get current(): number {
		return this.#current;
	}

	/** Local keys sampled now are scheduled for frame `current + INPUT_DELAY`; returns that frame. */
	scheduleLocal(mask: number): number {
		const frame = this.#current + INPUT_DELAY;
		if (!this.#local.has(frame)) this.#local.set(frame, mask);
		return frame;
	}

	/** Ignores an identical duplicate; throws on a conflicting one or on a frame already run. */
	addRemote(frame: number, mask: number): void {
		if (frame < this.#current)
			throw new Error(`Remote input for past frame ${frame} (now ${this.#current})`);
		const known = this.#remote.get(frame);
		if (known === undefined) this.#remote.set(frame, mask);
		else if (known !== mask) throw new Error(`Remote input conflict at frame ${frame}`);
	}

	/** Both masks for `current`, or null if one is missing. */
	inputsForCurrent(): { local: number; remote: number } | null {
		if (this.#current < this.#start + INPUT_DELAY) return { local: 0, remote: 0 };
		const local = this.#local.get(this.#current);
		const remote = this.#remote.get(this.#current);
		return local === undefined || remote === undefined ? null : { local, remote };
	}

	advance(): void {
		if (!this.inputsForCurrent())
			throw new Error(`Cannot advance: input missing for frame ${this.#current}`);
		this.#local.delete(this.#current);
		this.#remote.delete(this.#current);
		this.#current++;
	}
}
