<script lang="ts">
	import type { GbaButton } from '../emulator/types';
	import { dpadDirections } from '../input/dpad';

	interface Props {
		onpress: (b: GbaButton) => void;
		onrelease: (b: GbaButton) => void;
	}
	let { onpress, onrelease }: Props = $props();

	// Direction buttons currently held by the d-pad pointer.
	let held: GbaButton[] = $state([]);

	function setDpad(next: GbaButton[]) {
		for (const b of held) if (!next.includes(b)) onrelease(b);
		for (const b of next) if (!held.includes(b)) onpress(b);
		held = next;
	}

	function dpadMove(e: PointerEvent) {
		if (e.type === 'pointermove' && e.buttons === 0 && e.pointerType === 'mouse') return;
		const el = e.currentTarget as HTMLElement;
		const r = el.getBoundingClientRect();
		setDpad(
			dpadDirections(e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2, r.width)
		);
	}

	function dpadDown(e: PointerEvent) {
		(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
		dpadMove(e);
	}

	/** Pointer handlers for a single held button. */
	function hold(button: GbaButton) {
		let active = false;
		const up = () => {
			if (active) onrelease(button);
			active = false;
		};
		return {
			onpointerdown: (e: PointerEvent) => {
				(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
				active = true;
				onpress(button);
			},
			onpointerup: up,
			onpointercancel: up,
			onlostpointercapture: up
		};
	}
</script>

<div class="deck">
	<button class="shoulder l" aria-label="L" {...hold('L')}>L</button>
	<button class="shoulder r" aria-label="R" {...hold('R')}>R</button>

	<div
		class="dpad"
		role="group"
		aria-label="Direction pad"
		onpointerdown={dpadDown}
		onpointermove={dpadMove}
		onpointerup={() => setDpad([])}
		onpointercancel={() => setDpad([])}
		onlostpointercapture={() => setDpad([])}
	>
		{#each ['Up', 'Right', 'Down', 'Left'] as const as dir (dir)}
			<span class="arm {dir.toLowerCase()}" class:on={held.includes(dir)}></span>
		{/each}
		<span class="hub"></span>
	</div>

	<div class="face">
		<button class="round b" aria-label="B" {...hold('B')}>B</button>
		<button class="round a" aria-label="A" {...hold('A')}>A</button>
	</div>

	<div class="menu-keys">
		<button class="pill" {...hold('Select')}>Select</button>
		<button class="pill" {...hold('Start')}>Start</button>
	</div>
</div>

<style>
	.deck {
		--pad: min(42vw, 168px);
		--round: min(17vw, 68px);
		display: grid;
		grid-template-columns: 1fr 1fr;
		grid-template-areas:
			'l r'
			'dpad face'
			'keys keys';
		align-items: center;
		row-gap: 18px;
		padding: 12px 20px calc(16px + env(safe-area-inset-bottom));
		touch-action: none;
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
	}

	button {
		font: inherit;
		color: var(--moon);
		border: 0;
		cursor: pointer;
		touch-action: none;
		-webkit-tap-highlight-color: transparent;
	}
	button:active {
		transform: translateY(1px);
		filter: brightness(1.15);
	}
	button:focus-visible {
		outline: 2px solid var(--brass);
		outline-offset: 3px;
	}

	.shoulder {
		height: 40px;
		width: min(36vw, 150px);
		background: var(--ridge);
		font-weight: 650;
		font-size: 0.95rem;
		box-shadow: inset 0 -3px 0 rgb(0 0 0 / 0.35);
	}
	.shoulder.l {
		grid-area: l;
		border-radius: 8px 20px 8px 8px;
	}
	.shoulder.r {
		grid-area: r;
		justify-self: end;
		border-radius: 20px 8px 8px 8px;
	}

	.dpad {
		grid-area: dpad;
		position: relative;
		width: var(--pad);
		aspect-ratio: 1;
		touch-action: none;
	}
	.arm,
	.hub {
		position: absolute;
		background: var(--ridge);
		box-shadow: inset 0 -3px 0 rgb(0 0 0 / 0.35);
	}
	.hub {
		inset: 33.3%;
	}
	.arm.up,
	.arm.down {
		left: 33.3%;
		width: 33.4%;
		height: 34%;
	}
	.arm.left,
	.arm.right {
		top: 33.3%;
		height: 33.4%;
		width: 34%;
	}
	.arm.up {
		top: 0;
		border-radius: 10px 10px 0 0;
	}
	.arm.down {
		bottom: 0;
		border-radius: 0 0 10px 10px;
	}
	.arm.left {
		left: 0;
		border-radius: 10px 0 0 10px;
	}
	.arm.right {
		right: 0;
		border-radius: 0 10px 10px 0;
	}
	.arm.on {
		background: var(--mist);
	}

	.face {
		grid-area: face;
		justify-self: end;
		display: grid;
		grid-template-columns: var(--round) var(--round);
		gap: 14px;
		transform: rotate(-22deg);
	}
	.round {
		width: var(--round);
		aspect-ratio: 1;
		border-radius: 50%;
		font-size: 1.3rem;
		font-weight: 750;
		transform: rotate(22deg);
	}
	.round.b {
		background: var(--ridge);
		margin-top: calc(var(--round) * 0.55);
		box-shadow: inset 0 -4px 0 rgb(0 0 0 / 0.35);
	}
	.round.a {
		background: var(--brass);
		color: var(--night);
		box-shadow:
			inset 0 -4px 0 rgb(0 0 0 / 0.25),
			0 0 0 4px rgb(232 180 76 / 0.18);
	}

	.menu-keys {
		grid-area: keys;
		justify-self: center;
		display: flex;
		gap: 18px;
	}
	.pill {
		padding: 8px 18px;
		border-radius: 999px;
		background: var(--dusk);
		color: var(--mist);
		font-size: 0.85rem;
		font-weight: 600;
	}

	/* Landscape: controls flank the screen (parent places .deck around it). */
	@media (orientation: landscape) and (max-height: 600px) {
		.deck {
			--pad: min(30vh, 150px);
			--round: min(15vh, 64px);
			position: absolute;
			inset: 0;
			pointer-events: none;
			grid-template-columns: 1fr 1fr;
			grid-template-rows: auto 1fr auto;
			grid-template-areas:
				'l r'
				'dpad face'
				'keys keys';
			padding: calc(10px + env(safe-area-inset-top)) calc(18px + env(safe-area-inset-right))
				calc(10px + env(safe-area-inset-bottom)) calc(18px + env(safe-area-inset-left));
		}
		.deck > * {
			pointer-events: auto;
		}
		.shoulder {
			width: 110px;
		}
	}
</style>
