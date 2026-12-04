<script lang="ts">
	// Developer probe: verifies memory-address candidates against save-state fixtures.
	// Renders nothing outside `vite dev`. Never ships ROM or fixture data anywhere.
	import { onDestroy, onMount } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { KEYBOARD } from '#lib/input/keyboard.ts';

	const ROM_NAME = 'unbound.gba';
	const enabled = import.meta.env.DEV;

	let canvas = $state<HTMLCanvasElement>();
	const core = new MgbaCore();
	let status = $state('Not started');
	let fixtureName = $state('overworld.state');
	let running = $state(false);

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

<svelte:window onkeydown={(e) => onKey(e, true)} onkeyup={(e) => onKey(e, false)} />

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
		</div>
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
	button,
	input {
		font: inherit;
		padding: 6px 10px;
	}
</style>
