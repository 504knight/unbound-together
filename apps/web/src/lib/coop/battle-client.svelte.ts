/**
 * The co-op gym battle as each phone runs it (design §1, §4; ADR 0006): the host notices a gym
 * leader's battle, asks the partner, converts it to a tag battle with the guest's Pokémon and
 * shares the start state; both then run `BattleSession` in turn lockstep with the in-battle
 * writes, and each side cleans up by the rollback rules. The server owns the battle's state
 * and decides how it ended; this side never trusts what the partner sends.
 */
import { GYM_LEADERS, gymForTrainer } from '../campaign/gym-leaders';
import type { EmulatorCore, EmulatorDebug } from '../emulator/types';
import { readBattleSnapshot } from '../game/battle-state';
import { isSafePoint } from '../game/safe-point';
import { candidate, codeAnchor } from '../game/symbols';
import type { NetClient } from '../net/client';
import type { Envelope } from '../net/codec';
import { BattleState, type BattleStatus } from '../net/gen/unbound/v1/battle_pb';
import type { BackupReason } from '../saves/backups';
import {
	afterBattleAction,
	clearGuestLevelUps,
	evolutionsToRun,
	triggerEvolution,
	type Ending
} from './after-battle';
import { BattleSession } from './battle-session';
import {
	createBattleWrites,
	encodeName,
	partnerNames,
	readGuestRules,
	type BattleWritesReport
} from './battle-writes';
import type { GuestExpRules } from './guest-exp';
import { checkGuestMon, checkGuestRules, pickable } from './guest-mons';
import { splitStart, StartAssembler } from './start-chunks';
import {
	checkGuestFighting,
	giveBank2ToHuman,
	injectGuestMons,
	readSlots,
	tryConvertToTag,
	UNBOUND_PARTNER_IDLE
} from './tag-battle';
import { ownerOf, packKeys, type Side } from './turn-lockstep';
import { writeBack } from './write-back';

export type BattleUi =
	| { kind: 'none' }
	| { kind: 'host-waiting'; partner: string; leader: string }
	| { kind: 'guest-prompt'; host: string; leader: string; canJoin: boolean; reason: string }
	| { kind: 'guest-picking'; slots: number[]; maxPick: number }
	| { kind: 'loading'; text: string }
	| {
			kind: 'battling';
			turn: 'me' | 'partner';
			partner: string;
			bagOwner: string;
			partnerGraceS: number;
			behind: boolean;
	  }
	| { kind: 'switch-pick'; options: number[] }
	| { kind: 'ended'; text: string };

export type BattleNet = Pick<NetClient, 'send' | 'on' | 'onState'>;

export interface BattleClientDeps {
	emu: EmulatorDebug & EmulatorCore;
	net: BattleNet;
	me: () => { userId: string; name: string };
	partner: () => { userId: string; name: string; online: boolean } | null;
	now(): number;
	/** Wall-clock milliseconds for the battle's game clock (default `Date.now`). */
	wallNow?: () => number;
	/** The keys this player holds now (touch and keyboard), as a GBA_BUTTONS mask. */
	keys(): number;
	/** Keeps a copy of the guest's battery save before the battle (`addBackup`). */
	backup(save: Uint8Array, reason: BackupReason): Promise<void>;
	/** Dev flag forwarded to BattleSession. */
	corruptChecksumAt?: number;
	/** Dev flag: offer any trainer, as gym 0 (the server must run with UT_DEV_ANY_TRAINER=1). */
	anyTrainer?: boolean;
}

type Mode =
	| 'idle'
	| 'host-offering'
	| 'host-waiting'
	| 'host-setup'
	| 'battle'
	| 'host-exit'
	| 'guest-prompt'
	| 'guest-stashing'
	| 'guest-picking'
	| 'guest-loading';

const TRAINER = 0x8;
/**
 * BATTLE_TYPE_IS_MASTER: set by battle init, and left set (with TRAINER) after every trainer battle.
 * A fresh trainer setup writes TRAINER alone, so TRAINER without IS_MASTER is a setup in progress
 * (docs/research/battle-spike.md, E12 addendum).
 */
const IS_MASTER = 0x4;
const TAG_BITS = 0x400001;
const SETUP_FRAMES = 3000;
const LOAD_FRAMES = 600;
const CATCH_UP_BEHIND = 8;
const WIN = 1;
const BACK = 'Your game is back to just before it.';
const NOT_COUNTED = `The battle was called off. ${BACK}`;
/** mGBA's fake-epoch clock reads epoch + frameCounter × (cycles per frame / clock rate). */
const FRAME_MS = (280896 * 1000) / 16777216;
const ENDED_TEXT: Record<number, string> = {
	1: 'Won together!',
	2: 'Lost. Your Pokémon are home.'
};
const TERMINAL = new Set([
	BattleState.COMPLETED,
	BattleState.CANCELLED,
	BattleState.FAILED,
	BattleState.DISCONNECTED
]);
const BEFORE_ACTIVE = new Set([BattleState.REQUESTED, BattleState.ACCEPTED, BattleState.PREPARING]);

const u32 = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const leaderName = (gym: number) =>
	GYM_LEADERS.find((l) => l.gym === gym)?.name ?? 'the gym leader';
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class BattleClient {
	ui: BattleUi = $state({ kind: 'none' });

	#mode: Mode = $state('idle');
	#role: Side | null = null;
	#battleId = '';
	#trainerId = 0;
	#cancelWhenKnown = false;
	/** Host: this battle setup was offered (or isn't a gym), so don't ask again until the overworld. */
	#offered = false;
	#preBattle: Uint8Array | null = null;
	#setupStarted = false;
	#stash: Uint8Array | null = null;
	#party: Uint8Array[] = [];
	#rules: GuestExpRules | null = null;
	#assembler: StartAssembler | null = null;
	#session: BattleSession | null = null;
	/** Guest: partner inputs and checksums that arrive while the start is still loading. */
	#early: ({ input: [number, number[]] } | { sum: [number, Uint8Array] })[] = [];
	/** Guest: start chunks being checked, and whether the server already said ACTIVE. */
	#adding = 0;
	#activeSeen = false;
	/** A final status arrived; its ending waits in the queue. Nothing may move the battle on meanwhile. */
	#closing = false;
	/** Every emulator change during a battle runs here, one at a time: MgbaCore refuses a load mid-step. */
	#queue: Promise<void> = Promise.resolve();
	#writes: ReturnType<typeof createBattleWrites> | null = null;
	#report: BattleWritesReport = { needsPick: false, pickOptions: [] };
	#switchPick: number | null = null;
	#graceMs = 0;
	#graceAt = 0;
	#evolutions: { slot: number; target: number }[] = [];
	#wasOffline = false;
	#guestCount = 0;
	/** What this client did to the emulator: nothing, a free-running pause, or stepped mode. */
	#held: 'none' | 'paused' | 'stepped' = 'none';

	constructor(private readonly deps: BattleClientDeps) {
		deps.net.on((env) => this.#receive(env));
		deps.net.onState((s) => {
			if (s !== 'online') {
				this.#wasOffline = true;
				return;
			}
			if (!this.#wasOffline) return;
			this.#wasOffline = false;
			const session = this.#session;
			if (session && (session.phase === 'battling' || session.phase === 'ready'))
				this.#send('battleResume', {
					battleId: this.#battleId,
					nextFrame: session.nextRemoteFrame
				});
		});
	}

	#serial(fn: () => Promise<void>): Promise<void> {
		const run = this.#queue.then(fn);
		this.#queue = run.catch(() => {});
		return run;
	}

	/** No battle in progress or being offered: other features may write to memory. */
	get idle(): boolean {
		return this.#mode === 'idle';
	}

	/** The app hands the frame loop to tickBattle while true. */
	get running(): boolean {
		return this.#mode === 'host-setup' || this.#mode === 'battle' || this.#mode === 'host-exit';
	}

	// ── free-running ───────────────────────────────────────────────────────────

	/** Free-running display frame: host detection by peekBytes; guest prompt at a safe point. */
	onDisplayFrame(): void {
		const { emu } = this.deps;
		if (this.#mode === 'guest-stashing') {
			if (isSafePoint((a, n) => emu.readBytes(a, n))) void this.#stashAndAccept();
			return;
		}
		if (this.#evolutions.length && this.#mode === 'idle') {
			const read = (a: number, n: number) => emu.readBytes(a, n);
			if (isSafePoint(read)) {
				const next = this.#evolutions.shift()!;
				triggerEvolution(read, (a, d) => emu.writeBytes(a, d), next.slot, next.target);
			}
			return;
		}
		if (this.#mode !== 'idle') return;
		const flags = u32(emu.peekBytes(candidate('gBattleTypeFlags').address, 4));
		const callback2 = u32(emu.peekBytes(candidate('gMain').address + 4, 4));
		const setupInProgress = (flags & TRAINER) !== 0 && (flags & IS_MASTER) === 0;
		if (this.#offered) {
			if (callback2 === codeAnchor('CB2_Overworld') && !setupInProgress) this.#offered = false;
			return;
		}
		if (!setupInProgress || (flags & TAG_BITS) === TAG_BITS) return;
		if (callback2 === codeAnchor('BattleMainCB2')) return;
		const partner = this.deps.partner();
		if (!partner?.online) return;
		const trainer = emu.readBytes(candidate('gTrainerBattleOpponent_A').address, 2);
		const trainerId = trainer[0] | (trainer[1] << 8);
		const gym = gymForTrainer(trainerId) ?? (this.deps.anyTrainer ? 0 : null);
		if (gym === null) {
			this.#offered = true; // not a gym leader: nothing to offer for this setup
			return;
		}
		void this.#offer(trainerId, gym, partner.name);
	}

	async #offer(trainerId: number, gym: number, partner: string): Promise<void> {
		const { emu } = this.deps;
		this.#mode = 'host-offering';
		this.#role = 'host';
		this.#trainerId = trainerId;
		this.#offered = true;
		this.#pause();
		try {
			this.#preBattle = await emu.saveStateBytes();
		} catch {
			this.#resetHost();
			return;
		}
		this.#mode = 'host-waiting';
		this.#send('battleRequest', { trainerId });
		this.ui = { kind: 'host-waiting', partner, leader: leaderName(gym) };
	}

	fightAlone(): void {
		if (this.#role !== 'host' || (this.#mode !== 'host-waiting' && this.#mode !== 'host-offering'))
			return;
		if (this.#battleId)
			this.#send('battleCancel', { battleId: this.#battleId, reason: 'fight alone' });
		else this.#cancelWhenKnown = true;
		this.#resetHost();
	}

	accept(): void {
		if (this.ui.kind !== 'guest-prompt' || !this.ui.canJoin) return;
		this.#mode = 'guest-stashing';
		this.ui = { kind: 'loading', text: 'Finishing what you’re doing…' };
	}

	decline(): void {
		if (this.#mode !== 'guest-prompt' && this.#mode !== 'guest-stashing') return;
		this.#send('battleDecline', { battleId: this.#battleId });
		this.#clear();
	}

	pick(slots: number[]): void {
		if (this.#mode !== 'guest-picking' || !this.#rules) return;
		const allowed = pickable(this.#party);
		if (
			slots.length < 1 ||
			slots.length > allowed.maxPick ||
			slots.some((x, i) => slots.indexOf(x) !== i) ||
			!slots.every((s) => allowed.slots.includes(s))
		)
			return;
		const mons = slots.map((s) => this.#party[s].slice());
		this.#mode = 'guest-loading';
		this.#assembler = new StartAssembler();
		this.#guestCount = mons.length;
		this.#send('battlePrepare', {
			battleId: this.#battleId,
			mons,
			rules: { levelCap: this.#rules.levelCap ?? 0, gameClear: this.#rules.gameClear }
		});
		this.ui = { kind: 'loading', text: 'Loading the battle…' };
	}

	switchPick(slot: number): void {
		if (this.#role === 'guest' && this.#report.pickOptions.includes(slot)) this.#switchPick = slot;
	}

	/** Clears an 'ended' message. */
	dismiss(): void {
		if (this.ui.kind === 'ended') this.ui = { kind: 'none' };
	}

	#pause(): void {
		if (this.#held === 'none') this.deps.emu.pause();
		if (this.#held === 'none') this.#held = 'paused';
	}

	#step(): void {
		const { emu } = this.deps;
		if (this.#held === 'stepped') return;
		// A paused core would never take a step: resume, then freeze, in one synchronous turn.
		emu.resume();
		emu.setStepped(true);
		this.#held = 'stepped';
	}

	/** Gives the emulator back to the player, free-running. */
	#release(): void {
		const { emu } = this.deps;
		if (this.#held === 'stepped') {
			emu.setKeys(0);
			emu.setStepped(false);
		}
		if (this.#held !== 'none') emu.resume();
		this.#held = 'none';
	}

	async #stashAndAccept(): Promise<void> {
		const { emu } = this.deps;
		this.#mode = 'guest-picking'; // no second stash while this one runs
		const id = this.#battleId;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		this.#pause();
		try {
			this.#stash = await emu.saveStateBytes();
			const save = emu.exportSave();
			if (save) await this.deps.backup(save, 'before-battle');
			this.#party = readSlots(read, 0, 6);
			this.#rules = readGuestRules(read);
		} catch (e) {
			if (this.#battleId !== id || this.#closing) return; // called off meanwhile; the queued #finish lets go
			this.#send('battleDecline', { battleId: this.#battleId });
			this.#release();
			this.#clear();
			this.ui = { kind: 'ended', text: `Couldn’t get ready: ${errorText(e)}` };
			return;
		}
		if (this.#battleId !== id || this.#closing) return; // called off while stashing; the queued #finish lets go
		this.#send('battleAccept', { battleId: this.#battleId });
		const p = pickable(this.#party);
		this.ui = { kind: 'guest-picking', slots: p.slots, maxPick: p.maxPick };
	}

	// ── stepped ───────────────────────────────────────────────────────────────

	/** Stepped display frame while a battle runs. */
	tickBattle(): Promise<void> {
		return this.#serial(() => this.#tick());
	}

	async #tick(): Promise<void> {
		if (this.#mode === 'host-exit') return this.#exitStep();
		const session = this.#session;
		if (this.#mode !== 'battle' || !session) return;
		const before = session.phase;
		await session.tick();
		if (session.phase === 'stopped' && before !== 'stopped')
			this.#send('battleAbort', { battleId: this.#battleId, reason: session.error });
		if (this.#report.needsPick === false) this.#switchPick = null;
		this.#updateBattleUi();
	}

	#updateBattleUi(): void {
		const session = this.#session;
		if (!session || this.#mode !== 'battle') return;
		if (session.phase === 'ended' || session.phase === 'stopped') {
			this.ui = { kind: 'loading', text: 'Waiting for the result…' };
			return;
		}
		if (this.#role === 'guest' && this.#report.needsPick) {
			this.ui = { kind: 'switch-pick', options: [...this.#report.pickOptions] };
			return;
		}
		const exec = u32(this.deps.emu.readBytes(candidate('gBattleExecBuffer').address, 4));
		const partner = this.deps.partner()?.name ?? 'your partner';
		const left = Math.max(0, this.#graceMs - (this.deps.now() - this.#graceAt));
		this.ui = {
			kind: 'battling',
			turn: ownerOf(exec) === this.#role ? 'me' : 'partner',
			partner,
			bagOwner: this.#role === 'host' ? this.deps.me().name : partner,
			partnerGraceS: Math.ceil(left / 1000),
			behind: session.backlog > CATCH_UP_BEHIND
		};
	}

	/** Host, after the outcome: the host's own game runs on, without the guest's level-ups. */
	async #exitStep(): Promise<void> {
		const { emu } = this.deps;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		emu.setKeys(this.deps.keys());
		await emu.stepFrames(1);
		clearGuestLevelUps(read, (a, d) => emu.writeBytes(a, d));
		if (readBattleSnapshot(read, 0).callback2 === codeAnchor('BattleMainCB2')) return;
		this.#release();
		this.#clear();
	}

	// ── messages ──────────────────────────────────────────────────────────────

	/** Plain objects; protobuf-es fills in the message type when it encodes. */
	#send(c: NonNullable<Envelope['payload']['case']>, value: Record<string, unknown>): void {
		this.deps.net.send({ case: c, value } as never);
	}

	#receive(env: Envelope): void {
		const p = env.payload;
		switch (p.case) {
			case 'battleStatus':
				return this.#onStatus(p.value);
			case 'battlePrepare':
				if (this.#role === 'host' && p.value.battleId === this.#battleId)
					void this.#serial(() => this.#onPrepare(p.value.mons, p.value.rules));
				return;
			case 'battleStart':
				if (this.#role === 'guest' && p.value.battleId === this.#battleId)
					void this.#onStart(p.value);
				return;
			case 'battleInput':
				if (p.value.battleId !== this.#battleId) return;
				if (this.#session) this.#session.receiveInput(p.value.firstFrame, [...p.value.keys]);
				else if (this.#mode === 'guest-loading')
					this.#early.push({ input: [p.value.firstFrame, [...p.value.keys]] });
				return;
			case 'battleChecksum':
				if (p.value.battleId !== this.#battleId) return;
				if (this.#session) this.#checksum(p.value.frame, p.value.sha1);
				else if (this.#mode === 'guest-loading')
					this.#early.push({ sum: [p.value.frame, p.value.sha1] });
				return;
		}
	}

	#checksum(frame: number, sha1: Uint8Array): void {
		if (sha1.length !== 20) this.#session?.stop('Partner sent a malformed checksum');
		else this.#session?.receiveChecksum(frame, toHex(sha1));
	}

	#onStatus(st: BattleStatus): void {
		const me = this.deps.me().userId;
		const mine = st.hostUserId === me ? 'host' : st.guestUserId === me ? 'guest' : null;
		if (!mine) return;
		if (st.partnerGraceMs > 0 || this.#graceMs > 0) {
			this.#graceMs = st.partnerGraceMs;
			this.#graceAt = this.deps.now();
		}
		if (st.battleId !== this.#battleId) {
			if (TERMINAL.has(st.state)) return;
			// Our own request, now named by the server.
			if (
				mine === 'host' &&
				st.state === BattleState.REQUESTED &&
				!this.#battleId &&
				(this.#mode === 'host-waiting' || this.#cancelWhenKnown)
			) {
				this.#battleId = st.battleId;
				if (this.#cancelWhenKnown) {
					this.#cancelWhenKnown = false;
					this.#send('battleCancel', { battleId: st.battleId, reason: 'fight alone' });
					this.#battleId = '';
				}
				return;
			}
			if (mine === 'guest' && st.state === BattleState.REQUESTED && this.#mode === 'idle')
				return this.#prompt(st);
			// A battle this page knows nothing about: the page was reloaded mid-battle.
			if (BEFORE_ACTIVE.has(st.state))
				this.#send('battleCancel', { battleId: st.battleId, reason: 'reloaded' });
			else {
				this.#send('battleAbort', { battleId: st.battleId, reason: 'reloaded' });
				if (this.#mode === 'idle')
					this.ui = {
						kind: 'ended',
						text: 'Your co-op battle was called off when this page reloaded.'
					};
			}
			return;
		}
		if (TERMINAL.has(st.state)) {
			const ending = st.state === BattleState.COMPLETED ? 'completed' : 'not-completed';
			const text = this.#calledOffText(st.reason);
			this.#closing = true;
			void this.#serial(() => this.#finish(ending, text));
			return;
		}
		if (st.state === BattleState.ACTIVE && this.#mode === 'guest-loading') {
			this.#activeSeen = true;
			this.#abortIfStartIncomplete();
		}
		if (this.#trainerId === 0) this.#trainerId = st.trainerId;
		this.#updateBattleUi();
	}

	/** What a not-counted ending says: who left, if anyone did. */
	#calledOffText(reason: string): string {
		const me = this.#role;
		if (!me) return NOT_COUNTED;
		const them = me === 'host' ? 'guest' : 'host';
		if (reason === `${me} disconnected`)
			return `You were offline too long, so the battle was called off. ${BACK}`;
		if (
			reason === 'reloaded' ||
			reason === `${them} disconnected` ||
			reason === `${them} left the room`
		)
			return `${this.deps.partner()?.name ?? 'Your partner'} left the battle. ${BACK}`;
		return NOT_COUNTED;
	}

	/** Guest: the server relayed every chunk before ACTIVE, so a start still missing parts never completes. */
	#abortIfStartIncomplete(): void {
		if (this.#mode !== 'guest-loading' || !this.#activeSeen || this.#adding > 0 || !this.#assembler)
			return;
		this.#refuseStart('start state incomplete');
	}

	/** Guest: the start can't be used. Abort (CANCELLED or FAILED, as the server sees it) and go home. */
	#refuseStart(reason: string): void {
		this.#assembler = null;
		this.#send('battleAbort', { battleId: this.#battleId, reason });
		void this.#serial(async () => {
			await this.#loadStash();
			this.#release();
			this.#clear();
			this.ui = { kind: 'ended', text: NOT_COUNTED };
		});
	}

	#prompt(st: BattleStatus): void {
		const read = (a: number, n: number) => this.deps.emu.readBytes(a, n);
		const party = readSlots(read, 0, 6);
		const p = pickable(party);
		this.#mode = 'guest-prompt';
		this.#role = 'guest';
		this.#battleId = st.battleId;
		this.#trainerId = st.trainerId;
		this.ui = {
			kind: 'guest-prompt',
			host: this.deps.partner()?.name ?? 'Your partner',
			leader: leaderName(st.gym),
			canJoin: p.maxPick > 0,
			reason: p.reason
		};
	}

	// ── host setup ────────────────────────────────────────────────────────────

	async #onPrepare(
		mons: Uint8Array[],
		rules: { levelCap: number; gameClear: boolean } | undefined
	) {
		if (this.#mode !== 'host-waiting') return;
		const refuse = (reason: string) => {
			this.#send('battleCancel', { battleId: this.#battleId, reason });
			this.#resetHost();
		};
		if (mons.length < 1 || mons.length > 3) return refuse(`The guest sent ${mons.length} Pokémon`);
		for (const m of mons) {
			const c = checkGuestMon(m);
			if (!c.ok) return refuse(c.reason);
		}
		if (!rules) return refuse('The guest sent no rules');
		const r = checkGuestRules(rules);
		if (!r.ok) return refuse(r.reason);
		this.#mode = 'host-setup';
		this.ui = { kind: 'loading', text: 'Setting up the battle…' };
		try {
			await this.#hostSetup(mons, {
				levelCap: rules.levelCap === 0 ? null : rules.levelCap,
				gameClear: rules.gameClear
			});
		} catch (e) {
			// Called off meanwhile: the ending in the queue says why; only the game goes back here.
			if (!this.#closing)
				this.#send('battleCancel', { battleId: this.#battleId, reason: errorText(e) });
			await this.#rollbackHost();
			this.ui = { kind: 'ended', text: NOT_COUNTED };
		}
	}

	async #hostSetup(mons: Uint8Array[], rules: GuestExpRules): Promise<void> {
		const { emu } = this.deps;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		const write = (a: number, d: Uint8Array) => emu.writeBytes(a, d);
		const step = async () => {
			if (this.#closing) throw new Error('called off');
			emu.setKeys(0);
			await emu.stepFrames(1);
		};
		this.#step();
		this.#setupStarted = true;
		if (!tryConvertToTag(readBattleSnapshot(read, 0), write))
			throw new Error('The battle had already started');
		for (let f = 0; f < SETUP_FRAMES; f++) {
			if (readBattleSnapshot(read, 0).callback2 === codeAnchor('BattleMainCB2')) break;
			await step();
		}
		if (readBattleSnapshot(read, 0).callback2 !== codeAnchor('BattleMainCB2'))
			throw new Error('The battle never started');
		injectGuestMons(write, mons);
		const leadSpecies = mons[0][0x20] | (mons[0][0x21] << 8);
		let handedOver = false;
		for (let i = 0; i < LOAD_FRAMES && readBattleSnapshot(read, 0).battleMonSpecies[2] === 0; i++) {
			handedOver =
				giveBank2ToHuman(readBattleSnapshot(read, 0), write, UNBOUND_PARTNER_IDLE) || handedOver;
			await step();
		}
		const snap = readBattleSnapshot(read, 0);
		if ((snap.battleTypeFlags & TAG_BITS) !== TAG_BITS) throw new Error('Not a tag battle');
		giveBank2ToHuman(snap, write, UNBOUND_PARTNER_IDLE);
		if (!handedOver && snap.controllers[2] !== codeAnchor('PlayerBufferRunCommand'))
			throw new Error('The guest’s side was never handed over');
		const fighting = checkGuestFighting(snap, leadSpecies);
		if (!fighting.pass)
			throw new Error(`The guest’s Pokémon isn’t fighting (${fighting.observed})`);
		const state = await emu.saveStateBytes();
		await emu.loadStateBytes(state);
		// The game's clock reads now at this frame (frameCounter is in the state, so the guest agrees).
		const wall = (this.deps.wallNow ?? Date.now)();
		const epochMs = Math.round(wall - emu.frameCount() * FRAME_MS);
		emu.setRtcFakeEpoch(epochMs);
		const chunks = await splitStart(state, epochMs);
		if (this.#closing) throw new Error('called off');
		this.#startSession('host', rules, mons.length, this.deps.partner()?.name ?? '');
		for (const c of chunks)
			this.#send('battleStart', { battleId: this.#battleId, ...c, epochMs: BigInt(c.epochMs) });
		this.#session!.begin();
		this.#updateBattleUi();
	}

	#startSession(role: Side, rules: GuestExpRules, guestCount: number, guestName: string): void {
		const { emu } = this.deps;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		const write = (a: number, d: Uint8Array) => emu.writeBytes(a, d);
		this.#writes = createBattleWrites({
			read,
			write,
			rules,
			guestCount,
			guestName: encodeName(guestName),
			partnerName: partnerNames(read)[0] ?? null
		});
		this.#report = { needsPick: false, pickOptions: [] };
		this.#switchPick = null;
		this.#session = new BattleSession(role, {
			emu,
			now: () => this.deps.now(),
			corruptChecksumAt: this.deps.corruptChecksumAt,
			localWord: () =>
				packKeys(
					this.deps.keys() & 0x3ff,
					role === 'guest' && this.#report.needsPick ? this.#switchPick : null
				),
			afterFrame: (frame, word) => {
				this.#report = this.#writes!.afterFrame(frame, word);
			},
			transport: {
				sendInput: (firstFrame, keys) =>
					this.#send('battleInput', { battleId: this.#battleId, firstFrame, keys }),
				sendChecksum: (frame, sha1) =>
					this.#send('battleChecksum', { battleId: this.#battleId, frame, sha1: fromHex(sha1) }),
				sendResult: (r) =>
					this.#send('battleResult', {
						battleId: this.#battleId,
						outcome: r.outcome,
						trainerId: this.#trainerId,
						endFrame: r.endFrame,
						slotsSha256: fromHex(r.slotsSha256)
					})
			}
		});
		this.#mode = 'battle';
	}

	// ── guest start ───────────────────────────────────────────────────────────

	async #onStart(c: {
		index: number;
		count: number;
		totalSize: number;
		sha256: Uint8Array;
		epochMs: bigint;
		data: Uint8Array;
	}): Promise<void> {
		const assembler = this.#assembler;
		if (this.#mode !== 'guest-loading' || !assembler) return;
		let done: { state: Uint8Array; epochMs: number } | null;
		this.#adding++;
		try {
			const epochMs = Number(c.epochMs);
			if (!Number.isSafeInteger(epochMs)) throw new Error('Bad start clock');
			done = await assembler.add({ ...c, epochMs });
		} catch {
			if (this.#assembler === assembler) this.#refuseStart('start state damaged');
			return;
		} finally {
			this.#adding--;
		}
		if (this.#assembler !== assembler) return;
		if (!done) return this.#abortIfStartIncomplete();
		this.#assembler = null;
		const id = this.#battleId;
		const start = done;
		await this.#serial(async () => {
			if (this.#mode !== 'guest-loading' || this.#battleId !== id) return;
			const { emu } = this.deps;
			this.#step();
			await emu.loadStateBytes(start.state);
			emu.setRtcFakeEpoch(start.epochMs);
			this.#startSession('guest', this.#rules!, this.#guestCount, this.deps.me().name);
			// The host began when it sent the start: what it sent meanwhile goes in before the first frame.
			for (const e of this.#early.splice(0))
				if ('input' in e) this.#session!.receiveInput(...e.input);
				else this.#checksum(...e.sum);
			this.#session!.begin();
			this.#updateBattleUi();
		});
	}

	// ── after the battle ──────────────────────────────────────────────────────

	async #finish(ending: Ending, calledOff = NOT_COUNTED): Promise<void> {
		try {
			await this.#end(ending, calledOff);
		} catch (e) {
			// Whatever failed, never leave the game frozen in stepped mode.
			try {
				this.#release();
			} catch {
				/* the core is gone; a reload is the way back */
			}
			this.#clear();
			this.ui = { kind: 'ended', text: `The battle couldn’t be closed cleanly (${errorText(e)}).` };
		}
	}

	async #end(ending: Ending, calledOff: string): Promise<void> {
		const session = this.#session;
		const role = this.#role;
		const reached = session?.phase === 'ended';
		if (!role) return this.#clear();
		const action = afterBattleAction(role, reached, ending);
		const outcomeText = ENDED_TEXT[session?.outcome ?? 0] ?? NOT_COUNTED;
		switch (action.kind) {
			case 'host-continue':
				this.#session = null;
				this.#mode = 'host-exit';
				this.ui = { kind: 'ended', text: outcomeText };
				return;
			case 'host-rollback': {
				const hadBattle = this.#setupStarted;
				await this.#rollbackHost();
				this.ui = hadBattle ? { kind: 'ended', text: calledOff } : { kind: 'none' };
				return;
			}
			case 'guest-restore-only': {
				const hadStash = this.#stash !== null;
				await this.#loadStash();
				this.#release();
				this.#clear();
				this.ui = hadStash ? { kind: 'ended', text: calledOff } : { kind: 'none' };
				return;
			}
			case 'guest-restore-and-write-back': {
				const back = (session?.endSlots ?? []).filter((m) => m.some((b) => b !== 0));
				await this.#loadStash();
				// Written before the game runs again, so no frame sees the half-restored party.
				const text = this.#writeBackGuest(
					back,
					session?.outcome === WIN ? ENDED_TEXT[WIN] : outcomeText
				);
				this.#release();
				this.#clear();
				this.ui = { kind: 'ended', text };
				return;
			}
		}
	}

	/** Guest: copy the returned Pokémon into my own party, then start the first evolution. */
	#writeBackGuest(back: Uint8Array[], text: string): string {
		const { emu } = this.deps;
		const read = (a: number, n: number) => emu.readBytes(a, n);
		const write = (a: number, d: Uint8Array) => emu.writeBytes(a, d);
		const party = candidate('gPlayerParty').address;
		const own = readSlots(read, 0, 6);
		let merged: Uint8Array[];
		try {
			merged = writeBack(own, back);
		} catch (e) {
			return `Your Pokémon couldn’t be brought back (${errorText(e)}). Your game is back to just before the battle.`;
		}
		merged.forEach((m, i) => write(party + i * 100, m));
		const evos = evolutionsToRun(own, merged, read);
		const first = evos.shift();
		if (first) triggerEvolution(read, write, first.slot, first.target);
		this.#evolutions = evos;
		return text;
	}

	/** Guest: back to my own world, still held (paused or stepped). */
	async #loadStash(): Promise<void> {
		const stash = this.#stash;
		this.#session = null;
		if (stash) await this.deps.emu.loadStateBytes(stash);
	}

	async #rollbackHost(): Promise<void> {
		const pre = this.#preBattle;
		this.#session = null;
		if (this.#setupStarted && pre) await this.deps.emu.loadStateBytes(pre);
		this.#release();
		this.#clear();
		this.#offered = true;
	}

	#resetHost(): void {
		this.#release();
		this.#clear();
		this.#offered = true;
		this.ui = { kind: 'none' };
	}

	#clear(): void {
		this.#mode = 'idle';
		this.#role = null;
		this.#battleId = '';
		this.#trainerId = 0;
		this.#preBattle = null;
		this.#setupStarted = false;
		this.#stash = null;
		this.#party = [];
		this.#rules = null;
		this.#assembler = null;
		this.#session = null;
		this.#writes = null;
		this.#report = { needsPick: false, pickOptions: [] };
		this.#switchPick = null;
		this.#graceMs = 0;
		this.#guestCount = 0;
		this.#early = [];
		this.#activeSeen = false;
		this.#closing = false;
	}
}
