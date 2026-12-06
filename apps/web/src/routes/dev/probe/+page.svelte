<script lang="ts">
	// Developer probe: verifies memory-address candidates against save-state fixtures.
	// Renders nothing outside `vite dev`. Never ships ROM or fixture data anywhere.
	import { onDestroy, onMount } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { APP_ROM_NAME } from '#lib/emulator/rom-names.ts';
	import { keysToMask } from '#lib/emulator/keys.ts';
	import {
		checkBattleFlags,
		checkBattleMons,
		checkEnemyLead,
		checkFlagLayout,
		checkInBattleLoop,
		checkHeldKeys,
		checkMainCounter,
		checkParty,
		checkPlayerStep,
		checkSaveBlockPointers,
		type CheckResult,
		type Read
	} from '#lib/game/checks.ts';
	import { EXPANDED_FLAGS } from '#lib/game/flags.ts';
	import { decodeMain } from '#lib/game/main-struct.ts';
	import { isSafePoint } from '#lib/game/safe-point.ts';
	import { diffProgress, type ProgressDiff } from '#lib/campaign/diff.ts';
	import { readPlayerState } from '#lib/game/player-state.ts';
	import { hashMemory, maskAt, type InputEvent } from '#lib/game/replay.ts';
	import { candidate } from '#lib/game/symbols.ts';
	import { KEYBOARD } from '#lib/input/keyboard.ts';

	const ROM_NAME = APP_ROM_NAME;
	const enabled = import.meta.env.DEV;

	let canvas = $state<HTMLCanvasElement>();
	const core = new MgbaCore();
	let status = $state('Not started');
	let fixtureName = $state('overworld.state');
	let running = $state(false);
	let results: CheckResult[] = $state([]);
	let replayHashes: string[] = $state([]);
	let diffBefore = $state('gym1-before.state');
	let diffAfter = $state('gym1-after.state');
	let progressDiff: ProgressDiff | null = $state(null);
	/** Badges the trainer card shows in overworld.state (?badges=N). */
	let expectedBadges = $state(
		Number(new URLSearchParams(globalThis.location?.search ?? '').get('badges') ?? NaN)
	);

	const REPLAY_FRAMES = 600;
	/** From the move menu: A selects FIGHT at frame 30, then the first move at 90. */
	const REPLAY_SCRIPT: InputEvent[] = [
		{ frame: 30, mask: keysToMask(['A']) },
		{ frame: 31, mask: 0 },
		{ frame: 90, mask: keysToMask(['A']) },
		{ frame: 91, mask: 0 }
	];

	onMount(async () => {
		if (!enabled || !canvas) return;
		await core.init(canvas);
		status = 'Emulator ready';
		Object.assign(globalThis, { __utProbeCore: () => core });
	});

	onDestroy(() => core.dispose());

	async function boot() {
		if (!core.hasRom(ROM_NAME)) {
			status = 'Installing dev ROM…';
			const res = await fetch('/__dev/rom');
			if (!res.ok) return void (status = 'No dev ROM: start vite with UT_ROM_PATH');
			await core.installRom(ROM_NAME, new Uint8Array(await res.arrayBuffer()));
		}
		core.start(ROM_NAME);
		running = true;
		status = 'Running (battery save loaded). Use the keyboard: arrows, X=A, Z=B, Enter=Start.';
	}

	async function loadFixture() {
		const res = await fetch(`/__dev/fixture/${fixtureName}`);
		if (!res.ok) return void (status = `Fixture not found: ${fixtureName} (set UT_FIXTURE_DIR)`);
		await core.loadStateBytes(new Uint8Array(await res.arrayBuffer()));
		status = `Loaded ${fixtureName}`;
	}

	async function fetchFixture(name: string): Promise<Uint8Array> {
		const res = await fetch(`/__dev/fixture/${name}`);
		if (!res.ok) throw new Error(`Fixture not found: ${name} (put it in UT_FIXTURE_DIR)`);
		return new Uint8Array(await res.arrayBuffer());
	}

	/** Runs every runtime check on both fixtures with the game frozen between steps. */
	async function runChecks() {
		const read: Read = (address, length) => core.readBytes(address, length);
		const gMain = () => decodeMain(core.readBytes(candidate('gMain').address, 0x40));
		const out: CheckResult[] = [];
		try {
			core.setStepped(true);
			status = 'Checking overworld.state…';
			await core.loadStateBytes(await fetchFixture('overworld.state'));
			out.push(...checkParty(read, 'overworld'));
			out.push(...checkSaveBlockPointers(read, 'overworld'));
			out.push(checkBattleFlags(read, 'overworld', false));
			const before = gMain();
			await core.stepFrames(60);
			out.push(checkMainCounter(before, gMain(), 60, 'overworld'));
			const mask = keysToMask(['B']);
			core.setKeys(mask);
			await core.stepFrames(2);
			out.push(checkHeldKeys(gMain(), mask, 'overworld'));
			core.setKeys(0);
			out.push(...(await playerChecks(read)));
			out.push(...(await campaignChecks(read)));

			status = 'Checking trainer-battle.state…';
			await core.loadStateBytes(await fetchFixture('trainer-battle.state'));
			out.push(...checkParty(read, 'trainer-battle'));
			out.push(checkBattleFlags(read, 'trainer-battle', true));
			out.push(checkEnemyLead(read, 'trainer-battle'));
			out.push(checkInBattleLoop(gMain(), 'trainer-battle'));
			out.push(...checkBattleMons(read, 'trainer-battle'));
			status = `${out.filter((r) => r.pass).length}/${out.length} checks passed`;
		} catch (e) {
			status = `Checks stopped: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			core.setKeys(0);
			core.setStepped(false);
			results = out;
		}
	}

	/** Flag layout and the safe point for applying shared progress (Phase 3). */
	async function campaignChecks(read: Read): Promise<CheckResult[]> {
		const out: CheckResult[] = [];
		const overworld = await fetchFixture('overworld.state');
		await core.loadStateBytes(overworld);
		if (Number.isInteger(expectedBadges))
			out.push(...checkFlagLayout(read, 'overworld', expectedBadges));
		await core.stepFrames(30);
		const idle = isSafePoint(read);
		core.setKeys(keysToMask(['Start']));
		await core.stepFrames(2);
		core.setKeys(0);
		await core.stepFrames(30);
		const inMenu = isSafePoint(read);
		out.push({
			symbol: 'sScriptContext2Enabled, CB2_Overworld',
			check: 'safe when idle; not safe with the Start menu open',
			fixture: 'overworld',
			observed: `idle ${idle}, menu ${inMenu}`,
			pass: idle && !inMenu
		});

		// Walking into the trainer's sight starts its script while still in the overworld.
		await core.loadStateBytes(await fetchFixture('host-trainer.state'));
		const cb2Overworld = 0x080565b5;
		let safeFrames = 0;
		let scriptFrames = 0;
		core.setKeys(keysToMask(['Down']));
		for (let f = 0; f < 600 && scriptFrames === 0; f++) {
			await core.stepFrames(1);
			if (f === 20) core.setKeys(0);
			const main = decodeMain(read(candidate('gMain').address, 0x2a));
			if (main.callback2 !== cb2Overworld) continue;
			if (isSafePoint(read)) safeFrames++;
			else scriptFrames++;
		}
		core.setKeys(0);
		out.push({
			symbol: 'sScriptContext2Enabled',
			check: 'not safe once a trainer script starts in the overworld',
			fixture: 'host-trainer',
			observed: `safe frames ${safeFrames} before the script; script frames ${scriptFrames}`,
			pass: safeFrames > 0 && scriptFrames > 0
		});
		return out;
	}

	/** Facing codes per direction (2-frame taps turn without walking), then a walk east. */
	async function playerChecks(read: Read): Promise<CheckResult[]> {
		const overworld = await fetchFixture('overworld.state');
		const hold = async (keys: Parameters<typeof keysToMask>[0], frames: number) => {
			core.setKeys(keysToMask(keys));
			await core.stepFrames(frames);
			core.setKeys(0);
			await core.stepFrames(20);
		};
		const codes: string[] = [];
		for (const dir of ['Down', 'Up', 'Left', 'Right'] as const) {
			await core.loadStateBytes(overworld);
			await hold([dir], 2);
			const p = readPlayerState(read);
			codes.push(`${dir}=${p?.facing ?? 'null'}`);
		}
		await core.loadStateBytes(overworld);
		const before = readPlayerState(read);
		await hold(['Right'], 20);
		const after = readPlayerState(read);
		return [
			{
				symbol: 'gEventObjects',
				check: 'facing codes are Down 1, Up 2, Left 3, Right 4; flags on foot recorded',
				fixture: 'overworld',
				observed: `${codes.join(' ')}; flags ${before ? `0x${before.movement.toString(16)}` : 'null'}`,
				pass: codes.join(' ') === 'Down=1 Up=2 Left=3 Right=4'
			},
			checkPlayerStep(before, after, 'overworld')
		];
	}

	async function replayOnce(state: Uint8Array): Promise<string> {
		core.setStepped(true);
		await core.loadStateBytes(state);
		// A save state carries its own clock mode, so the fake epoch goes on after loading.
		core.setRtcFakeEpoch(Date.UTC(2026, 0, 1));
		for (let f = 0; f < REPLAY_FRAMES; f++) {
			core.setKeys(maskAt(REPLAY_SCRIPT, f));
			await core.stepFrames(1);
		}
		return hashMemory((address, length) => core.readBytes(address, length));
	}

	/** Same state + same inputs + same clock must give the same memory, run after run. */
	async function runReplay() {
		replayHashes = [];
		try {
			const state = await fetchFixture('trainer-battle.state');
			for (let run = 1; run <= 2; run++) {
				status = `Replay run ${run}/2…`;
				replayHashes = [...replayHashes, await replayOnce(state)];
			}
			const same = replayHashes[0] === replayHashes[1];
			status = same ? 'Replay deterministic: both runs match' : 'Replay MISMATCH between runs';
		} catch (e) {
			status = `Replay stopped: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			core.setKeys(0);
			core.setStepped(false);
		}
	}

	/**
	 * Loads a fixture and copies its flags and vars into a standalone Read: SaveBlock1's, and
	 * CFRU's expanded flags and vars (0x200 + 0x400 bytes from EXPANDED_FLAGS).
	 */
	async function snapshot(name: string): Promise<Read> {
		await core.loadStateBytes(await fetchFixture(name));
		const ptrBytes = core.readBytes(candidate('gSaveBlock1').address, 4);
		const ptr = new DataView(ptrBytes.buffer).getUint32(0, true);
		const block = core.readBytes(ptr, 0x1200).slice();
		const expanded = core.readBytes(EXPANDED_FLAGS, 0x600).slice();
		const pointer = candidate('gSaveBlock1').address;
		return (address, length) => {
			if (address === pointer) return ptrBytes.slice(0, length);
			const x = address - EXPANDED_FLAGS;
			if (x >= 0 && x + length <= expanded.length) return expanded.slice(x, x + length);
			return block.slice(address - ptr, address - ptr + length);
		};
	}

	/** Flags set or cleared and vars changed between two fixtures (e.g. before/after a gym). */
	async function runDiff() {
		try {
			const before = await snapshot(diffBefore);
			const after = await snapshot(diffAfter);
			progressDiff = diffProgress(before, after);
			status = `Diffed ${diffBefore} → ${diffAfter}`;
		} catch (e) {
			status = `Diff stopped: ${e instanceof Error ? e.message : String(e)}`;
		}
	}

	function copyResults() {
		void navigator.clipboard.writeText(JSON.stringify(results, null, 2));
		status = 'Results copied as JSON';
	}

	async function exportState() {
		const bytes = await core.saveStateBytes();
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
		a.download = fixtureName;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
		status = `Exported ${fixtureName} (${bytes.length} bytes). Move it to ~/.unbound-fixtures/.`;
	}

	function onKey(e: KeyboardEvent, down: boolean) {
		const button = KEYBOARD[e.code];
		if (!running || !button || (e.target as HTMLElement)?.tagName === 'INPUT') return;
		e.preventDefault();
		if (down && !e.repeat) core.press(button);
		if (!down) core.release(button);
	}
</script>

<svelte:window
	onkeydown={(e: KeyboardEvent) => onKey(e, true)}
	onkeyup={(e: KeyboardEvent) => onKey(e, false)}
/>

{#if enabled}
	<main>
		<h1>Address probe</h1>
		<canvas bind:this={canvas} width="240" height="160"></canvas>
		<p role="status">{status}</p>
		<div class="row">
			<button onclick={boot} disabled={running}>Boot dev ROM</button>
			<input bind:value={fixtureName} aria-label="Fixture file name" />
			<button onclick={loadFixture} disabled={!running}>Load fixture</button>
			<button onclick={exportState} disabled={!running}>Export state</button>
			<button onclick={runChecks} disabled={!running}>Run checks</button>
			<button onclick={copyResults} disabled={results.length === 0}>Copy JSON</button>
			<button onclick={runReplay} disabled={!running}>Run replay</button>
		</div>
		<div class="row">
			<input bind:value={diffBefore} aria-label="Before fixture" />
			<input bind:value={diffAfter} aria-label="After fixture" />
			<button onclick={runDiff} disabled={!running}>Diff states</button>
		</div>
		{#if progressDiff}
			<p>
				Flags set: <code>
					{progressDiff.flagsSet.map((f) => '0x' + f.toString(16)).join(' ') || 'none'}
				</code><br />
				Flags cleared:
				<code>
					{progressDiff.flagsCleared.map((f) => '0x' + f.toString(16)).join(' ') || 'none'}
				</code><br />
				Vars:
				<code>
					{progressDiff.vars
						.map((v) => `0x${v.id.toString(16)}: ${v.before} → ${v.after}`)
						.join(', ') || 'none'}
				</code>
			</p>
		{/if}
		{#if replayHashes.length}
			<p>
				Replay SHA-1 (EWRAM+IWRAM after {REPLAY_FRAMES} frames):
				<code>{replayHashes.join(' · ')}</code>
			</p>
		{/if}
		{#if results.length}
			<table>
				<thead>
					<tr><th>Fixture</th><th>Symbol</th><th>Check</th><th>Observed</th><th>Result</th></tr>
				</thead>
				<tbody>
					{#each results as r, i (i)}
						<tr class:fail={!r.pass}>
							<td>{r.fixture}</td><td>{r.symbol}</td><td>{r.check}</td><td>{r.observed}</td>
							<td>{r.pass ? 'pass' : 'FAIL'}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		{/if}
	</main>
{:else}
	<p>The probe is only available under <code>vite dev</code>.</p>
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
	.row {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	table {
		border-collapse: collapse;
		font-size: 0.85rem;
	}
	td,
	th {
		text-align: left;
		padding: 4px 8px;
		border-bottom: 1px solid #3b3170;
	}
	tr.fail td {
		color: #f2785c;
	}
	button,
	input {
		font: inherit;
		padding: 6px 10px;
	}
</style>
