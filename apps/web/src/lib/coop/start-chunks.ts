/**
 * The host's battle start state, sent to the guest in chunks (protocol `BattleStart`): at most
 * 48 KiB each and 1 MiB in all, with the SHA-256 of the whole state in every chunk. The guest
 * accepts the state only when every chunk agrees and the hash matches.
 */
export const CHUNK = 48 * 1024;
export const MAX_STATE = 1024 * 1024;

export interface StartChunk {
	index: number;
	count: number;
	totalSize: number;
	sha256: Uint8Array;
	epochMs: number;
	data: Uint8Array;
}

async function sha256(b: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(b)));
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
	a.length === b.length && a.every((x, i) => x === b[i]);

export async function splitStart(state: Uint8Array, epochMs: number): Promise<StartChunk[]> {
	if (state.length === 0 || state.length > MAX_STATE)
		throw new RangeError(`A start state is 1 byte to 1 MiB, got ${state.length}`);
	const hash = await sha256(state);
	const count = Math.ceil(state.length / CHUNK);
	return Array.from({ length: count }, (_, index) => ({
		index,
		count,
		totalSize: state.length,
		sha256: hash,
		epochMs,
		data: state.slice(index * CHUNK, (index + 1) * CHUNK)
	}));
}

export class StartAssembler {
	#first: StartChunk | null = null;
	#parts = new Map<number, Uint8Array>();
	#failed = '';

	/** Returns the state once complete and verified. Throws on any inconsistency. */
	async add(c: StartChunk): Promise<{ state: Uint8Array; epochMs: number } | null> {
		if (this.#failed) throw new Error(this.#failed);
		try {
			return await this.#add(c);
		} catch (e) {
			this.#failed = e instanceof Error ? e.message : String(e);
			throw e;
		}
	}

	async #add(c: StartChunk): Promise<{ state: Uint8Array; epochMs: number } | null> {
		if (!Number.isInteger(c.totalSize) || c.totalSize < 1 || c.totalSize > MAX_STATE)
			throw new RangeError(`Start state size ${c.totalSize} is out of range`);
		if (c.count !== Math.ceil(c.totalSize / CHUNK))
			throw new RangeError(`Chunk count ${c.count} doesn't fit size ${c.totalSize}`);
		if (c.sha256.length !== 32) throw new RangeError('The start hash is not 32 bytes');
		const f = (this.#first ??= c);
		if (
			c.count !== f.count ||
			c.totalSize !== f.totalSize ||
			c.epochMs !== f.epochMs ||
			!sameBytes(c.sha256, f.sha256)
		)
			throw new Error(`Chunk ${c.index} disagrees with chunk ${f.index}`);
		if (!Number.isInteger(c.index) || c.index < 0 || c.index >= c.count)
			throw new RangeError(`Chunk index ${c.index} of ${c.count}`);
		if (this.#parts.has(c.index)) throw new Error(`Chunk ${c.index} arrived twice`);
		const want = c.index < c.count - 1 ? CHUNK : c.totalSize - (c.count - 1) * CHUNK;
		if (c.data.length !== want)
			throw new RangeError(`Chunk ${c.index} is ${c.data.length} bytes, expected ${want}`);
		this.#parts.set(c.index, c.data);
		if (this.#parts.size < c.count) return null;
		const state = new Uint8Array(c.totalSize);
		for (const [i, d] of this.#parts) state.set(d, i * CHUNK);
		if (!sameBytes(await sha256(state), f.sha256)) throw new Error('Start state hash mismatch');
		return { state, epochMs: f.epochMs };
	}
}
