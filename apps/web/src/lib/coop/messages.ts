/** Messages between the host and guest tabs. Everything received is validated before use. */
export type CoopMessage =
	| { t: 'hello'; role: 'host' | 'guest'; romSha1: string }
	| { t: 'guest-mons'; mons: number[][] }
	| { t: 'start'; state: number[]; epochMs: number; guestSlot3Species: number }
	| { t: 'input'; frame: number; mask: number }
	| { t: 'hash'; frame: number; sha1: string }
	| { t: 'end'; frame: number; slots: number[][] }
	| { t: 'bye'; reason: string };

const MON_SIZE = 100;
const MAX_MASK = 0x3ff;

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null;
const uint = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const bytes = (x: unknown): x is number[] =>
	Array.isArray(x) && x.every((b) => Number.isInteger(b) && b >= 0 && b <= 255);
const mons = (x: unknown, min: number, max: number): x is number[][] =>
	Array.isArray(x) &&
	x.length >= min &&
	x.length <= max &&
	x.every((m) => bytes(m) && m.length === MON_SIZE);
const sha1 = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);

/** Returns the message if it is well formed, otherwise null. */
export function parseMessage(data: unknown): CoopMessage | null {
	if (!isObj(data)) return null;
	const m = data;
	switch (m.t) {
		case 'hello':
			return (m.role === 'host' || m.role === 'guest') && sha1(m.romSha1)
				? { t: 'hello', role: m.role, romSha1: m.romSha1 }
				: null;
		case 'guest-mons':
			return mons(m.mons, 1, 3) ? { t: 'guest-mons', mons: m.mons } : null;
		case 'start':
			return bytes(m.state) && uint(m.epochMs) && uint(m.guestSlot3Species)
				? { t: 'start', state: m.state, epochMs: m.epochMs, guestSlot3Species: m.guestSlot3Species }
				: null;
		case 'input':
			return uint(m.frame) && uint(m.mask) && m.mask <= MAX_MASK
				? { t: 'input', frame: m.frame, mask: m.mask }
				: null;
		case 'hash':
			return uint(m.frame) && sha1(m.sha1) ? { t: 'hash', frame: m.frame, sha1: m.sha1 } : null;
		case 'end':
			return uint(m.frame) && mons(m.slots, 3, 3)
				? { t: 'end', frame: m.frame, slots: m.slots }
				: null;
		case 'bye':
			return typeof m.reason === 'string' ? { t: 'bye', reason: m.reason.slice(0, 200) } : null;
		default:
			return null;
	}
}
