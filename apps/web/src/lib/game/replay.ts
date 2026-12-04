/** Deterministic input replay: the basis for checking lockstep on two machines. */
import type { Read } from './checks';

/** `mask` is held from `frame` until the next event. Events are sorted by frame. */
export interface InputEvent {
	frame: number;
	mask: number;
}

export function maskAt(script: readonly InputEvent[], frame: number): number {
	let mask = 0;
	for (const e of script) {
		if (e.frame > frame) break;
		mask = e.mask;
	}
	return mask;
}

const EWRAM = { start: 0x02000000, length: 0x40000 };
const IWRAM = { start: 0x03000000, length: 0x8000 };

/** SHA-1 hex of all of EWRAM followed by all of IWRAM. */
export async function hashMemory(read: Read): Promise<string> {
	const buf = new Uint8Array(EWRAM.length + IWRAM.length);
	buf.set(read(EWRAM.start, EWRAM.length), 0);
	buf.set(read(IWRAM.start, IWRAM.length), EWRAM.length);
	const digest = new Uint8Array(await crypto.subtle.digest('SHA-1', buf));
	return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}
