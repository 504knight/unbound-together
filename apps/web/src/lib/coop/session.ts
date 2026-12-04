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

export type SessionPhase = 'waiting' | 'preparing' | 'battling' | 'ended' | 'desynced' | 'partner-lost';
export type Role = 'host' | 'guest';

export const HASH_EVERY = 60;
export const PARTNER_TIMEOUT_MS = 5000;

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
	#lockstep = new Lockstep(0);
	#lastSent = -1;
	#lastRemoteAt = 0;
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
				if (this.phase !== 'battling') return;
				this.#lastRemoteAt = this.deps.now();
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
		this.#lockstep = new Lockstep(0);
		this.#lastSent = -1;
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
			if (this.deps.now() - this.#lastRemoteAt > PARTNER_TIMEOUT_MS) {
				this.#stop('partner-lost', `No input from partner for ${PARTNER_TIMEOUT_MS / 1000} s`);
			}
			return;
		}
		const [host, guest] = this.role === 'host' ? [inputs.local, inputs.remote] : [inputs.remote, inputs.local];
		const { emu } = this.deps;
		emu.setKeys(routeKeys(this.#routeState(), host, guest));
		await emu.stepFrames(1);
		this.#lockstep.advance();
		this.deps.afterFrame?.();
		const now = this.#lockstep.current;
		if (emu.readBytes(candidate('gBattleOutcome').address, 1)[0] !== 0) {
			// Slots 3..5 hold the guest's Pokémon only until the engine restores its backup.
			this.endFrame = now;
			this.endSlots = readSlots((a, n) => emu.readBytes(a, n), 3, 3);
			this.phase = 'ended';
			emu.setKeys(0);
			if (this.role === 'host') this.deps.send({ t: 'end', frame: now, slots: this.endSlots.map((m) => Array.from(m)) });
			return;
		}
		if (now % HASH_EVERY === 0) {
			const sha1 = await hashMemory((a, n) => emu.readBytes(a, n));
			this.#localHashes.set(now, sha1);
			this.deps.send({ t: 'hash', frame: now, sha1 });
			this.#compare(now);
		}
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

	#stop(phase: 'desynced' | 'partner-lost', reason: string): void {
		if (this.phase !== 'battling') return;
		this.phase = phase;
		this.error = reason;
		this.deps.emu.setKeys(0);
		this.deps.send({ t: 'bye', reason });
	}
}
