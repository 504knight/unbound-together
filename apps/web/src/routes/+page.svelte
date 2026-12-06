<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { APP_ROM_NAME } from '#lib/emulator/rom-names.ts';
	import type { GbaButton } from '#lib/emulator/types.ts';
	import { HeldKeys } from '#lib/input/held-keys.ts';
	import { KEYBOARD } from '#lib/input/keyboard.ts';
	import { prepareRom } from '#lib/rom/intake.ts';
	import { UNBOUND_2_1_1_1 } from '#lib/rom/profiles.ts';
	import type { BackupMeta } from '#lib/saves/backups.ts';
	import {
		addBackup,
		listBackups,
		readBackup,
		requestPersistentStorage
	} from '#lib/saves/store.ts';
	import Controls from '#lib/ui/Controls.svelte';
	import PartnerOverlay from '#lib/ui/PartnerOverlay.svelte';
	import RoomPanel from '#lib/ui/RoomPanel.svelte';
	import CampaignPanel from '#lib/ui/CampaignPanel.svelte';
	import { CampaignApplier, type ApplierState } from '#lib/campaign/applier.ts';
	import { GYM_RECIPES } from '#lib/campaign/recipes.ts';
	import { isSafePoint } from '#lib/game/safe-point.ts';
	import { RoomController } from '#lib/coop/room.svelte.ts';
	import { BattleClient } from '#lib/coop/battle-client.svelte.ts';
	import { decodePartyMon, PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
	import { candidate } from '#lib/game/symbols.ts';
	import BattleBanner from '#lib/ui/BattleBanner.svelte';
	import BattlePicker from '#lib/ui/BattlePicker.svelte';
	import BattlePrompt from '#lib/ui/BattlePrompt.svelte';
	import SwitchPicker from '#lib/ui/SwitchPicker.svelte';
	import { readPlayerState, StepTimer } from '#lib/game/player-state.ts';
	import { SpriteReader } from '#lib/game/sprite-ref.ts';
	import { TintTracker } from '#lib/game/scene-tint.ts';
	import { NetClient, USER_TOKEN_KEY, type SocketLike } from '#lib/net/client.ts';

	const ROM_NAME = APP_ROM_NAME;

	type Mode = 'starting' | 'setup' | 'ready' | 'playing';
	let mode: Mode = $state('starting');
	let message = $state('');
	let error = $state('');
	let busy = $state(false);
	let menuOpen = $state(false);
	let paused = $state(false);
	let backups: BackupMeta[] = $state([]);

	let canvas: HTMLCanvasElement;
	let menu: HTMLDialogElement;
	let saveInput: HTMLInputElement;
	const core = new MgbaCore();
	let room: RoomController | null = $state(null);
	let battle: BattleClient | null = $state(null);
	/** Keys held on the touch controls and keyboard: they reach a co-op battle as key words. */
	const held = new HeldKeys(core, () => battle?.running ?? false);
	let joinCode = $state('');
	let campaignState: ApplierState | null = $state(null);
	// DEV only: apply recipes that are still 'candidate' (docs/research/gym-recipes.md).
	const allowCandidates =
		import.meta.env.DEV &&
		new URLSearchParams(globalThis.location?.search ?? '').get('recipes') === 'candidate';

	const isIos = /iPhone|iPad|iPod/.test(globalThis.navigator?.userAgent ?? '');
	const standalone =
		globalThis.matchMedia?.('(display-mode: standalone)').matches ||
		(globalThis.navigator as { standalone?: boolean } | undefined)?.standalone === true;

	onMount(async () => {
		try {
			await core.init(canvas);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
			mode = 'setup';
			return;
		}
		core.onSaveFlushed(() => room?.campaign?.saveFlushed());
		core.onSaveWritten((save) => {
			void addBackup(save, 'auto');
			room?.campaign?.saveWritten();
			campaignState = room?.campaign?.state ?? null;
		});
		mode = core.hasRom(ROM_NAME) ? 'ready' : 'setup';
		void requestPersistentStorage();
		joinCode = (new URLSearchParams(location.search).get('join') ?? '').toUpperCase().slice(0, 6);
		const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
		const now = () => performance.now();
		const net = new NetClient(wsUrl, {
			open: (url) => new WebSocket(url) as unknown as SocketLike,
			now,
			setTimer: (fn, ms) => {
				const id = setTimeout(fn, ms);
				return () => clearTimeout(id);
			},
			storage: localStorage
		});
		room = new RoomController(net, now);
		const roomRef = room;
		battle = new BattleClient({
			emu: core,
			net,
			me: () => ({
				userId: roomRef.userId,
				name:
					roomRef.members.find((m) => m.userId === roomRef.userId)?.displayName ??
					localStorage.getItem('ut-name') ??
					''
			}),
			partner: () =>
				roomRef.partner
					? {
							userId: roomRef.partner.userId,
							name: roomRef.partner.displayName,
							online: roomRef.partner.online
						}
					: null,
			now,
			keys: () => held.mask,
			backup: addBackup,
			...devBattleFlags()
		});
		startBattleLoop();
		const readMem = (a: number, n: number) => core.readBytes(a, n);
		room.useCampaign(
			() =>
				new CampaignApplier({
					read: readMem,
					write: (a, d) => core.writeBytes(a, d),
					isSafe: () =>
						mode === 'playing' && !paused && (battle?.idle ?? true) && isSafePoint(readMem),
					backup: async () => {
						const save = core.exportSave();
						if (save) await addBackup(save, 'before-recipe');
					},
					sendAck: (v) => room?.ackCampaign(v),
					recipes: GYM_RECIPES,
					allowCandidates,
					onApplied: (label) =>
						flash(`${label} from your shared campaign was added. Save in the game to keep it.`)
				})
		);
		// About every 30 frames: apply the next shared event when the game is idle.
		const campaignTimer = setInterval(() => {
			const campaign = room?.campaign;
			if (!campaign) return void (campaignState = null);
			if (mode === 'playing') void campaign.tick().then(() => (campaignState = campaign.state));
			else campaignState = campaign.state;
		}, 500);
		stopCampaign = () => clearInterval(campaignTimer);
	});
	let stopCampaign = () => {};

	/**
	 * The co-op battle's frame loop: free-running, each display frame lets the battle client
	 * look for a gym leader (host) or a safe point (guest); while a battle runs it steps the
	 * game instead (ADR 0005: deciding reads only, nothing cosmetic).
	 */
	let battleRaf = 0;
	let battleStepping = false;
	function startBattleLoop() {
		// Dev only: two players in two tabs of one desktop window, where one tab is always hidden
		// and gets no animation frames. A message-channel tick (about 60 Hz) stands in while hidden.
		const hiddenTick = import.meta.env.DEV ? new MessageChannel() : null;
		let hiddenLast = 0;
		let generation = 0;
		const next = () => {
			const g = ++generation;
			if (hiddenTick && document.hidden) {
				hiddenTick.port1.onmessage = () => {
					if (g !== generation) return;
					if (performance.now() - hiddenLast < 16) return void hiddenTick.port2.postMessage(0);
					hiddenLast = performance.now();
					frame();
				};
				hiddenTick.port2.postMessage(0);
			} else battleRaf = requestAnimationFrame(() => g === generation && frame());
		};
		if (hiddenTick)
			document.addEventListener('visibilitychange', () => {
				if (document.hidden) next(); // a queued animation frame would never come
			});
		const frame = () => {
			next();
			if (!battle || mode !== 'playing') return;
			// A battle under way keeps stepping to its end even if the room went away.
			if (!room?.code && battle.idle) return;
			if (!battle.running) return battle.onDisplayFrame();
			if (battleStepping) return;
			battleStepping = true;
			battle
				.tickBattle()
				.catch((e: unknown) => flash(`Battle error: ${e instanceof Error ? e.message : String(e)}`))
				.finally(() => (battleStepping = false));
		};
		next();
	}

	/** Dev-only battle flags (Task 14): `?anyTrainer=1`, `?corruptChecksumAt=<frame>`. */
	function devBattleFlags(): { anyTrainer?: boolean; corruptChecksumAt?: number } {
		if (!import.meta.env.DEV) return {};
		const q = new URLSearchParams(location.search);
		const corrupt = Number(q.get('corruptChecksumAt'));
		return {
			anyTrainer: q.get('anyTrainer') === '1',
			corruptChecksumAt: Number.isInteger(corrupt) && corrupt > 0 ? corrupt : undefined
		};
	}

	/** One line for the Pokémon in a party slot of the game's current memory. */
	function describeMon(slot: number): string {
		const bytes = core.readBytes(
			candidate('gPlayerParty').address + slot * PARTY_MON_SIZE,
			PARTY_MON_SIZE
		);
		const mon = decodePartyMon(bytes);
		return mon
			? `Slot ${slot + 1} · Lv ${mon.level} · HP ${mon.hp}/${mon.maxHp}`
			: `Slot ${slot + 1}`;
	}

	// The room panel lives in the menu; say "Room closed" on the game screen too.
	$effect(() => {
		if (room?.conn === 'room-lost' && mode === 'playing') flash(room.error);
	});

	// Presence reads memory only while the game is running.
	const spriteReader = new SpriteReader();
	const stepTimer = new StepTimer();
	const readSelf = () => {
		if (mode !== 'playing' || paused) return null;
		// Cosmetic and every frame: peek, so the audio thread never waits on the core.
		const read = (a: number, n: number) => core.peekBytes(a, n);
		const state = readPlayerState(read);
		if (!state) return null;
		state.stepFrames = stepTimer.stamp(state, performance.now());
		const sprite = spriteReader.read(read);
		return sprite ? { ...state, sprite } : state;
	};
	// The partner shows only on the plain overworld: not in a battle, a menu, a conversation
	// or a scene (the same check shared progress waits for).
	const peek = (a: number, n: number) => core.peekBytes(a, n);
	const hidden = () => !isSafePoint(peek);
	const tintTracker = new TintTracker();
	const tint = () => tintTracker.at(peek, spriteReader.paletteSlot, core.frameCount());

	onDestroy(() => {
		stopCampaign();
		cancelAnimationFrame(battleRaf);
		room?.disconnect();
		core.dispose();
	});

	function play() {
		error = '';
		core.start(ROM_NAME);
		mode = 'playing';
		// A returning player (persistent identity) is back in their room without a click.
		const name = localStorage.getItem('ut-name');
		if (room && room.conn === 'idle' && name && localStorage.getItem(USER_TOKEN_KEY))
			room.start(name, UNBOUND_2_1_1_1.sha1);
		if (joinCode) flash(`To join room ${joinCode}, open Menu → Play together.`);
	}

	async function onRomFiles(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const files = Array.from(input.files ?? []);
		input.value = '';
		const rom = files.find((f) => /\.gba$/i.test(f.name));
		const patch = files.find((f) => /\.ups$/i.test(f.name));
		if (!rom) {
			error = 'Choose a .gba file (and the .ups patch if your ROM is not patched yet).';
			return;
		}
		await installAndPlay(
			new Uint8Array(await rom.arrayBuffer()),
			patch && new Uint8Array(await patch.arrayBuffer())
		);
	}

	async function installAndPlay(rom: Uint8Array, patch?: Uint8Array) {
		error = '';
		busy = true;
		message = 'Checking your ROM…';
		try {
			const result = await prepareRom(UNBOUND_2_1_1_1, rom, patch);
			if (!result.ok) {
				error = result.error;
				return;
			}
			await core.installRom(ROM_NAME, result.rom);
			play();
		} finally {
			busy = false;
			message = '';
		}
	}

	const press = (b: GbaButton) => held.press(b);
	const release = (b: GbaButton) => held.release(b);

	function onKey(e: KeyboardEvent, down: boolean) {
		const button = KEYBOARD[e.code];
		if (mode !== 'playing' || menuOpen || !button) return;
		e.preventDefault();
		if (down) {
			if (!e.repeat) press(button);
		} else {
			release(button);
		}
	}

	async function openMenu() {
		backups = await listBackups();
		menuOpen = true;
		menu.showModal();
	}

	function closeMenu() {
		menu.close();
	}

	function togglePause() {
		paused = !paused;
		if (paused) core.pause();
		else core.resume();
	}

	function exportSave() {
		const save = core.exportSave();
		if (!save) {
			flash('No save yet. Save in the game first (Start → Save).');
			return;
		}
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([save as Uint8Array<ArrayBuffer>]));
		a.download = `unbound-${new Date().toISOString().slice(0, 10)}.sav`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
		flash('Save exported.');
	}

	async function replaceSave(bytes: Uint8Array, done: string) {
		const current = core.exportSave();
		if (current) await addBackup(current, 'before-import');
		await core.importSave(ROM_NAME, bytes);
		paused = false;
		closeMenu();
		flash(done);
	}

	async function onSaveFile(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		if (!file) return;
		await replaceSave(
			new Uint8Array(await file.arrayBuffer()),
			'Save imported. Your previous save was backed up.'
		);
	}

	async function restore(meta: BackupMeta) {
		const bytes = await readBackup(meta.id);
		if (bytes) await replaceSave(bytes, 'Backup restored. Your previous save was backed up.');
	}

	async function backupNow() {
		const save = core.exportSave();
		if (!save) return flash('No save yet. Save in the game first (Start → Save).');
		await addBackup(save, 'manual');
		backups = await listBackups();
		flash('Backup kept.');
	}

	function flash(text: string) {
		message = text;
		setTimeout(() => {
			if (message === text) message = '';
		}, 3500);
	}

	const when = (t: number) =>
		new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
	const reasonLabel: Record<BackupMeta['reason'], string> = {
		auto: 'In-game save',
		manual: 'Kept by you',
		'before-import': 'Before replacing',
		'before-recipe': 'Before shared progress',
		'before-battle': 'Before a co-op battle'
	};

	// Flush emulator storage when the app is backgrounded (iOS may kill it afterwards).
	function onVisibility() {
		if (document.visibilityState === 'hidden' && mode === 'playing') void core.persist();
		// iOS may leave the WebSocket half-open while the phone was locked.
		if (document.visibilityState === 'visible') room?.checkAlive();
	}

	if (import.meta.env.DEV) {
		// Dev hook for automated browser checks; see devFiles() in vite.config.ts.
		Object.assign(globalThis, {
			__utDevBoot: async () =>
				installAndPlay(new Uint8Array(await (await fetch('/__dev/rom')).arrayBuffer())),
			__utCore: () => core,
			__utRoom: () => room,
			__utBattle: () => battle,
			__utRomSha1: UNBOUND_2_1_1_1.sha1
		});
	}
</script>

<svelte:window
	onkeydown={(e: KeyboardEvent) => onKey(e, true)}
	onkeyup={(e: KeyboardEvent) => onKey(e, false)}
	ononline={() => room?.checkAlive()}
/>
<svelte:document onvisibilitychange={onVisibility} />

<div class="app" class:playing={mode === 'playing'}>
	{#if mode !== 'playing'}
		<section class="setup">
			<h1>Unbound Together</h1>
			<p class="lede">Play Pokémon Unbound in your browser. Co-op with a partner is on the way.</p>

			{#if mode === 'starting'}
				<p class="muted">Starting the emulator…</p>
			{:else if mode === 'ready'}
				<button class="primary" onclick={play}>Continue playing</button>
				<label class="secondary">
					Use a different ROM
					<input type="file" accept=".gba,.ups" multiple onchange={onRomFiles} hidden />
				</label>
			{:else}
				<label class="primary" class:disabled={busy}>
					Choose your ROM
					<input
						type="file"
						accept=".gba,.ups"
						multiple
						onchange={onRomFiles}
						disabled={busy}
						hidden
					/>
				</label>
				<p class="muted">
					Pokémon Unbound 2.1.1.1 (.gba), or Pokémon FireRed (USA) 1.0 together with the official
					Unbound .ups patch. Your files stay on this device.
				</p>
			{/if}

			{#if message}<p class="note" role="status">{message}</p>{/if}
			{#if error}<p class="error" role="alert">{error}</p>{/if}

			{#if isIos && !standalone}
				<aside class="tip">
					For full screen on iPhone, tap Share, then Add to Home Screen, and open Unbound Together
					from there.
				</aside>
			{/if}

			<footer>
				Unofficial fan project. Not affiliated with Nintendo, Game Freak, The Pokémon Company, or
				the makers of Pokémon Unbound. Bring your own legally obtained game files.
			</footer>
		</section>
	{/if}

	<div class="console" hidden={mode !== 'playing'}>
		<div class="screen">
			<canvas bind:this={canvas} width="240" height="160"></canvas>
			{#if room?.code && mode === 'playing' && !battle?.running}<PartnerOverlay
					{room}
					{readSelf}
					{hidden}
					{tint}
					readMemory={(a: number, n: number) => core.peekBytes(a, n)}
					emulatorFrame={() => core.frameCount()}
				/>{/if}
			<button class="menu-button" onclick={openMenu} aria-label="Open menu">Menu</button>
		</div>
		{#if battle}
			{@const ui = battle.ui}
			{#if ui.kind === 'host-waiting' || ui.kind === 'guest-prompt'}
				<BattlePrompt
					{ui}
					onfightalone={() => battle?.fightAlone()}
					onjoin={() => battle?.accept()}
					ondecline={() => battle?.decline()}
				/>
			{:else if ui.kind === 'guest-picking'}
				<BattlePicker
					slots={ui.slots}
					maxPick={ui.maxPick}
					describe={describeMon}
					onpick={(slots: number[]) => battle?.pick(slots)}
					ondecline={() => battle?.decline()}
				/>
			{:else if ui.kind === 'switch-pick'}
				<SwitchPicker
					options={ui.options}
					describe={describeMon}
					onpick={(slot: number) => battle?.switchPick(slot)}
				/>
			{:else if ui.kind !== 'none'}
				<BattleBanner {ui} ondismiss={() => battle?.dismiss()} />
			{/if}
		{/if}
		<Controls onpress={press} onrelease={release} />
		{#if message && mode === 'playing'}<p class="toast" role="status">{message}</p>{/if}
	</div>
</div>

<dialog bind:this={menu} onclose={() => (menuOpen = false)}>
	<div class="sheet">
		<header>
			<h2>Menu</h2>
			<button class="text" onclick={closeMenu}>Close</button>
		</header>

		<button class="row" onclick={togglePause}>{paused ? 'Resume game' : 'Pause game'}</button>
		<h3>Play together</h3>
		{#if room}<RoomPanel
				{room}
				romSha1={UNBOUND_2_1_1_1.sha1}
				{joinCode}
				canLeave={battle?.idle ?? true}
			/>{/if}
		{#if room?.code && campaignState}<CampaignPanel state={campaignState} />{/if}

		<h3>Save file</h3>
		<button class="row" onclick={exportSave}>Export save (.sav)</button>
		<button class="row" onclick={() => saveInput.click()}>Import save…</button>
		<input bind:this={saveInput} type="file" accept=".sav" onchange={onSaveFile} hidden />
		<button class="row" onclick={backupNow}>Keep a backup now</button>

		<h3>Backups</h3>
		{#if backups.length === 0}
			<p class="muted">Backups appear here each time you save in the game.</p>
		{:else}
			<ul>
				{#each backups as b (b.id)}
					<li>
						<span>
							{when(b.createdAt)}
							<small>{reasonLabel[b.reason]}</small>
						</span>
						<button class="text" onclick={() => restore(b)}>Restore</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</dialog>

<style>
	.app {
		min-height: 100dvh;
	}

	/* ---- Setup ---- */
	.setup {
		max-width: 34rem;
		padding: calc(48px + env(safe-area-inset-top)) 24px 32px;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 14px;
	}
	h1 {
		margin: 0;
		font-size: clamp(2.4rem, 11vw, 3.6rem);
		line-height: 0.95;
		font-weight: 800;
		font-stretch: 75%;
		letter-spacing: -0.02em;
		color: var(--brass);
	}
	.lede {
		margin: 0 0 18px;
		font-size: 1.15rem;
		color: var(--moon);
	}
	.muted {
		color: var(--mist);
		margin: 0;
		font-size: 0.95rem;
	}
	.primary,
	.secondary {
		display: inline-block;
		font: inherit;
		font-weight: 700;
		border: 0;
		border-radius: 14px;
		cursor: pointer;
	}
	.primary {
		padding: 16px 26px;
		background: var(--brass);
		color: var(--night);
		font-size: 1.1rem;
		box-shadow: inset 0 -4px 0 rgb(0 0 0 / 0.22);
	}
	.primary.disabled {
		opacity: 0.6;
		pointer-events: none;
	}
	.secondary {
		padding: 10px 0;
		background: none;
		color: var(--mist);
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.primary:focus-within,
	.primary:focus-visible,
	.secondary:focus-within {
		outline: 2px solid var(--moon);
		outline-offset: 3px;
	}
	.note {
		margin: 0;
		color: var(--moon);
	}
	.error {
		margin: 0;
		padding: 12px 14px;
		border-left: 3px solid var(--ember);
		background: rgb(242 120 92 / 0.1);
		color: var(--moon);
	}
	.tip {
		margin-top: 18px;
		padding: 14px 16px;
		border-radius: 12px;
		background: var(--dusk);
		color: var(--moon);
		font-size: 0.95rem;
	}
	footer {
		margin-top: 32px;
		color: var(--mist);
		font-size: 0.8rem;
		max-width: 30rem;
	}

	/* ---- Console ---- */
	.console {
		position: relative;
		display: flex;
		flex-direction: column;
		min-height: 100dvh;
		padding-top: env(safe-area-inset-top);
		box-sizing: border-box;
	}
	.console[hidden] {
		display: none;
	}
	.screen {
		position: relative;
		width: 100%;
		max-width: calc((100dvh - 330px) * 1.5);
		min-width: min(100%, 360px);
		margin: 0 auto;
		aspect-ratio: 3 / 2;
		background: #000;
		border-bottom: 3px solid var(--ridge);
	}
	canvas {
		display: block;
		width: 100% !important;
		height: 100% !important;
		image-rendering: pixelated;
	}
	.menu-button {
		position: absolute;
		top: 8px;
		right: 8px;
		padding: 6px 12px;
		border: 0;
		border-radius: 999px;
		font: inherit;
		font-size: 0.8rem;
		font-weight: 650;
		background: rgb(22 17 46 / 0.7);
		color: var(--moon);
		cursor: pointer;
	}
	.toast {
		position: absolute;
		left: 50%;
		top: calc(12px + env(safe-area-inset-top));
		transform: translateX(-50%);
		margin: 0;
		padding: 8px 14px;
		border-radius: 10px;
		background: var(--dusk);
		font-size: 0.9rem;
		white-space: nowrap;
	}

	@media (orientation: landscape) and (max-height: 600px) {
		.console {
			justify-content: center;
		}
		.screen {
			max-width: none;
			min-width: 0;
			width: auto;
			height: calc(100dvh - 64px - env(safe-area-inset-top));
			border: 0;
		}
	}

	/* ---- Menu sheet ---- */
	dialog {
		margin: auto auto 0;
		padding: 0;
		width: min(100%, 30rem);
		max-height: 85dvh;
		border: 0;
		border-radius: 20px 20px 0 0;
		background: var(--dusk);
		color: var(--moon);
	}
	dialog::backdrop {
		background: rgb(10 8 24 / 0.6);
	}
	.sheet {
		padding: 18px 20px calc(24px + env(safe-area-inset-bottom));
		display: flex;
		flex-direction: column;
	}
	.sheet header {
		display: flex;
		justify-content: space-between;
		align-items: center;
	}
	h2 {
		margin: 0;
		font-size: 1.4rem;
	}
	h3 {
		margin: 22px 0 6px;
		font-size: 1rem;
		color: var(--mist);
		font-weight: 600;
	}
	.row {
		text-align: left;
		padding: 13px 0;
		border: 0;
		border-bottom: 1px solid rgb(165 157 201 / 0.18);
		background: none;
		color: var(--moon);
		font: inherit;
		cursor: pointer;
	}
	.text {
		border: 0;
		background: none;
		color: var(--brass);
		font: inherit;
		font-weight: 650;
		cursor: pointer;
		padding: 6px 0;
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		justify-content: space-between;
		align-items: center;
		padding: 10px 0;
		border-bottom: 1px solid rgb(165 157 201 / 0.18);
	}
	li small {
		display: block;
		color: var(--mist);
		font-size: 0.8rem;
	}
	button:focus-visible {
		outline: 2px solid var(--brass);
		outline-offset: 2px;
	}
</style>
