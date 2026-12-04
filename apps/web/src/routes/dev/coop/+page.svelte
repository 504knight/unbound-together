<script lang="ts">
	// Co-op battle lab (Phase 2C spike). Dev only: renders nothing outside `vite dev`.
	// Roles: ?role=trace records how a trainer battle starts.
	import { onDestroy, onMount } from 'svelte';
	import { MgbaCore } from '#lib/emulator/mgba.ts';
	import { keysToMask } from '#lib/emulator/keys.ts';
	import { diffSnapshots, readBattleSnapshot, type BattleSnapshot } from '#lib/game/battle-state.ts';
	import { candidate, codeAnchor } from '#lib/game/symbols.ts';

	const ROM_NAME = 'unbound.gba';
	const EPOCH = Date.UTC(2026, 0, 1);
	const enabled = import.meta.env.DEV;
	const role = enabled ? (new URLSearchParams(location.search).get('role') ?? 'trace') : '';

	let canvas = $state<HTMLCanvasElement>();
	const core = new MgbaCore();
	let status = $state('Not started');
	let trace: BattleSnapshot[] = $state([]);

	onMount(async () => {
		if (!enabled || !canvas) return;
		await core.init(canvas);
		Object.assign(globalThis, { __utCoopCore: () => core, __utTrace: () => trace });
		status = `Ready (${role})`;
	});

	onDestroy(() => core.dispose());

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
	 * Trace: from host-trainer.state, press A to talk, keep pressing A once a second
	 * until the battle loop runs, then record 600 more frames without input.
	 */
	async function runTrace() {
		const A = keysToMask(['A']);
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
				core.setKeys(!inLoop && (f <= 2 || f % 60 === 0) ? A : 0);
				await core.stepFrames(1);
				const s = readBattleSnapshot(read, f);
				if (diffSnapshots(prev, s).length) out.push(s);
				prev = s;
				if (!inLoop && s.callback2 === codeAnchor('BattleMainCB2')) loopFrame = f;
				if (inLoop && f - loopFrame >= 600) break;
				if (f % 100 === 0) status = `Tracing… frame ${f}`;
			}
			status = loopFrame < 0 ? 'Battle loop never reached in 3000 frames' : `Trace done: battle loop at frame ${loopFrame}`;
		} catch (e) {
			status = `Trace stopped: ${e instanceof Error ? e.message : String(e)}`;
		} finally {
			core.setKeys(0);
			trace = out;
		}
	}

	function downloadTrace() {
		const a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([JSON.stringify(trace, null, 1)], { type: 'application/json' }));
		a.download = 'battle-trace.json';
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
	}
</script>

{#if enabled}
	<main>
		<h1>Co-op battle lab: {role}</h1>
		<canvas bind:this={canvas} width="240" height="160"></canvas>
		<p role="status">{status}</p>
		{#if role === 'trace'}
			<div class="row">
				<button onclick={runTrace}>Run trace</button>
				<button onclick={downloadTrace} disabled={trace.length === 0}>Download trace ({trace.length})</button>
			</div>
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
	.row {
		display: flex;
		gap: 8px;
	}
	button {
		font: inherit;
		padding: 6px 10px;
	}
</style>
