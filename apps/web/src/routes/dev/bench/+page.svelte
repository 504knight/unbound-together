<script lang="ts">
	// Stepped-mode speed bench (Phase 4 spike 6). Dev only: renders nothing outside `vite dev`.
	// Loads trainer-battle.state (or a .state picked on the phone), steps 1,800 frames one per
	// display frame with A pressed every 30, and reports the time per step and per display frame.
	import { onDestroy, onMount } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { LAB_ROM_NAME } from '#lib/emulator/rom-names.ts';
	import { frameStats, type FrameStats } from '#lib/emulator/bench.ts';

	const ROM_NAME = LAB_ROM_NAME;
	const EPOCH = Date.UTC(2026, 0, 1);
	const FRAMES = 1800;
	const A = 1;
	const enabled = import.meta.env.DEV;

	let canvas = $state<HTMLCanvasElement>();
	const core = new MgbaCore();
	let status = $state('Not started');
	let running = $state(false);
	let picked: Uint8Array | null = null;
	let pickedRom: Uint8Array | null = null;
	let result = $state<{ step: FrameStats; display: FrameStats; ua: string } | null>(null);

	onMount(async () => {
		if (!enabled || !canvas) return;
		await core.init(canvas);
		status = 'Ready';
	});
	onDestroy(() => core.dispose());

	async function boot(): Promise<void> {
		if (pickedRom) {
			await core.installRom(ROM_NAME, pickedRom);
		} else if (!core.hasRom(ROM_NAME)) {
			// Served only to a browser on the dev machine itself (isLocalDevRequest).
			const res = await fetch('/__dev/rom');
			if (!res.ok) throw new Error('Pick your ROM file first');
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

	async function benchState(): Promise<Uint8Array> {
		if (picked) return picked;
		const res = await fetch('/__dev/fixture/trainer-battle.state');
		if (!res.ok)
			throw new Error('Pick a .state file, or put trainer-battle.state in UT_FIXTURE_DIR');
		return new Uint8Array(await res.arrayBuffer());
	}

	async function pickRom(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		pickedRom = file ? new Uint8Array(await file.arrayBuffer()) : null;
		status = file ? `Picked ${file.name}` : 'Ready';
	}

	async function pick(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		picked = file ? new Uint8Array(await file.arrayBuffer()) : null;
		status = file ? `Picked ${file.name}` : 'Ready';
	}

	async function run() {
		running = true;
		result = null;
		try {
			status = 'Booting…';
			await boot();
			await core.loadStateBytes(await benchState());
			core.setRtcFakeEpoch(EPOCH);
			status = `Running ${FRAMES} frames…`;
			const step: number[] = [];
			const display: number[] = [];
			let last = 0;
			for (let f = 0; f < FRAMES; f++) {
				const now = await new Promise<number>((r) => requestAnimationFrame(r));
				if (last) display.push(now - last);
				last = now;
				core.setKeys(f % 30 === 0 ? A : 0);
				const t0 = performance.now();
				await core.stepFrames(1);
				step.push(performance.now() - t0);
			}
			core.setKeys(0);
			result = { step: frameStats(step), display: frameStats(display), ua: navigator.userAgent };
			Object.assign(globalThis, { __utBench: () => result });
			status = 'Done';
		} catch (e) {
			status = `Stopped: ${e instanceof Error ? e.message : String(e)}`;
		}
		running = false;
	}

	const fmt = (s: FrameStats) =>
		`${s.frames} frames · mean ${s.mean} ms · p50 ${s.p50.toFixed(1)} · p95 ${s.p95.toFixed(1)} · over 16.7 ms: ${s.over16_7}`;
</script>

{#if enabled}
	<main>
		<h1>Stepped-mode bench</h1>
		<canvas bind:this={canvas} width="240" height="160"></canvas>
		<p role="status">{status}</p>
		<div class="row">
			<label>ROM <input type="file" accept=".gba" onchange={pickRom} /></label>
			<label>State file <input type="file" accept=".state,.ss0,.ss1" onchange={pick} /></label>
			<button onclick={run} disabled={running}>Run bench</button>
		</div>
		{#if result}
			<dl>
				<dt>Per step</dt>
				<dd>{fmt(result.step)}</dd>
				<dt>Per display frame</dt>
				<dd>{fmt(result.display)}</dd>
				<dt>Browser</dt>
				<dd>{result.ua}</dd>
			</dl>
		{/if}
	</main>
{:else}
	<p>The bench is only available under <code>vite dev</code>.</p>
{/if}

<style>
	main {
		padding: 16px;
		display: grid;
		gap: 10px;
		max-width: 40rem;
	}
	h1 {
		margin: 0;
		font-size: 1.4rem;
	}
	canvas {
		width: 480px;
		max-width: 100%;
		aspect-ratio: 3 / 2;
		image-rendering: pixelated;
		background: #000;
	}
	.row {
		display: flex;
		gap: 12px;
		flex-wrap: wrap;
		align-items: center;
	}
	dd {
		margin: 0 0 8px;
		font-variant-numeric: tabular-nums;
	}
</style>
