/**
 * One player's side of a co-op battle. Both tabs run the same emulator from the same
 * start state; each frame runs only once both players' keys for it are known, with the
 * keypad routed by game state. Every HASH_EVERY frames both sides hash memory and
 * compare; any mismatch, a silent partner or a partner's `bye` stops the session.
 */
import type { EmulatorDebug } from '../emulator/types';
import { hashMemory } from '../game/replay';
import { candidate } from '../game/symbols';
import { Lockstep } from './lockstep';
import type { CoopMessage } from './messages';
import { routeKeys } from './routing';
import { readSlots } from './tag-battle';

export type SessionPhase =
	'waiting' | 'preparing' | 'battling' | 'ended' | 'desynced' | 'partner-lost';
export type Role = 'host' | 'guest';

export const HASH_EVERY = 60;
export const PARTNER_TIMEOUT_MS = 5000;
/** Grace before the partner's first input: it may still be loading the start state. */
export const START_TIMEOUT_MS = 30000;

export interface SessionDeps {
	emu: EmulatorDebug;
	send(m: CoopMessage): void;
	now(): number;
	/** SHA-1 of this tab's ROM; the partner must run the identical file. */
	romSha1: string;
	/** Runs after every lockstep frame on both tabs (identical memory, so identical writes). */
	afterFrame?(): void;
}

export class CoopSession {
	phase: SessionPhase = 'waiting';
	error = '';
	/** Frame where gBattleOutcome first became non-zero, and party slots 3..5 at that frame. */
	endFrame = -1;
	endSlots: Uint8Array[] = [];
	/** Checkpoints where both tabs' memory hashes agreed. */
	hashesMatched = 0;
	readonly #lockstep = new Lockstep(0);
	#lastSent = -1;
	#lastRemoteAt = 0;
	#heardFrom = false;
	/** Frame at which the partner reported its battle ended. */
	#remoteEnd: number | undefined;
	readonly #localHashes = new Map<number, string>();
	readonly #remoteHashes = new Map<number, string>();

	constructor(
		readonly role: Role,
		private readonly deps: SessionDeps
	) {}

	get frame(): number {
		return this.#lockstep.current;
	}

	receive(m: CoopMessage): void {
		switch (m.t) {
			case 'hello':
				if (this.phase !== 'waiting' || m.role === this.role) return;
				if (m.romSha1 !== this.deps.romSha1) {
					this.error = `Partner runs a different ROM (${m.romSha1.slice(0, 8)}…)`;
					return;
				}
				this.error = '';
				this.phase = 'preparing';
				return;
			case 'input':
				// Inputs can arrive before begin(): the partner may start first.
				if (this.phase !== 'battling' && this.phase !== 'preparing') return;
				this.#lastRemoteAt = this.deps.now();
				this.#heardFrom = true;
				try {
					this.#lockstep.addRemote(m.frame, m.mask);
				} catch (e) {
					this.#stop('desynced', e instanceof Error ? e.message : String(e));
				}
				return;
			case 'hash':
				this.#remoteHashes.set(m.frame, m.sha1);
				this.#compare(m.frame);
				return;
			case 'end':
				if (this.phase === 'battling' || this.phase === 'preparing') this.#remoteEnd = m.frame;
				return;
			case 'bye':
				if (this.phase === 'battling' || this.phase === 'preparing') {
					this.phase = 'partner-lost';
					this.error = `Partner left: ${m.reason}`;
				}
				return;
		}
	}

	/** Both tabs have loaded the same start state: frame 0 starts now. */
	begin(): void {
		if (this.phase !== 'preparing') throw new Error(`Cannot begin from ${this.phase}`);
		this.#lastRemoteAt = this.deps.now();
		this.phase = 'battling';
	}

	/** Called once per animation frame with this tab's held keys. Runs at most one emulator frame. */
	async tick(localMask: number): Promise<void> {
		if (this.phase !== 'battling') return;
		const frame = this.#lockstep.scheduleLocal(localMask);
		if (frame > this.#lastSent) {
			this.deps.send({ t: 'input', frame, mask: localMask });
			this.#lastSent = frame;
		}
		const inputs = this.#lockstep.inputsForCurrent();
		if (!inputs) {
			const limit = this.#heardFrom ? PARTNER_TIMEOUT_MS : START_TIMEOUT_MS;
			if (this.deps.now() - this.#lastRemoteAt > limit) {
				this.#stop('partner-lost', `No input from partner for ${limit / 1000} s`);
			}
			return;
		}
		const [host, guest] =
			this.role === 'host' ? [inputs.local, inputs.remote] : [inputs.remote, inputs.local];
		const { emu } = this.deps;
		emu.setKeys(routeKeys(this.#routeState(), host, guest));
		await emu.stepFrames(1);
		// Messages are delivered during the await: a desync or a bye may have stopped us.
		if (this.phase !== 'battling') return;
		this.#lockstep.advance();
		this.deps.afterFrame?.();
		const now = this.#lockstep.current;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		const ended = read(candidate('gBattleOutcome').address, 1)[0] !== 0;
		if (!ended && this.#remoteEnd !== undefined && now >= this.#remoteEnd) {
			this.#stop(
				'desynced',
				`Partner's battle ended at frame ${this.#remoteEnd}; this side's did not`
			);
			return;
		}
		if (!ended && now % HASH_EVERY !== 0) return;
		// Slots 3..5 hold the guest's Pokémon only until the engine restores its backup.
		const slots = ended ? readSlots(read, 3, 3) : [];
		const sha1 = await hashMemory(read);
		if (this.phase !== 'battling') return;
		this.#localHashes.set(now, sha1);
		this.deps.send({ t: 'hash', frame: now, sha1 });
		if (ended) {
			this.endFrame = now;
			this.endSlots = slots;
			this.phase = 'ended';
			emu.setKeys(0);
			if (this.role === 'host')
				this.deps.send({ t: 'end', frame: now, slots: slots.map((m) => Array.from(m)) });
		}
		this.#compare(now);
	}

	#routeState() {
		const b = this.deps.emu.readBytes(candidate('gBattleExecBuffer').address, 4);
		return { execBuffer: new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true) };
	}

	#compare(frame: number): void {
		const local = this.#localHashes.get(frame);
		const remote = this.#remoteHashes.get(frame);
		if (!local || !remote) return;
		if (local === remote) this.hashesMatched++;
		else this.#stop('desynced', `Desync at frame ${frame}`);
	}

	/** Stops a running battle; an ended one too, if its end-frame hash disagrees. */
	#stop(phase: 'desynced' | 'partner-lost', reason: string): void {
		if (this.phase !== 'battling' && this.phase !== 'ended') return;
		this.phase = phase;
		this.error = reason;
		this.deps.emu.setKeys(0);
		this.deps.send({ t: 'bye', reason });
	}
}
