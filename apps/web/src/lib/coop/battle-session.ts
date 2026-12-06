/**
 * One phone's side of a co-op battle over a transport (Phase 4 slice 1). Both phones run
 * the host's start state frame by frame. Each frame has one owner (turn-lockstep.ts): the
 * owner runs it at once with its own key word and streams the word; the other phone runs
 * it when the word arrives. Every HASH_EVERY frames, and at the end, both phones hash
 * memory; a mismatch or a lying partner stops the session for good. At the first frame
 * with an outcome the session reports its result and runs nothing more.
 */
import type { EmulatorDebug } from '../emulator/types';
import { hashMemory } from '../game/replay';
import { candidate } from '../game/symbols';
import { readSlots } from './tag-battle';
import { TurnLockstep, framesThisTick, ownerOf, unpackKeys, type Side } from './turn-lockstep';

export const HASH_EVERY = 60;

export interface BattleResultReport {
	outcome: number;
	endFrame: number;
	/** SHA-256 hex of party slots 3-5 (300 bytes) at the end frame. */
	slotsSha256: string;
}

export interface BattleTransport {
	sendInput(firstFrame: number, words: number[]): void;
	sendChecksum(frame: number, sha1: string): void;
	sendResult(r: BattleResultReport): void;
}

export interface BattleSessionDeps {
	emu: EmulatorDebug;
	transport: BattleTransport;
	now(): number;
	/** Runs after each frame on both phones with the frame's word (identical memory → identical writes). */
	afterFrame?(frame: number, word: number): void;
	/** This phone's keys and pending pick, sampled when it owns a frame. */
	localWord(): number;
	/** Dev flag: corrupt this phone's checksum at this frame (forced-mismatch exit criterion). */
	corruptChecksumAt?: number;
}

export type BattlePhase = 'ready' | 'battling' | 'ended' | 'stopped';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export class BattleSession {
	phase: BattlePhase = 'ready';
	error = '';
	/** Frames run when gBattleOutcome first became non-zero, -1 before. */
	endFrame = -1;
	outcome = 0;
	endSlots: Uint8Array[] = [];
	/** Checkpoints where both phones' hashes agreed. */
	hashesMatched = 0;
	#waiting = false;
	readonly #lockstep: TurnLockstep;
	readonly #local = new Map<number, string>();
	readonly #remote = new Map<number, string>();

	constructor(
		readonly me: Side,
		private readonly deps: BattleSessionDeps
	) {
		this.#lockstep = new TurnLockstep(me, 0);
	}

	/** Frames run so far. */
	get frame(): number {
		return this.#lockstep.frame;
	}

	get waitingForPartner(): boolean {
		return this.#waiting;
	}

	/** Partner frames received and not yet run. */
	get backlog(): number {
		return this.#lockstep.backlog;
	}

	/** The first partner frame not received yet: BattleResume's next_frame after a reconnect. */
	get nextRemoteFrame(): number {
		return this.#lockstep.nextRemote;
	}

	/** Partner inputs; kept even before begin(), since the host starts as soon as it sends the state. */
	receiveInput(firstFrame: number, words: number[]): void {
		if (this.phase === 'stopped' || this.phase === 'ended') return;
		try {
			this.#lockstep.addRemote(firstFrame, words);
		} catch (e) {
			this.stop(e instanceof Error ? e.message : String(e));
		}
	}

	receiveChecksum(frame: number, sha1: string): void {
		if (this.phase === 'stopped') return;
		this.#remote.set(frame, sha1);
		this.#compare(frame);
	}

	begin(): void {
		if (this.phase === 'ready') this.phase = 'battling';
	}

	/** One display frame: runs framesThisTick() emulator frames at most, then flushes outgoing words. */
	async tick(): Promise<void> {
		if (this.phase !== 'battling') return;
		const { emu } = this.deps;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		const n = framesThisTick(this.#lockstep.backlog);
		this.#waiting = false;
		try {
			for (let i = 0; i < n && this.phase === 'battling'; i++) {
				const f = this.#lockstep.frame;
				let word: number | null;
				if (ownerOf(this.#execBuffer()) === this.me)
					word = this.#lockstep.playLocal(this.deps.localWord());
				else word = this.#lockstep.remoteWord();
				if (word === null) {
					this.#waiting = true;
					break;
				}
				emu.setKeys(unpackKeys(word).keys);
				await emu.stepFrames(1);
				if (this.phase !== 'battling') return; // stopped during the await
				this.#lockstep.advance();
				this.deps.afterFrame?.(f, word);
				const ran = this.#lockstep.frame;
				const outcome = read(candidate('gBattleOutcome').address, 1)[0];
				if (outcome === 0 && ran % HASH_EVERY !== 0) continue;
				// Slots 3-5 hold the guest's Pokémon only until the engine restores its backup.
				const slots = outcome !== 0 ? readSlots(read, 3, 3) : [];
				await this.#hash(ran);
				if (outcome !== 0) await this.#end(ran, outcome, slots);
			}
		} catch (e) {
			this.stop(e instanceof Error ? e.message : String(e));
		}
		this.#flush();
	}

	/** Final: nothing runs after a stop. An outcome already reached is final too, and stays. */
	stop(reason: string): void {
		if (this.phase === 'stopped' || this.phase === 'ended') return;
		this.phase = 'stopped';
		this.error = reason;
		this.deps.emu.setKeys(0);
	}

	#execBuffer(): number {
		const b = this.deps.emu.readBytes(candidate('gBattleExecBuffer').address, 4);
		return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
	}

	async #hash(frame: number): Promise<void> {
		let sha1 = await hashMemory((a, n) => this.deps.emu.readBytes(a, n));
		if (frame === this.deps.corruptChecksumAt) sha1 = (sha1[0] === '0' ? '1' : '0') + sha1.slice(1);
		this.#local.set(frame, sha1);
		this.deps.transport.sendChecksum(frame, sha1);
		this.#compare(frame);
	}

	async #end(frame: number, outcome: number, slots: Uint8Array[]): Promise<void> {
		const all = new Uint8Array(slots.length * 100);
		slots.forEach((m, i) => all.set(m, i * 100));
		const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
		if (this.phase !== 'battling') return;
		this.endFrame = frame;
		this.outcome = outcome;
		this.endSlots = slots;
		this.phase = 'ended';
		this.deps.emu.setKeys(0);
		// The partner may still need this phone's last words to reach the end frame, and the
		// server takes input only until the first result.
		this.#flush();
		this.deps.transport.sendResult({ outcome, endFrame: frame, slotsSha256: hex(digest) });
	}

	#flush(): void {
		for (let b = this.#lockstep.takeOutgoing(); b; b = this.#lockstep.takeOutgoing())
			this.deps.transport.sendInput(b.firstFrame, b.words);
	}

	#compare(frame: number): void {
		const local = this.#local.get(frame);
		const remote = this.#remote.get(frame);
		if (!local || !remote) return;
		if (local === remote) this.hashesMatched++;
		else this.stop(`Desync at frame ${frame}`);
	}
}
