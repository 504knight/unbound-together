import { describe, expect, it } from 'vitest';
import type { Envelope } from '../net/codec';
import { BattleState } from '../net/gen/unbound/v1/battle_pb';
import { candidate, codeAnchor } from '../game/symbols';
import { BattleClient, type BattleClientDeps } from './battle-client.svelte';
import { fakeBus } from './fake-bus.test-util';
import { CHUNK, splitStart } from './start-chunks';
import { packKeys, unpackKeys } from './turn-lockstep';

const FLAGS = candidate('gBattleTypeFlags').address;
const CB2 = candidate('gMain').address + 4;
const OPPONENT = candidate('gTrainerBattleOpponent_A').address;
const OUTCOME = candidate('gBattleOutcome').address;
const PARTY = candidate('gPlayerParty').address;
const MONS = candidate('gBattleMons').address;
const FUNCS = candidate('gBattlerControllerFuncs').address;
const EXEC = candidate('gBattleExecBuffer').address;
const SCRIPT_LOCK = candidate('sScriptContext2Enabled').address;
const LEVELED_UP = 0x3004fd4;
const BATTLE_MAIN = codeAnchor('BattleMainCB2');
const OVERWORLD = codeAnchor('CB2_Overworld');
const PARTNER_IDLE = 0x089fb8ed;
const TRAINER = 0x8;
const MIRSKLE = 0x006;
const KELLY = 0x002;

function mon(personality: number, species = 25, hp = 20) {
	const b = new Uint8Array(100);
	const v = new DataView(b.buffer);
	v.setUint32(0, personality, true);
	v.setUint32(4, 0x5555, true);
	v.setUint16(0x20, species, true);
	b[0x54] = 10;
	v.setUint16(0x56, hp, true);
	v.setUint16(0x58, 30, true);
	return b;
}

function fakeEmu() {
	const bus = fakeBus();
	const calls: string[] = [];
	let frames = 0;
	let onStep: (frame: number, keys: number) => void = () => {};
	let keys = 0;
	const encode = () => new TextEncoder().encode(JSON.stringify([...bus.mem.entries()]));
	const emu = {
		readBytes: bus.read,
		peekBytes: bus.read,
		writeBytes: bus.write,
		setStepped: (on: boolean) => calls.push(`stepped:${on}`),
		stepFrames: (n: number) => {
			for (let i = 0; i < n; i++) onStep(++frames, keys);
			return Promise.resolve();
		},
		frameCount: () => frames,
		setKeys: (m: number) => (keys = m),
		setRtcFakeEpoch: (e: number) => calls.push(`epoch:${e}`),
		saveStateBytes: () => Promise.resolve(encode()),
		loadStateBytes: (s: Uint8Array) => {
			bus.mem.clear();
			for (const [k, v] of JSON.parse(new TextDecoder().decode(s)) as [number, number][])
				bus.mem.set(k, v);
			calls.push('load');
			return Promise.resolve();
		},
		pause: () => calls.push('pause'),
		resume: () => calls.push('resume'),
		exportSave: () => Uint8Array.of(1, 2, 3)
	};
	return {
		bus,
		calls,
		emu,
		setOnStep: (f: typeof onStep) => (onStep = f)
	};
}

function fakeNet() {
	const sent: Envelope['payload'][] = [];
	const listeners: ((e: Envelope) => void)[] = [];
	const stateListeners: ((s: string) => void)[] = [];
	return {
		sent,
		net: {
			state: 'online',
			send: (p: Envelope['payload']) => sent.push(p),
			on: (f: (e: Envelope) => void) => (listeners.push(f), () => {}),
			onState: (f: (s: string) => void) => (stateListeners.push(f), () => {})
		},
		push: (payload: Envelope['payload']) =>
			listeners.forEach((f) => f({ seq: 0n, payload } as Envelope)),
		setState: (s: string) => stateListeners.forEach((f) => f(s)),
		of: <C extends NonNullable<Envelope['payload']['case']>>(c: C) =>
			sent
				.filter((p) => p.case === c)
				.map((p) => p.value as Extract<Envelope['payload'], { case: C }>['value'])
	};
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Steps finish only when the test says so; loads and mode changes mid-step throw, as in MgbaCore. */
function deferSteps(t: { emu: ReturnType<typeof fakeEmu>['emu'] }) {
	let stepping = false;
	let finish = () => {};
	const { stepFrames, loadStateBytes, setStepped } = t.emu;
	t.emu.stepFrames = (n: number) => {
		stepping = true;
		return new Promise<void>((r) => {
			finish = () => {
				stepping = false;
				void stepFrames(n).then(r);
			};
		});
	};
	t.emu.loadStateBytes = (b: Uint8Array) =>
		stepping ? Promise.reject(new Error('A step is in flight')) : loadStateBytes(b);
	t.emu.setStepped = (on: boolean) => {
		if (stepping) throw new Error('A step is in flight');
		return setStepped(on);
	};
	return { finishStep: () => finish() };
}

function setup(
	role: 'host' | 'guest',
	opts: { partnerOnline?: boolean; anyTrainer?: boolean; now?: number } = {}
) {
	const e = fakeEmu();
	const n = fakeNet();
	const backups: string[] = [];
	const me = role === 'host' ? { userId: 'H', name: 'Ash' } : { userId: 'G', name: 'Misty' };
	const partner = role === 'host' ? { userId: 'G', name: 'Misty' } : { userId: 'H', name: 'Ash' };
	let held = 0;
	const deps: BattleClientDeps = {
		emu: e.emu as never,
		net: n.net as never,
		me: () => me,
		partner: () => ({ ...partner, online: opts.partnerOnline ?? true }),
		now: () => 0,
		wallNow: () => opts.now ?? 1_767_225_600_000,
		keys: () => held,
		anyTrainer: opts.anyTrainer,
		backup: (_b, reason) => {
			backups.push(reason);
			return Promise.resolve();
		}
	};
	const client = new BattleClient(deps);
	return { ...e, ...n, client, backups, me, partner, hold: (k: number) => (held = k) };
}

const status = (s: {
	state: BattleState;
	id?: string;
	trainer?: number;
	gym?: number;
	reason?: string;
	grace?: number;
}): Envelope['payload'] => ({
	case: 'battleStatus',
	value: {
		battleId: s.id ?? 'b1',
		state: s.state,
		trainerId: s.trainer ?? MIRSKLE,
		gym: s.gym ?? 1,
		hostUserId: 'H',
		guestUserId: 'G',
		reason: s.reason ?? '',
		partnerGraceMs: s.grace ?? 0
	} as never
});

/** The host's game paused in a gym leader's battle setup. */
const IS_MASTER = 0x4;

function gymSetup(t: ReturnType<typeof setup>, trainer = MIRSKLE) {
	t.bus.u32(FLAGS, TRAINER);
	t.bus.u32(CB2, 0x08000123);
	t.bus.u16(OPPONENT, trainer);
}

async function requested(t: ReturnType<typeof setup>) {
	gymSetup(t);
	t.client.onDisplayFrame();
	await flush();
	t.push(status({ state: BattleState.REQUESTED }));
}

/** Host: scripts the setup frames: battle loop on frame 2, bank 2 loaded once the guest is in. */
function scriptHostSetup(t: ReturnType<typeof setup>, outcomeAt = 0) {
	let loopAt = -1;
	t.setOnStep((f) => {
		if (f === 2) {
			t.bus.u32(CB2, BATTLE_MAIN);
			t.bus.u32(FUNCS + 8, PARTNER_IDLE);
			loopAt = f;
		}
		if (loopAt > 0 && f > loopAt + 1) {
			const species = t.bus.read(PARTY + 300 + 0x20, 2);
			t.bus.write(MONS + 2 * 0x58, species);
		}
		if (outcomeAt && f >= outcomeAt) t.bus.u8(OUTCOME, 1);
	});
}

async function prepared(t: ReturnType<typeof setup>, outcomeAt = 0) {
	await requested(t);
	t.push(status({ state: BattleState.ACCEPTED }));
	scriptHostSetup(t, outcomeAt);
	t.push({
		case: 'battlePrepare',
		value: {
			battleId: 'b1',
			mons: [mon(0x111, 346), mon(0x222, 346)],
			rules: { levelCap: 20, gameClear: false }
		} as never
	});
	for (let i = 0; i < 20 && t.of('battleStart').length === 0; i++) await flush();
	t.push(status({ state: BattleState.ACTIVE }));
}

describe('battle client', () => {
	it('host flow: a gym leader with the partner online pauses and requests', async () => {
		const t = setup('host');
		gymSetup(t);
		t.client.onDisplayFrame();
		await flush();
		expect(t.calls).toContain('pause');
		expect(t.of('battleRequest')).toEqual([{ trainerId: MIRSKLE }]);
		expect(t.client.ui).toEqual({ kind: 'host-waiting', partner: 'Misty', leader: 'Mirskle' });
	});

	it('host flow: a non-gym trainer, or the partner offline, changes nothing', async () => {
		const kelly = setup('host');
		gymSetup(kelly, KELLY);
		kelly.client.onDisplayFrame();
		await flush();
		const offline = setup('host', { partnerOnline: false });
		gymSetup(offline);
		offline.client.onDisplayFrame();
		await flush();
		for (const t of [kelly, offline]) {
			expect(t.sent).toEqual([]);
			expect(t.calls).not.toContain('pause');
			expect(t.client.ui).toEqual({ kind: 'none' });
		}
	});

	it('host flow: with the dev anyTrainer flag any trainer is offered', async () => {
		const t = setup('host', { anyTrainer: true });
		gymSetup(t, KELLY);
		t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleRequest')).toEqual([{ trainerId: KELLY }]);
		expect(t.client.ui).toEqual({
			kind: 'host-waiting',
			partner: 'Misty',
			leader: 'the gym leader'
		});
	});

	it('host flow: flags left over from an earlier battle are not a new setup', async () => {
		const t = setup('host');
		// A save loaded on the overworld after any trainer battle: TRAINER | IS_MASTER, last opponent.
		t.bus.u32(FLAGS, TRAINER | IS_MASTER);
		t.bus.u32(CB2, OVERWORLD);
		t.bus.u16(OPPONENT, MIRSKLE);
		for (let i = 0; i < 3; i++) t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleRequest')).toEqual([]);
		expect(t.calls).not.toContain('pause');
	});

	it('host flow: a declined or rolled-back battle is never offered again', async () => {
		const t = setup('host');
		await requested(t);
		t.push(status({ state: BattleState.CANCELLED, reason: 'declined' }));
		await flush();
		expect(t.calls).toContain('resume');
		for (let i = 0; i < 3; i++) t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleRequest')).toHaveLength(1);
		// The battle exits to the overworld, its flags left over (TRAINER | IS_MASTER, as the game
		// leaves them); the next setup is offered again.
		t.bus.u32(FLAGS, TRAINER | IS_MASTER);
		t.bus.u32(CB2, OVERWORLD);
		t.client.onDisplayFrame();
		gymSetup(t);
		t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleRequest')).toHaveLength(2);
	});

	it('host flow: a bad guest struct cancels with the reason and resumes solo', async () => {
		const t = setup('host');
		await requested(t);
		t.push(status({ state: BattleState.ACCEPTED }));
		t.push({
			case: 'battlePrepare',
			value: {
				battleId: 'b1',
				mons: [mon(0, 25)],
				rules: { levelCap: 20, gameClear: false }
			} as never
		});
		await flush();
		expect(t.of('battleCancel')).toEqual([{ battleId: 'b1', reason: 'Personality is 0' }]);
		expect(t.calls.at(-1)).toBe('resume');
		expect(t.of('battleStart')).toEqual([]);
	});

	it('host flow: a valid prepare converts, injects and sends the start in chunks, then begins', async () => {
		const t = setup('host');
		await prepared(t);
		expect(t.bus.get32(FLAGS) & 0x400001).toBe(0x400001);
		expect(Array.from(t.bus.read(PARTY + 300, 4))).toEqual([0x11, 0x01, 0, 0]);
		expect(t.bus.get32(FUNCS + 8)).toBe(codeAnchor('PlayerBufferRunCommand'));
		const chunks = t.of('battleStart');
		expect(chunks.length).toBeGreaterThan(0);
		expect(chunks.every((c) => c.battleId === 'b1' && c.count === chunks.length)).toBe(true);
		expect(t.client.running).toBe(true);
		expect(t.client.ui.kind).toBe('battling');
	});

	it("host flow: the start clock reads now at the start state's own frame", async () => {
		const now = 1_767_225_600_000;
		const t = setup('host', { now });
		await prepared(t);
		// mGBA's fake epoch reads epoch + frameCounter × frame time, and frameCounter is in the state.
		const epoch = Math.round(now - (t.emu.frameCount() * 280896 * 1000) / 16777216);
		expect(t.calls).toContain(`epoch:${epoch}`);
		expect(t.of('battleStart').every((c) => Number(c.epochMs) === epoch)).toBe(true);
	});

	it('host flow: after the outcome the host continues and is never rolled back, whatever the final status', async () => {
		for (const final of [BattleState.COMPLETED, BattleState.FAILED]) {
			const t = setup('host');
			await prepared(t);
			const startFrame = t.emu.frameCount();
			t.setOnStep((f) => {
				if (f >= startFrame + 2) t.bus.u8(OUTCOME, 1);
			});
			t.bus.u8(LEVELED_UP, 0b111111);
			for (let i = 0; i < 5 && t.of('battleResult').length === 0; i++) await t.client.tickBattle();
			expect(t.of('battleResult')).toHaveLength(1);
			t.push(status({ state: final }));
			await flush();
			const loads = t.calls.filter((c) => c === 'load').length;
			t.setOnStep((f) => {
				if (f >= startFrame + 6) t.bus.u32(CB2, OVERWORLD);
			});
			for (let i = 0; i < 10 && t.client.running; i++) await t.client.tickBattle();
			expect(t.client.running).toBe(false);
			expect(t.calls.filter((c) => c === 'load').length).toBe(loads); // no rollback
			expect(t.bus.read(LEVELED_UP, 1)[0]).toBe(0b000111);
			expect(t.calls.slice(-2)).toEqual(['stepped:false', 'resume']);
		}
	});

	it('host flow: a disconnect before the outcome rolls back to the pre-battle state', async () => {
		const t = setup('host');
		await prepared(t);
		await t.client.tickBattle();
		t.push(status({ state: BattleState.DISCONNECTED }));
		await flush();
		await flush();
		expect(t.calls).toContain('load');
		expect(t.bus.get32(CB2)).toBe(0x08000123); // the paused setup, before conversion
		expect(t.bus.get32(FLAGS)).toBe(TRAINER);
		expect(t.client.running).toBe(false);
		expect(t.client.ui).toEqual({
			kind: 'ended',
			text: 'The battle was called off. Your game is back to just before it.'
		});
		t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleRequest')).toHaveLength(1); // the solo battle follows, never re-offered
	});
});

/** Guest party: `n` healthy Pokémon in slots 0.. */
function guestParty(t: ReturnType<typeof setup>, mons: Uint8Array[]) {
	t.bus.u32(candidate('gSaveBlock1').address, 0x2025000); // flags and vars for the rules
	t.bus.u32(candidate('gSaveBlock2').address, 0x2024588);
	mons.forEach((m, i) => t.bus.write(PARTY + i * 100, m));
}

async function guestAccepted(t: ReturnType<typeof setup>) {
	guestParty(t, [mon(0xa1), mon(0xa2), mon(0xa3)]);
	t.push(status({ state: BattleState.REQUESTED }));
	t.client.accept();
	t.bus.u32(CB2, OVERWORLD);
	t.client.onDisplayFrame();
	for (let i = 0; i < 5 && t.of('battleAccept').length === 0; i++) await flush();
	t.push(status({ state: BattleState.ACCEPTED }));
}

/** A host start state: the guest's picks in slots 3-5 of a host party, in the battle loop. */
async function hostStart(picks: Uint8Array[]) {
	const h = fakeEmu();
	picks.forEach((m, i) => h.bus.write(PARTY + (3 + i) * 100, m));
	h.bus.write(PARTY, mon(0xb1, 496));
	h.bus.u32(CB2, BATTLE_MAIN);
	h.bus.u32(FLAGS, 0x40000d);
	return splitStart(await h.emu.saveStateBytes(), 1_767_225_600_000);
}

async function guestBattling(t: ReturnType<typeof setup>) {
	await guestAccepted(t);
	t.client.pick([0, 1]);
	t.push(status({ state: BattleState.PREPARING }));
	const sentMons = t.of('battlePrepare')[0].mons;
	for (const c of await hostStart(sentMons))
		t.push({
			case: 'battleStart',
			value: { battleId: 'b1', ...c, epochMs: BigInt(c.epochMs) } as never
		});
	for (let i = 0; i < 5 && !t.client.running; i++) await flush();
	t.push(status({ state: BattleState.ACTIVE }));
}

describe('battle client (guest)', () => {
	it("guest flow: a guest with one healthy Pokémon sees why it can't join", () => {
		const t = setup('guest');
		guestParty(t, [mon(0xa1), mon(0xa2, 25, 0)]);
		t.push(status({ state: BattleState.REQUESTED }));
		expect(t.client.ui).toEqual({
			kind: 'guest-prompt',
			host: 'Ash',
			leader: 'Mirskle',
			canJoin: false,
			reason: 'You need at least two healthy Pokémon: one stays home.'
		});
		t.client.accept();
		expect(t.sent).toEqual([]);
	});

	it('guest flow: accept waits for a safe point, stashes and backs up before sending BattleAccept', async () => {
		const t = setup('guest');
		guestParty(t, [mon(0xa1), mon(0xa2), mon(0xa3)]);
		t.push(status({ state: BattleState.REQUESTED }));
		t.client.accept();
		t.bus.u32(CB2, OVERWORLD);
		t.bus.u8(SCRIPT_LOCK, 1); // a script holds the player
		t.client.onDisplayFrame();
		await flush();
		expect(t.of('battleAccept')).toEqual([]);
		expect(t.client.ui).toEqual({ kind: 'loading', text: 'Finishing what you’re doing…' });
		t.bus.u8(SCRIPT_LOCK, 0);
		t.client.onDisplayFrame();
		await flush();
		await flush();
		expect(t.calls).toContain('pause');
		expect(t.backups).toEqual(['before-battle']);
		expect(t.of('battleAccept')).toEqual([{ battleId: 'b1' }]);
		expect(t.client.ui).toEqual({ kind: 'guest-picking', slots: [0, 1, 2], maxPick: 2 });
	});

	it('guest flow: a battle called off while stashing is never accepted', async () => {
		const t = setup('guest');
		guestParty(t, [mon(0xa1), mon(0xa2), mon(0xa3)]);
		t.push(status({ state: BattleState.REQUESTED }));
		t.client.accept();
		t.bus.u32(CB2, OVERWORLD);
		t.client.onDisplayFrame();
		t.push(status({ state: BattleState.CANCELLED, reason: 'prompt timeout' }));
		for (let i = 0; i < 5; i++) await flush();
		expect(t.of('battleAccept')).toEqual([]);
		expect(t.calls.at(-1)).toBe('resume');
	});

	it('guest flow: a damaged start is refused, cancelled, and the stash restored', async () => {
		const t = setup('guest');
		await guestAccepted(t);
		t.client.pick([0]);
		const chunks = await hostStart([mon(0xa1)]);
		const bad = Uint8Array.from(chunks[0].data);
		bad[0] ^= 1;
		t.push({
			case: 'battleStart',
			value: {
				battleId: 'b1',
				...chunks[0],
				data: bad,
				epochMs: BigInt(chunks[0].epochMs)
			} as never
		});
		for (let i = 0; i < 5 && t.of('battleAbort').length === 0; i++) await flush();
		await flush();
		expect(t.of('battleAbort')).toEqual([{ battleId: 'b1', reason: 'start state damaged' }]);
		expect(t.calls).toContain('load');
		expect(t.bus.get32(CB2)).toBe(OVERWORLD); // the guest's own world
		expect(t.calls.at(-1)).toBe('resume');
		expect(t.client.running).toBe(false);
	});

	it('guest flow: host inputs that arrive while the start loads are kept', async () => {
		const t = setup('guest');
		await guestAccepted(t);
		t.client.pick([0, 1]);
		t.push(status({ state: BattleState.PREPARING }));
		for (const c of await hostStart(t.of('battlePrepare')[0].mons))
			t.push({
				case: 'battleStart',
				value: { battleId: 'b1', ...c, epochMs: BigInt(c.epochMs) } as never
			});
		// The host began as soon as it sent the start: ACTIVE and its first words come before the load ends.
		t.push(status({ state: BattleState.ACTIVE }));
		t.push({
			case: 'battleInput',
			value: { battleId: 'b1', firstFrame: 0, keys: [0, 0] } as never
		});
		expect(t.client.running).toBe(false);
		for (let i = 0; i < 5 && !t.client.running; i++) await flush();
		t.push({ case: 'battleInput', value: { battleId: 'b1', firstFrame: 2, keys: [0] } as never });
		for (let i = 0; i < 3; i++) await t.client.tickBattle();
		expect(t.of('battleAbort')).toEqual([]);
		expect(t.emu.frameCount()).toBe(3);
	});

	it('guest flow: a start still incomplete when the battle goes active is aborted and the stash restored', async () => {
		const t = setup('guest');
		await guestAccepted(t);
		t.client.pick([0]);
		const [first] = await splitStart(new Uint8Array(CHUNK + 10), 1_767_225_600_000);
		t.push({
			case: 'battleStart',
			value: { battleId: 'b1', ...first, epochMs: BigInt(first.epochMs) } as never
		});
		t.push(status({ state: BattleState.ACTIVE })); // chunk 1 was lost
		for (let i = 0; i < 5 && t.of('battleAbort').length === 0; i++) await flush();
		await flush();
		expect(t.of('battleAbort')).toEqual([{ battleId: 'b1', reason: 'start state incomplete' }]);
		expect(t.bus.get32(CB2)).toBe(OVERWORLD);
		expect(t.calls.at(-1)).toBe('resume');
		expect(t.client.running).toBe(false);
	});

	it('guest flow: a forced replacement shows the switch picker and the pick rides in the next own word', async () => {
		const t = setup('guest');
		await guestBattling(t);
		// Routing has started, bank 2 parked on a forced replacement; the guest owns the frame.
		t.bus.u8(0x2022bc4 + 0x400, 0x12);
		t.bus.u32(FUNCS + 8, codeAnchor('PlayerBufferRunCommand'));
		t.bus.u32(EXEC, 0x4);
		await t.client.tickBattle(); // routing starts
		t.bus.u32(FUNCS + 8, 0x0802e311);
		t.bus.u8(0x2022bc4 + 0x400, 0x16);
		t.bus.u8(0x2022bc4 + 0x401, 0x01);
		t.bus.u16(0x2023bce + 4, 3);
		await t.client.tickBattle();
		expect(t.client.ui).toEqual({ kind: 'switch-pick', options: [4] });
		t.client.switchPick(4);
		await t.client.tickBattle();
		const words = t.of('battleInput').flatMap((b) => b.keys);
		expect(words.map((w) => unpackKeys(w).pick)).toContain(4);
		expect(t.client.ui.kind).toBe('battling');
	});

	it('guest flow: completed → restore, write back, run the evolution; failed → restore only', async () => {
		for (const final of [BattleState.COMPLETED, BattleState.FAILED]) {
			const t = setup('guest');
			// ROM: species 25 evolves by level at 16 into 26 (in the guest's own world too).
			t.bus.u16(0x099f3a7a + 25 * 128, 4);
			t.bus.u16(0x099f3a7a + 25 * 128 + 2, 16);
			t.bus.u16(0x099f3a7a + 25 * 128 + 4, 26);
			await guestBattling(t);
			// The battle changes the guest's slot 3 (its first pick) and ends on a host frame.
			const levelled = mon(0xa1);
			levelled[0x54] = 16;
			t.push({ case: 'battleInput', value: { battleId: 'b1', firstFrame: 0, keys: [0] } as never });
			t.setOnStep(() => {
				t.bus.write(PARTY + 300, levelled);
				t.bus.u8(OUTCOME, 1);
			});
			for (let i = 0; i < 5 && t.of('battleResult').length === 0; i++) await t.client.tickBattle();
			t.push(status({ state: final }));
			for (let i = 0; i < 5 && t.client.running; i++) await flush();
			expect(t.client.running).toBe(false);
			expect(t.bus.get32(CB2) === OVERWORLD || t.bus.get32(CB2) === 0x080cdd19).toBe(true);
			const slot0 = t.bus.read(PARTY, 100);
			if (final === BattleState.COMPLETED) {
				expect(slot0[0x54]).toBe(16);
				expect(t.bus.get32(CB2)).toBe(0x080cdd19); // CB2_BeginEvolutionScene
				expect(t.client.ui).toEqual({ kind: 'ended', text: 'Won together!' });
			} else {
				expect(slot0[0x54]).toBe(10);
				expect(t.bus.get32(CB2)).toBe(OVERWORLD);
				expect(t.client.ui).toEqual({
					kind: 'ended',
					text: 'The battle was called off. Your game is back to just before it.'
				});
			}
		}
	});
});

describe('battle client (both)', () => {
	it('both: a reload with a battle but no session aborts it', () => {
		for (const role of ['host', 'guest'] as const) {
			const t = setup(role);
			t.push(status({ state: BattleState.ACTIVE, id: 'old' }));
			expect(t.of('battleAbort')).toEqual([{ battleId: 'old', reason: 'reloaded' }]);
		}
	});

	it('both: an ending that arrives during a step waits for it, then restores', async () => {
		const t = setup('host');
		await prepared(t);
		const { finishStep } = deferSteps(t);
		const tick = t.client.tickBattle();
		await flush();
		t.push(status({ state: BattleState.DISCONNECTED, reason: 'guest disconnected' }));
		await flush();
		finishStep();
		await tick;
		for (let i = 0; i < 5 && t.client.running; i++) await flush();
		expect(t.client.running).toBe(false);
		expect(t.calls).toContain('load');
		expect(t.calls.at(-1)).toBe('resume');
		expect(t.client.ui.kind).toBe('ended');
	});

	it('host flow: a battle that ends during the setup stops it and rolls back, sending no start', async () => {
		const t = setup('host');
		await requested(t);
		t.push(status({ state: BattleState.ACCEPTED }));
		scriptHostSetup(t);
		const { finishStep } = deferSteps(t);
		t.push({
			case: 'battlePrepare',
			value: {
				battleId: 'b1',
				mons: [mon(0x111, 346)],
				rules: { levelCap: 20, gameClear: false }
			} as never
		});
		await flush();
		t.push(status({ state: BattleState.DISCONNECTED, reason: 'guest went offline' }));
		for (let i = 0; i < 20 && t.client.running; i++) {
			finishStep();
			await flush();
		}
		expect(t.of('battleStart')).toEqual([]);
		expect(t.client.running).toBe(false);
		expect(t.calls).toContain('load');
		expect(t.calls.at(-1)).toBe('resume');
	});

	it('both: the ending says who left the battle', async () => {
		const ended = async (
			t: ReturnType<typeof setup>,
			reason: string,
			state = BattleState.FAILED
		) => {
			t.push(status({ state, reason }));
			for (let i = 0; i < 5 && t.client.running; i++) await flush();
			return t.client.ui;
		};
		const back = 'Your game is back to just before it.';
		for (const [reason, state] of [
			['guest disconnected', BattleState.DISCONNECTED],
			['reloaded', BattleState.FAILED],
			['guest left the room', BattleState.FAILED]
		] as const) {
			const h = setup('host');
			await prepared(h);
			expect(await ended(h, reason, state)).toEqual({
				kind: 'ended',
				text: `Misty left the battle. ${back}`
			});
		}
		const g = setup('guest');
		await guestBattling(g);
		expect(await ended(g, 'guest disconnected', BattleState.DISCONNECTED)).toEqual({
			kind: 'ended',
			text: `You were offline too long, so the battle was called off. ${back}`
		});
		const r = setup('guest');
		r.push(status({ state: BattleState.ACTIVE, id: 'old' }));
		expect(r.client.ui).toEqual({
			kind: 'ended',
			text: 'Your co-op battle was called off when this page reloaded.'
		});
	});

	it('both: a reconnect during the battle sends BattleResume from the current frame', async () => {
		const t = setup('host');
		await prepared(t);
		t.push({
			case: 'battleInput',
			value: { battleId: 'b1', firstFrame: 0, keys: [0, 0] } as never
		});
		t.setState('reconnecting');
		t.setState('online');
		expect(t.of('battleResume')).toEqual([{ battleId: 'b1', nextFrame: 2 }]);
	});

	it('a host key word carries the held keys and no pick', async () => {
		const t = setup('host');
		await prepared(t);
		t.hold(0x1);
		await t.client.tickBattle();
		const words = t.of('battleInput').flatMap((b) => b.keys);
		expect(words[0]).toBe(packKeys(0x1, null));
	});
});
