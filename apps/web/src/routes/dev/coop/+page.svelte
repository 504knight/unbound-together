<script lang="ts">
	// Co-op battle lab (Phase 2C spike). Dev only: renders nothing outside `vite dev`.
	// Roles: ?role=trace records how a trainer battle starts; ?role=solo-tag runs E1-E3 in one
	// tab; ?role=host and ?role=guest play one co-op battle across two windows (E4-E5).
	// Add &auto=1 to have a side press A every half second instead of the keyboard.
	import { onDestroy, onMount } from 'svelte';
	import { KEYBOARD } from '#lib/input/keyboard.ts';
	import { parseMessage, type CoopMessage } from '#lib/coop/messages.ts';
	import { BattleSession } from '#lib/coop/battle-session.ts';
	import { createBattleWrites, type BattleWritesReport } from '#lib/coop/battle-writes.ts';
	import { ownerOf, packKeys, type Side as Role } from '#lib/coop/turn-lockstep.ts';
	import { writeBack } from '#lib/coop/write-back.ts';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { LAB_ROM_NAME } from '#lib/emulator/rom-names.ts';
	import { keysToMask } from '#lib/emulator/keys.ts';
	import {
		diffSnapshots,
		readBattleSnapshot,
		type BattleSnapshot
	} from '#lib/game/battle-state.ts';
	import { candidate, codeAnchor } from '#lib/game/symbols.ts';
	import { decodePartyMon, PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
	import { createE7, primeLevelUp, readGuestRules } from './e7.ts';
	import { createE9b } from './e9b.ts';
	import { createE9c } from './e9c.ts';
	import {
		callback2,
		clearGuestLevelUps,
		levelEvolution,
		LEVELED_UP_IN_BATTLE,
		plantEvolvableHostMon,
		speciesAt,
		triggerEvolution
	} from './e8.ts';
	import { encodeName, partnerNames, patchDisplayedName } from './e10.ts';
	import { cloneGuest, faintHostBench, healBanks, plantHostSix, weakenBanks } from './e9.ts';
	import {
		armTagConversion,
		checkGuestFighting,
		giveBank2ToHuman,
		injectGuestMons,
		readSlots,
		tryConvertToTag,
		UNBOUND_PARTNER_IDLE
	} from '#lib/coop/tag-battle.ts';

	const ROM_NAME = LAB_ROM_NAME;
	const EPOCH = Date.UTC(2026, 0, 1);
	const enabled = import.meta.env.DEV;
	const params = enabled ? new URLSearchParams(location.search) : new URLSearchParams();
	const role = params.get('role') ?? 'trace';
	/** Optional direction to walk first (one tile), for trainers who spot the player. */
	const walk = params.get('walk');

	let canvas = $state<HTMLCanvasElement>();
	const core = new MgbaCore();
	let status = $state('Not started');
	let trace: BattleSnapshot[] = $state([]);

	onMount(async () => {
		if (!enabled || !canvas) return;
		await core.init(canvas);
		Object.assign(globalThis, { __utCoopCore: () => core, __utTrace: () => trace });
		status = `Ready (${role})`;
		if (params.get('autostart') === '1' && (role === 'host' || role === 'guest'))
			void startTwoTab();
	});

	onDestroy(() => {
		if (session?.phase === 'battling') send({ t: 'bye', reason: 'Partner closed the lab' });
		channel?.close();
		core.dispose();
	});

	async function fixture(name: string): Promise<Uint8Array> {
		const res = await fetch(`/__dev/fixture/${name}`);
		if (!res.ok) throw new Error(`Fixture not found: ${name} (put it in UT_FIXTURE_DIR)`);
		return new Uint8Array(await res.arrayBuffer());
	}

	/** Boots the dev ROM and waits until the game thread exists, then freezes it. */
	async function bootStepped(): Promise<void> {
		if (!core.hasRom(ROM_NAME)) {
			const res = await fetch('/__dev/rom');
			if (!res.ok) throw new Error('No dev ROM: start vite with UT_ROM_PATH');
			await core.installRom(ROM_NAME, new Uint8Array(await res.arrayBuffer()));
		}
		core.start(ROM_NAME);
		for (let i = 0; i < 100; i++) {
			try {
				core.setStepped(true);
				return;
			} catch {
				await new Promise((r) => setTimeout(r, 50));
			}
		}
		throw new Error('The game thread never started');
	}

	async function loadState(state: Uint8Array): Promise<void> {
		await core.loadStateBytes(state);
		core.setRtcFakeEpoch(EPOCH); // a state restores its own clock mode
	}

	const read = (address: number, length: number) => core.readBytes(address, length);

	/**
	 * Trace: from host-trainer.state, press A to talk (or with ?walk=<dir> walk one tile into
	 * the trainer's sight), keep pressing A once a second until the battle loop runs, then
	 * record 600 more frames without input.
	 */
	function approachKeys(f: number): number {
		const A = keysToMask(['A']);
		const dir = ({ up: 'Up', down: 'Down', left: 'Left', right: 'Right' } as const)[walk ?? ''];
		if (dir) return f <= 24 ? keysToMask([dir]) : f % 60 === 0 ? A : 0;
		return f <= 2 || f % 60 === 0 ? A : 0;
	}

	async function runTrace() {
		const out: BattleSnapshot[] = [];
		try {
			await bootStepped();
			await loadState(await fixture('host-trainer.state'));
			core.writeBytes(candidate('gBattleTypeFlags').address, new Uint8Array(4));
			let prev = readBattleSnapshot(read, 0);
			out.push(prev);
			let loopFrame = -1;
			for (let f = 1; f <= 3000; f++) {
				const inLoop = loopFrame >= 0;
				core.setKeys(inLoop ? 0 : approachKeys(f));
				await core.stepFrames(1);
				const s = readBattleSnapshot(read, f);
				if (diffSnapshots(prev, s).length) out.push(s);
				prev = s;
				if (!inLoop && s.callback2 === codeAnchor('BattleMainCB2')) loopFrame = f;
				if (inLoop && f - loopFrame >= 600) break;
				if (f % 100 === 0) status = `Tracing… frame ${f}`;
			}
			status =
				loopFrame < 0
					? 'Battle loop never reached in 3000 frames'
					: `Trace done: battle loop at frame ${loopFrame}`;
		} catch (e) {
			status = `Trace stopped: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			core.setKeys(0);
			trace = out;
		}
	}

	/**
	 * Synthetic guest: the enemy party captured in trainer-battle.state (distinct personality
	 * values and species), or slots 0-2 of guest.state if the owner provides one.
	 */
	let guestPartyAddress = candidate('gPlayerParty').address;

	async function guestMons(): Promise<Uint8Array[]> {
		let partyAddress = candidate('gPlayerParty').address;
		let state: Uint8Array;
		try {
			state = await fixture('guest.state');
		} catch {
			state = await fixture('trainer-battle.state');
			partyAddress = candidate('gEnemyParty').address;
		}
		await loadState(state);
		guestPartyAddress = partyAddress;
		const mons: Uint8Array[] = [];
		for (let i = 0; i < 3; i++) {
			const m = core.readBytes(partyAddress + i * PARTY_MON_SIZE, PARTY_MON_SIZE);
			if (decodePartyMon(m)) mons.push(m);
		}
		const n = Number(params.get('guestN') ?? 0);
		if (n === 0) return mons;
		// The clones join the guest's own party too, so write-back can match them.
		const clones = cloneGuest(mons[0], n);
		// Lab: ?move1=0x1BA puts a move (here U-turn) in each clone's first move slot, with 20 PP.
		const move1 = params.get('move1');
		for (const m of move1 ? clones : []) {
			m.set([Number(move1) & 0xff, Number(move1) >> 8], 0x2c);
			m[0x34] = 20;
		}
		clones.forEach((m, i) => core.writeBytes(partyAddress + i * PARTY_MON_SIZE, m));
		return clones;
	}

	/**
	 * Solo tag experiment (E1-E3): the host tab converts the battle, injects the guest's
	 * Pokémon and (with ?handover=<partner idle pointer>) gives bank 2 to the player
	 * controller. After setup, __utSoloStep(mask, frames) drives it from devtools.
	 */
	const solo = {
		mons: [] as Uint8Array[],
		guestLead: 0,
		frame: 0,
		loopFrame: -1,
		handedOver: false,
		lastParty: '',
		log: [] as string[]
	};
	const handover = params.get('handover');
	const pickParam = params.get('pick');
	/** E9c (?route=4,5 or ?route=auto): park-and-route bank 2; replaces the hand-over and E9b. */
	const routeParam = params.get('route');
	let e9c: ReturnType<typeof createE9c> | undefined;
	const parsePicks = (p: string) => (p === 'auto' ? [] : p.split(',').map(Number));
	let e9b: ReturnType<typeof createE9b> | undefined;
	/** E7 (?e7=1): guest EXP by the guest's rules; ?e7lvl=1 primes the guest lead to level up. */
	let e7: ReturnType<typeof createE7> | undefined;
	let e7Save: Uint8Array | null = null;

	const convertLate = Number(params.get('convertLate') ?? 0);
	let firstTrainerFrame = -1;

	async function soloStep(mask: number, frames = 1): Promise<BattleSnapshot> {
		let s = readBattleSnapshot(read, solo.frame);
		for (let i = 0; i < frames; i++) {
			core.setKeys(mask);
			await core.stepFrames(1);
			solo.frame++;
			s = readBattleSnapshot(read, solo.frame);
			const write = (a: number, d: Uint8Array) => core.writeBytes(a, d);
			const party = `${s.partySpecies.join(',')} n${core.readBytes(candidate('gPlayerPartyCount').address, 1)[0]} cb2 ${s.callback2.toString(16)}`;
			if (party !== solo.lastParty)
				solo.log.push(`f${solo.frame}: party ${(solo.lastParty = party)}`);
			// E12 (?convertLate=k): convert k frames after the first frame with TRAINER set, as the
			// app's free-running watcher will (it notices a frame or two late, then pauses).
			if ((s.battleTypeFlags & 0x8) !== 0 && firstTrainerFrame < 0) {
				firstTrainerFrame = solo.frame;
				solo.log.push(`f${solo.frame}: TRAINER set`);
			}
			const lateOk = firstTrainerFrame >= 0 && solo.frame - firstTrainerFrame >= convertLate;
			if (lateOk && tryConvertToTag(s, write)) {
				const opp = core.readBytes(candidate('gTrainerBattleOpponent_A').address, 2);
				solo.log.push(
					`f${solo.frame}: converted flags ${s.battleTypeFlags.toString(16)} (TRAINER +${solo.frame - firstTrainerFrame}), opponent 0x${(opp[0] | (opp[1] << 8)).toString(16)}`
				);
			}
			const inLoop = s.callback2 === codeAnchor('BattleMainCB2');
			// Inject on the first battle-loop frame: after the engine has built and compacted the
			// party (and backed up slots 3-5), before it loads gBattleMons (trace: ~11 frames later).
			if (inLoop && solo.loopFrame < 0) {
				solo.loopFrame = solo.frame;
				solo.log.push(`f${solo.frame}: battle loop; party ${s.partySpecies.join(',')}`);
				if ((s.battleTypeFlags & 0x400001) === 0x400001) injectGuestMons(write, solo.mons);
			}
			let routing = false;
			if (routeParam && inLoop) {
				e9c ??= createE9c(read, write, parsePicks(routeParam));
				routing = e9c.step(solo.frame);
			}
			// E9b (?pick=4,5: the guest's pick at each faint; ?pick=auto: the first option).
			if (pickParam && !e9b) e9b = createE9b(read, write, parsePicks(pickParam));
			const bank2 = inLoop && e9b ? e9b.step(s, solo.frame) : 'human';
			if (
				inLoop &&
				handover &&
				!routing &&
				bank2 === 'human' &&
				giveBank2ToHuman(s, write, Number(handover))
			) {
				solo.handedOver = true;
				solo.log.push(`f${solo.frame}: bank 2 handed to player controller`);
			}
			if (e7 && solo.loopFrame >= 0 && !session) e7.step(solo.frame);
			if (solo.loopFrame >= 0) e8Watch(write);
			const e10 = params.get('e10'); // lab: the guest's name to show for the partner
			const to = e10 ? encodeName(e10) : null;
			if (to && solo.loopFrame >= 0) {
				const n = partnerNames(read).reduce(
					(k, from) => k + patchDisplayedName(read, write, from, to),
					0
				);
				if (n) solo.log.push(`f${solo.frame}: E10 partner name patched (${n})`);
			}
			s = readBattleSnapshot(read, solo.frame);
		}
		core.setKeys(0);
		return s;
	}

	/** E8: ?e8host=1 plants an evolvable host Pokémon in slot 3; ?e8clear=1 clears bits 3-5. */
	let e8Cb2 = 0;
	let e8Bits = -1;
	function e8Watch(write: (a: number, d: Uint8Array) => void) {
		const outcome = read(candidate('gBattleOutcome').address, 1)[0];
		const bits = read(LEVELED_UP_IN_BATTLE, 1)[0];
		if (bits !== e8Bits)
			solo.log.push(`f${solo.frame}: gLeveledUpInBattle ${(e8Bits = bits).toString(2)}`);
		if (outcome && params.get('e8clear') === '1' && bits & 0x38) {
			clearGuestLevelUps(read, write);
			solo.log.push(`f${solo.frame}: cleared bits 3-5`);
		}
		if (params.get('e8easy') === '1' && !outcome) weakenBanks(read, write, [1, 3]);
		const weak = params.get('weak'); // lab: e.g. ?weak=2 keeps bank 2 at 1 HP
		if (weak && !outcome) weakenBanks(read, write, weak.split(',').map(Number));
		const heal = params.get('heal'); // lab: e.g. ?heal=0 keeps the host's lead at full HP
		if (heal && !outcome) healBanks(read, write, heal.split(',').map(Number));
		const cb2 = callback2(read);
		if (cb2 !== e8Cb2) solo.log.push(`f${solo.frame}: callback2 ${(e8Cb2 = cb2).toString(16)}`);
	}

	// ---- E8: the guest's own game after write-back (?role=evo) ----
	const evo = $state({ frame: 0, log: [] as string[], cb2: 0 });
	async function evoStep(mask: number, frames = 1) {
		for (let i = 0; i < frames; i++) {
			core.setKeys(mask);
			await core.stepFrames(1);
			evo.frame++;
			const cb2 = callback2(read);
			if (cb2 !== evo.cb2) evo.log.push(`f${evo.frame}: callback2 ${(evo.cb2 = cb2).toString(16)}`);
		}
		core.setKeys(0);
	}
	async function runEvo() {
		try {
			await bootStepped();
			await loadState(await fixture(params.get('state') ?? 'overworld.state'));
			const slot = Number(params.get('slot') ?? 0);
			await evoStep(0, 30);
			const species = speciesAt(read, slot);
			const target = levelEvolution(read, species)?.target;
			if (!target) throw new Error(`Species ${species} has no level-up evolution`);
			const write = (a: number, d: Uint8Array) => core.writeBytes(a, d);
			const task = triggerEvolution(read, write, slot, target, true);
			evo.log.push(`f${evo.frame}: slot ${slot} species ${species} -> ${target}, task ${task}`);
			Object.assign(globalThis, {
				__utEvoStep: evoStep,
				__utEvo: () => ({ ...evo, species: speciesAt(read, slot) })
			});
			status = `Evolution triggered for slot ${slot}`;
		} catch (e) {
			status = `E8 stopped: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
		return !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
	}

	async function runSoloTag() {
		try {
			await bootStepped();
			solo.mons = await guestMons();
			if (params.get('e7') === '1') {
				const rules = readGuestRules(read);
				if (params.get('e7lvl') === '1') primeLevelUp(read, solo.mons[0]);
				e7 = createE7(read, (a, d) => core.writeBytes(a, d), rules, solo.mons.length);
			}
			const lead = solo.mons[0];
			solo.guestLead = lead[0x20] | (lead[0x21] << 8);
			await loadState(await fixture('host-trainer.state'));
			armTagConversion((a, d) => core.writeBytes(a, d));
			if (params.get('e8host') === '1') {
				const t = plantEvolvableHostMon(read, (a, d) => core.writeBytes(a, d));
				solo.log.push(`E8: host slot 3 planted, evolves to ${t}`);
			}
			e7Save = core.exportSave();
			Object.assign(globalThis, {
				__utE7: () => ({
					rules: e7?.rules,
					log: e7?.log ?? [],
					saveUnchanged: sameBytes(e7Save, core.exportSave())
				}),
				__utSoloStep: soloStep,
				__utSolo: () => ({
					...solo,
					mons: solo.mons.map((m) => new DataView(m.buffer).getUint32(0, true).toString(16)),
					e9b: e9b?.log ?? [],
					e9c: e9c?.log ?? [],
					e9cStats: e9c?.stats()
				}),
				__utGuestCheck: () =>
					checkGuestFighting(readBattleSnapshot(read, solo.frame), solo.guestLead)
			});
			for (let f = 1; f <= 3000 && solo.loopFrame < 0; f++) await soloStep(approachKeys(f));
			status =
				solo.loopFrame < 0 ? 'Battle loop never reached' : `Solo tag ready at frame ${solo.frame}`;
		} catch (e) {
			status = `Solo tag stopped: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	// ---- Two windows: one co-op battle (E4-E5) ----
	const auto = params.get('auto') === '1';
	let channel: BroadcastChannel | undefined;
	let session: BattleSession | undefined = $state();
	let held = 0;
	let helloAnswered = false;
	/** The host's result (guest side) and this window's own. */
	let hostResult: { endFrame: number; slotsSha256: string } | undefined;
	let myResult: { endFrame: number; slotsSha256: string } | undefined;
	/** Lab handshake: the partner said hello with the same ROM. */
	let partnerReady = false;
	let byeSent = false;
	/** Each side's own pre-battle state: what a stopped or refused battle restores. */
	let guestStash: Uint8Array | undefined;
	let hostPreBattle: Uint8Array | undefined;
	let hostBefore: Uint8Array[] = [];
	let monsSent = false;
	let setupStarted = false;
	let guestSent: Uint8Array[] = [];
	const stats = $state({ frames: 0, worstWaitMs: 0, startedAt: 0, endedAt: 0, hashes: 0 });
	let result = $state('');
	/** Whose keys drive the game right now (same rule as the session's key routing). */
	let turn = $state<Role>('host');
	/** Mirror of session.phase: Svelte does not track fields of class instances. */
	let phase = $state('');

	// Every window has an id; each side locks onto the first partner that says hello and
	// ignores other windows (a stale page's 'bye' must not end a new battle).
	const myId = crypto.randomUUID();
	let partnerId: string | undefined;

	function send(m: CoopMessage) {
		channel?.postMessage({ from: myId, m });
	}

	async function romSha1(): Promise<string> {
		const res = await fetch('/__dev/rom');
		const digest = await crypto.subtle.digest('SHA-1', await res.arrayBuffer());
		return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
	}

	async function startTwoTab() {
		const me = role as Role;
		try {
			await bootStepped();
			const sha = await romSha1();
			let expCount = 0;
			if (me === 'guest') {
				guestSent = await guestMons();
				expCount = guestSent.length;
				if (params.get('e7') === '1') {
					// Lab: both windows read the guest's rules from the same synthetic fixture;
					// the real flow sends them with the guest's Pokémon (design §4).
					if (params.get('e7lvl') === '1') primeLevelUp(read, guestSent[0]);
					e7 = createE7(read, write, readGuestRules(read), guestSent.length);
				}
				guestStash = await core.saveStateBytes();
			} else if (params.get('e7') === '1') {
				const mons = await guestMons();
				expCount = mons.length;
				e7 = createE7(read, write, readGuestRules(read), mons.length);
			}
			// ?route=, ?pick= or ?e7=1: the shipped in-battle writes (ADR 0006 writes 1-5): bank 2 routing with the
			// guest's picks (the URL list, sent in the guest's key words), plus E7's EXP with ?e7=1.
			if (routeParam || pickParam || e7)
				writes = createBattleWrites({
					read,
					write,
					rules: e7?.rules ?? { levelCap: null, gameClear: false },
					guestCount: e7 ? expCount : 0,
					guestName: null,
					partnerName: null
				});
			Object.assign(globalThis, {
				__utE7: () => ({ rules: e7?.rules, log: writes?.expLog ?? e7?.log ?? [] }),
				__utE9c: () => ({ log: e9c?.log ?? [], stats: e9c?.stats() }),
				__utSession: () => ({
					phase: session?.phase,
					error: session?.error,
					frame: session?.frame,
					waiting: session?.waitingForPartner,
					writes: writesReport,
					picksUsed
				})
			});
			session = new BattleSession(me, {
				emu: core,
				transport: {
					sendInput: (firstFrame, words) => send({ t: 'input', firstFrame, words }),
					sendChecksum: (frame, sha1) => send({ t: 'hash', frame, sha1 }),
					sendResult: (r) => {
						myResult = r;
						send({ t: 'result', ...r });
					}
				},
				now: () => performance.now(),
				localWord: () =>
					packKeys(
						(auto ? autoMask(session?.frame ?? 0) : 0) | held,
						me === 'guest' ? labPick() : null
					),
				afterFrame: (frame, word) => {
					if (writes) {
						const r = writes.afterFrame(frame, word);
						if (writesReport.needsPick && !r.needsPick) picksUsed++;
						writesReport = r;
					} else {
						const snap = readBattleSnapshot(read, 0);
						if (pickParam && !e9b) e9b = createE9b(read, write, parsePicks(pickParam));
						const bank2 = e9b ? e9b.step(snap, frame) : 'human';
						if (bank2 === 'human') giveBank2ToHuman(snap, write, UNBOUND_PARTNER_IDLE);
						e7?.step(frame);
					}
					const outcome = read(candidate('gBattleOutcome').address, 1)[0];
					const weak = params.get('weak');
					if (!outcome && weak) weakenBanks(read, write, weak.split(',').map(Number));
					const heal = params.get('heal');
					if (!outcome && heal) healBanks(read, write, heal.split(',').map(Number));
					if (!outcome && params.get('e9lose') === '1') weakenBanks(read, write, [0, 2]);
					if (!outcome && params.get('e8easy') === '1') weakenBanks(read, write, [1, 3]);
				}
			});
			channel = new BroadcastChannel('ut-coop-lab');
			channel.onmessage = (e) => {
				const from = (e.data as { from?: unknown })?.from;
				const m = parseMessage((e.data as { m?: unknown })?.m);
				if (!m || typeof from !== 'string') return;
				if (!partnerId && m.t === 'hello' && m.role !== me) partnerId = from;
				if (from === partnerId)
					onMessage(m, sha).catch((err: unknown) => {
						const reason = err instanceof Error ? err.message : String(err);
						console.error('[coop-lab] message rejected:', m.t, reason);
						session?.stop(reason);
					});
			};
			addEventListener('pagehide', () => {
				if (session?.phase === 'battling') send({ t: 'bye', reason: 'Partner window closed' });
			});
			send({ t: 'hello', role: me, romSha1: sha });
			status = 'Waiting for the partner window…';
			nextFrame(() => void loop());
		} catch (e) {
			status = `Stopped: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	const write = (a: number, d: Uint8Array) => core.writeBytes(a, d);

	async function onMessage(m: CoopMessage, sha: string) {
		if (!session) return;
		if (m.t === 'hello' && m.role !== session.me) {
			if (m.romSha1 !== sha) {
				status = `Partner runs a different ROM (${m.romSha1.slice(0, 8)}…)`;
				return;
			}
			partnerReady = true;
			if (!helloAnswered) {
				helloAnswered = true;
				send({ t: 'hello', role: session.me, romSha1: sha });
			}
		}
		if (m.t === 'input') session.receiveInput(m.firstFrame, m.words);
		if (m.t === 'hash') session.receiveChecksum(m.frame, m.sha1);
		if (m.t === 'bye') {
			byeSent = true; // the partner already knows
			session.stop(`Partner left: ${m.reason}`);
		}
		const preparing = partnerReady && session.phase === 'ready';
		if (m.t === 'hello' && session.me === 'guest' && preparing && !monsSent) {
			monsSent = true;
			send({ t: 'guest-mons', mons: guestSent.map((x) => Array.from(x)) });
			status = 'Sent my Pokémon; the host is setting up the battle…';
		}
		if (m.t === 'guest-mons' && session.me === 'host' && preparing && !setupStarted) {
			setupStarted = true;
			try {
				await hostSetup(m.mons.map((x) => Uint8Array.from(x)));
			} catch (e) {
				const reason = `Host setup failed: ${e instanceof Error ? e.message : String(e)}`;
				status = reason;
				send({ t: 'bye', reason });
			}
		}
		if (m.t === 'start' && session.me === 'guest' && preparing) {
			await core.loadStateBytes(Uint8Array.from(m.state));
			core.setRtcFakeEpoch(m.epochMs);
			solo.guestLead = m.guestSlot3Species;
			beginBattle();
		}
		if (m.t === 'result' && session.me === 'guest') {
			hostResult = m;
			await maybeFinishGuest();
		}
	}

	/** Host: walk into the trainer, convert, inject, hand over bank 2, then share the start. */
	async function hostSetup(mons: Uint8Array[]) {
		status = 'Setting up the tag battle…';
		solo.mons = mons;
		await loadState(await fixture('host-trainer.state'));
		if (params.get('hostSix') === '1') plantHostSix(read, write);
		if (params.get('e9lose') === '1') faintHostBench(read, write);
		hostBefore = readSlots(read, 0, 6);
		hostPreBattle = await core.saveStateBytes();
		armTagConversion(write);
		for (let f = 1; f <= 3000 && solo.loopFrame < 0; f++) await soloStep(approachKeys(f));
		if (solo.loopFrame < 0) throw new Error('Battle loop never reached');
		// Run until the battlers are loaded, keeping bank 2 handed over, and prove the guest's
		// lead is the one fighting before sharing the start state.
		const lead = mons[0];
		const leadSpecies = lead[0x20] | (lead[0x21] << 8);
		let handedOver = false;
		for (let i = 0; i < 600 && readBattleSnapshot(read, 0).battleMonSpecies[2] === 0; i++) {
			handedOver =
				giveBank2ToHuman(readBattleSnapshot(read, 0), write, UNBOUND_PARTNER_IDLE) || handedOver;
			await soloStep(0);
		}
		const snap = readBattleSnapshot(read, 0);
		if ((snap.battleTypeFlags & 0x400001) !== 0x400001)
			throw new Error('Not a tag battle: conversion failed');
		if (!handedOver && snap.controllers[2] !== codeAnchor('PlayerBufferRunCommand')) {
			throw new Error('Bank 2 was never handed to the player controller');
		}
		const fighting = checkGuestFighting(snap, leadSpecies);
		if (!fighting.pass)
			throw new Error(`The guest's Pokémon is not fighting: ${fighting.observed}`);
		giveBank2ToHuman(snap, write, UNBOUND_PARTNER_IDLE);
		const state = await core.saveStateBytes();
		await core.loadStateBytes(state);
		core.setRtcFakeEpoch(EPOCH);
		send({ t: 'start', state: Array.from(state), epochMs: EPOCH, guestSlot3Species: leadSpecies });
		beginBattle();
	}

	function beginBattle() {
		session!.begin();
		stats.startedAt = performance.now();
		status = 'Battling (X = A, Z = B, arrows, Enter = Start)';
	}

	/**
	 * Scripted player: A every half second in the battle loop. Outside it (the party menu
	 * after a faint) it does nothing: a person picks the switch-in with the keyboard.
	 */
	function autoMask(frame: number): number {
		const inLoop = readBattleSnapshot(read, 0).callback2 === codeAnchor('BattleMainCB2');
		return inLoop && frame % 30 < 3 ? keysToMask(['A']) : 0;
	}

	/**
	 * The next display frame. A hidden tab or an occluded window gets no animation frames,
	 * so the lab's two windows could not both run; while hidden, a message-channel tick
	 * (not throttled like timers) paces the loop at about 60 Hz instead.
	 */
	const hiddenTick = new MessageChannel();
	let pendingFrame: (() => void) | undefined;
	let hiddenLast = 0;
	function runFrame() {
		const f = pendingFrame;
		pendingFrame = undefined;
		f?.();
	}
	hiddenTick.port1.onmessage = () => {
		if (!pendingFrame) return;
		if (!document.hidden) return void requestAnimationFrame(runFrame);
		if (performance.now() - hiddenLast < 16) return void hiddenTick.port2.postMessage(0);
		hiddenLast = performance.now();
		runFrame();
	};
	function nextFrame(f: () => void) {
		pendingFrame = f;
		if (document.hidden) hiddenTick.port2.postMessage(0);
		else requestAnimationFrame(runFrame);
	}
	// A frame queued on requestAnimationFrame never comes once the tab is hidden.
	addEventListener('visibilitychange', () => {
		if (document.hidden && pendingFrame) hiddenTick.port2.postMessage(0);
	});

	let writes: ReturnType<typeof createBattleWrites> | undefined;
	let writesReport: BattleWritesReport = { needsPick: false, pickOptions: [] };
	let picksUsed = 0;
	/** The guest's pick while a forced replacement waits: the URL's next, else the first option. */
	function labPick(): number | null {
		if (!writesReport.needsPick) return null;
		const want = parsePicks(routeParam ?? pickParam ?? '')[picksUsed];
		return writesReport.pickOptions.includes(want) ? want : (writesReport.pickOptions[0] ?? null);
	}

	let waitStart = 0;
	let ticking = false;
	async function loop() {
		if (!session) return;
		phase = session.phase;
		if (session.phase === 'battling' && !ticking) {
			ticking = true;
			const before = session.frame;
			await session.tick();
			const now = performance.now();
			if (session.frame === before) {
				if (!waitStart) waitStart = now;
				stats.worstWaitMs = Math.max(stats.worstWaitMs, now - waitStart);
			} else waitStart = 0;
			stats.frames = session.frame;
			const eb = core.readBytes(candidate('gBattleExecBuffer').address, 4);
			turn = ownerOf(new DataView(eb.buffer).getUint32(0, true));
			stats.hashes = session.hashesMatched;
			ticking = false;
		}
		if (session.phase === 'ended' && !stats.endedAt) {
			stats.endedAt = performance.now();
			status = `Battle over at frame ${session.endFrame}`;
			if (session.me === 'guest') await maybeFinishGuest();
			else await finishHost();
		}
		if (session.phase === 'stopped') {
			status = `Stopped: ${session.error}`;
			phase = session.phase;
			if (!byeSent) send({ t: 'bye', reason: session.error });
			byeSent = true;
			return;
		}
		nextFrame(() => void loop());
	}

	const hexOf = (m: Uint8Array) => Array.from(m, (b) => b.toString(16).padStart(2, '0')).join('');
	const personality = (m: Uint8Array) => new DataView(m.buffer, m.byteOffset, 4).getUint32(0, true);

	/** Host: back to the overworld; the party must hold no guest Pokémon. */
	async function finishHost() {
		const guests = new Set(solo.mons.map(personality));
		const outcome = read(candidate('gBattleOutcome').address, 1)[0];
		for (let i = 0; i < 1200; i++) {
			core.setKeys(i % 60 < 2 ? keysToMask(['A']) : 0);
			await core.stepFrames(1);
			if (readBattleSnapshot(read, 0).callback2 !== codeAnchor('BattleMainCB2') && i > 200) break;
		}
		core.setKeys(0);
		const party = readSlots(read, 0, 6);
		const leaked = party.filter((m) => m.some((b) => b !== 0) && guests.has(personality(m))).length;
		result = JSON.stringify({
			role: 'host',
			endFrame: session!.endFrame,
			hashesMatched: session!.hashesMatched,
			worstWaitMs: Math.round(stats.worstWaitMs),
			fps: Math.round((session!.endFrame / (stats.endedAt - stats.startedAt)) * 1000),
			partyCount: core.readBytes(candidate('gPlayerPartyCount').address, 1)[0],
			guestStructsLeftInHostParty: leaked,
			outcome,
			// E9: the host's own Pokémon in their original order; slots 3-5 never fought.
			hostOrderKept: party.every((m, i) => personality(m) === personality(hostBefore[i])),
			hostSlots3to5Unchanged: [3, 4, 5].map((i) => hexOf(party[i]) === hexOf(hostBefore[i]))
		});
		status =
			leaked === 0
				? 'Done: host party holds no guest Pokémon'
				: `Done: ${leaked} guest Pokémon left in host party!`;
	}

	/** Guest: slots must match the host's, then write them back into the guest's own party. */
	async function maybeFinishGuest() {
		if (!session || session.phase !== 'ended' || !hostResult || !myResult || !guestStash || result)
			return;
		const mine = session.endSlots.filter((m) => m.some((b) => b !== 0));
		const same =
			hostResult.endFrame === myResult.endFrame && hostResult.slotsSha256 === myResult.slotsSha256;
		await loadState(guestStash); // always back to the guest's own world first
		if (!same || mine.length === 0) {
			result = JSON.stringify({
				role: 'guest',
				endFrame: session.endFrame,
				hostSlotsIdentical: same,
				returned: mine.length,
				writeBack: 'refused'
			});
			status = !same
				? 'Refused: the host saw different results. Restored my pre-battle state.'
				: 'Refused: none of my Pokémon came back. Restored my pre-battle state.';
			localStorage.setItem('ut-coop-guest-result', result);
			return;
		}
		const own = Array.from({ length: 6 }, (_, i) =>
			core.readBytes(guestPartyAddress + i * PARTY_MON_SIZE, PARTY_MON_SIZE)
		);
		let wrote: string;
		try {
			const merged = writeBack(own, mine);
			merged.forEach((m, i) => core.writeBytes(guestPartyAddress + i * PARTY_MON_SIZE, m));
			const back = Array.from({ length: 6 }, (_, i) =>
				core.readBytes(guestPartyAddress + i * PARTY_MON_SIZE, PARTY_MON_SIZE)
			);
			wrote = mine.every((m) => back.some((b) => hexOf(b) === hexOf(m)))
				? 'written and read back'
				: 'read-back mismatch';
		} catch (e) {
			wrote = `refused: ${e instanceof Error ? e.message : String(e)}`;
		}
		const hp = (m: Uint8Array) => m[0x56] | (m[0x57] << 8);
		const exp = (m: Uint8Array) => new DataView(m.buffer, m.byteOffset).getUint32(0x24, true); // plain CFRU growth substruct
		result = JSON.stringify({
			role: 'guest',
			endFrame: session.endFrame,
			hostSlotsIdentical: same,
			hashesMatched: session.hashesMatched,
			hpBefore: guestSent.map(hp),
			hpAfter: mine.map(hp),
			expBefore: guestSent.map(exp),
			expAfter: mine.map(exp),
			levelBefore: guestSent.map((m) => m[0x54]),
			levelAfter: mine.map((m) => m[0x54]),
			writeBack: wrote
		});
		localStorage.setItem('ut-coop-guest-result', result);
		status = same ? `Done: write-back ${wrote}` : 'Done, but the host saw different slots!';
	}

	/** After a desync or a lost partner: each side goes back to its own pre-battle state. */
	async function restorePreBattle() {
		const own = role === 'guest' ? guestStash : hostPreBattle;
		if (!own) return;
		await loadState(own);
		status = 'Restored my pre-battle state';
		restored = true;
	}
	let restored = $state(false);

	function onKey(e: KeyboardEvent, down: boolean) {
		const button = KEYBOARD[e.code];
		if (!button || (role !== 'host' && role !== 'guest')) return;
		e.preventDefault();
		const bit = keysToMask([button]);
		held = down ? held | bit : held & ~bit;
	}

	function openGuest() {
		const e7Params = [
			'e7',
			'e7lvl',
			'e8easy',
			'e9lose',
			'guestN',
			'pick',
			'route',
			'weak',
			'heal',
			'move1'
		]
			.map((k) => (params.get(k) ? `&${k}=${params.get(k)}` : ''))
			.join('');
		const url = `${location.pathname}?role=guest&autostart=1${auto ? '&auto=1' : ''}${e7Params}`;
		window.open(url, 'ut-coop-guest', 'popup,width=560,height=640');
	}

	function downloadTrace() {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(
			new Blob([JSON.stringify(trace, null, 1)], { type: 'application/json' })
		);
		a.download = 'battle-trace.json';
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	}
</script>

<svelte:window
	onkeydown={(e: KeyboardEvent) => onKey(e, true)}
	onkeyup={(e: KeyboardEvent) => onKey(e, false)}
/>

{#if enabled}
	<main>
		<h1>Co-op battle lab: {role}</h1>
		<canvas bind:this={canvas} width="240" height="160"></canvas>
		<p role="status">{status}</p>
		{#if role === 'trace'}
			<div class="row">
				<button onclick={runTrace}>Run trace</button>
				<button onclick={downloadTrace} disabled={trace.length === 0}>
					Download trace ({trace.length})
				</button>
			</div>
		{/if}
		{#if role === 'host' || role === 'guest'}
			<div class="row">
				<button onclick={startTwoTab} disabled={!!session}>Start {role}</button>
				{#if role === 'host'}<button onclick={openGuest}>Open guest window</button>{/if}
			</div>
			{#if phase === 'battling'}
				<p class="turn" class:mine={turn === role}>
					{turn === role ? 'Your turn' : `Waiting for ${turn}…`}
				</p>
			{/if}
			{#if phase === 'stopped' && !restored}
				<div class="row">
					<button onclick={restorePreBattle}>Restore my pre-battle state</button>
				</div>
			{/if}
			<p>
				Frames {stats.frames} · checkpoints matched {stats.hashes} · worst wait {Math.round(
					stats.worstWaitMs
				)} ms
			</p>
			{#if result}<pre>{result}</pre>{/if}
		{/if}
		{#if role === 'evo'}
			<div class="row"><button onclick={runEvo}>Run E8 trigger</button></div>
		{/if}
		{#if role === 'solo-tag'}
			<div class="row"><button onclick={runSoloTag}>Run solo tag</button></div>
		{/if}
	</main>
{:else}
	<p>The co-op lab is only available under <code>vite dev</code>.</p>
{/if}

<style>
	main {
		padding: 16px;
		display: grid;
		gap: 10px;
		max-width: 60rem;
	}
	h1 {
		margin: 0;
		font-size: 1.4rem;
	}
	canvas {
		width: 480px;
		height: 320px;
		image-rendering: pixelated;
		background: #000;
	}
	.turn {
		margin: 0;
		padding: 6px 10px;
		border-radius: 6px;
		background: #3a3550;
		font-weight: 600;
	}
	.turn.mine {
		background: #2f6b3f;
	}
	.row {
		display: flex;
		gap: 8px;
	}
	button {
		font: inherit;
		padding: 6px 10px;
	}
</style>
