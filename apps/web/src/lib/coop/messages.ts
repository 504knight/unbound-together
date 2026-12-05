/**
 * Messages between the co-op lab's host and guest windows. Everything received is validated
 * before use. `input`, `hash` and `result` carry what the real protocol's BattleInput,
 * BattleChecksum and BattleResult carry; the rest is lab-only setup.
 */
import { MAX_KEYS_PER_BATCH } from './turn-lockstep';

export type CoopMessage =
	| { t: 'hello'; role: 'host' | 'guest'; romSha1: string }
	| { t: 'guest-mons'; mons: number[][] }
	| { t: 'start'; state: number[]; epochMs: number; guestSlot3Species: number }
	| { t: 'input'; firstFrame: number; words: number[] }
	| { t: 'hash'; frame: number; sha1: string }
	| { t: 'result'; outcome: number; endFrame: number; slotsSha256: string }
	| { t: 'bye'; reason: string };

const MON_SIZE = 100;
/** 10 key bits plus the guest's pick (slot 3-5) in bits 16-18. */
const WORD_BITS = 0x703ff;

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
const sha256 = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const words = (x: unknown): x is number[] =>
	Array.isArray(x) &&
	x.length >= 1 &&
	x.length <= MAX_KEYS_PER_BATCH &&
	x.every((w) => uint(w) && (w & ~WORD_BITS) === 0);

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
			return uint(m.firstFrame) && words(m.words)
				? { t: 'input', firstFrame: m.firstFrame, words: m.words }
				: null;
		case 'hash':
			return uint(m.frame) && sha1(m.sha1) ? { t: 'hash', frame: m.frame, sha1: m.sha1 } : null;
		case 'result':
			return uint(m.outcome) && uint(m.endFrame) && sha256(m.slotsSha256)
				? { t: 'result', outcome: m.outcome, endFrame: m.endFrame, slotsSha256: m.slotsSha256 }
				: null;
		case 'bye':
			return typeof m.reason === 'string' ? { t: 'bye', reason: m.reason.slice(0, 200) } : null;
		default:
			return null;
	}
}
