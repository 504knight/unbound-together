<script lang="ts">
	import { onDestroy } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { prepareRom } from '#lib/rom/intake.ts';
	import { UNBOUND_2_1_1_1 } from '#lib/rom/profiles.ts';

	const ROM_NAME = 'unbound.gba';

	let canvas: HTMLCanvasElement;
	let core: MgbaCore | null = null;
	let status = $state('Select your ROM.');
	let running = $state(false);

	async function ensureCore(): Promise<MgbaCore> {
		if (!core) {
			core = new MgbaCore();
			await core.init(canvas);
		}
		return core;
	}

	async function onFiles(e: Event) {
		const files = Array.from((e.currentTarget as HTMLInputElement).files ?? []);
		const read = async (f?: File) => (f ? new Uint8Array(await f.arrayBuffer()) : undefined);
		const rom = files.find((f) => f.name.toLowerCase().endsWith('.gba'));
		const patch = files.find((f) => f.name.toLowerCase().endsWith('.ups'));
		if (!rom) return (status = 'Select a .gba file.');
		await boot((await read(rom))!, await read(patch));
	}

	async function boot(rom: Uint8Array, patch?: Uint8Array) {
		status = 'Checking ROM…';
		const result = await prepareRom(UNBOUND_2_1_1_1, rom, patch);
		if (!result.ok) return (status = result.error);
		try {
			const c = await ensureCore();
			await c.installRom(ROM_NAME, result.rom);
			c.start(ROM_NAME);
			running = true;
			status = 'Running.';
		} catch (err) {
			status = String(err);
		}
	}

	if (import.meta.env.DEV) {
		// Dev hook for automated browser checks; see devRom() in vite.config.ts.
		Object.assign(globalThis, {
			__utDevBoot: async () =>
				boot(new Uint8Array(await (await fetch('/__dev/rom')).arrayBuffer())),
			__utCore: () => core
		});
	}

	onDestroy(() => core?.dispose());
</script>

<main>
	<canvas bind:this={canvas} width="240" height="160"></canvas>
	{#if !running}
		<label>
			ROM (+ optional .ups patch)
			<input type="file" multiple accept=".gba,.ups" onchange={onFiles} />
		</label>
	{/if}
	<p>{status}</p>
</main>

<style>
	canvas {
		width: 100%;
		max-width: 720px;
		image-rendering: pixelated;
		background: #000;
	}
</style>
