<script lang="ts">
	import type { BattleUi } from '#lib/coop/battle-client.svelte.ts';

	interface Props {
		ui: Extract<BattleUi, { kind: 'host-waiting' } | { kind: 'guest-prompt' }>;
		onfightalone: () => void;
		onjoin: () => void;
		ondecline: () => void;
	}
	let { ui, onfightalone, onjoin, ondecline }: Props = $props();
</script>

<div class="card" role="dialog" aria-live="polite">
	{#if ui.kind === 'host-waiting'}
		<p>Waiting for {ui.partner}…</p>
		<div class="actions"><button class="text" onclick={onfightalone}>Fight alone</button></div>
	{:else}
		<p>{ui.host} wants to fight {ui.leader} together.</p>
		<div class="actions">
			{#if ui.canJoin}
				<button class="text" onclick={onjoin}>Join</button>
			{:else}
				<p class="muted">{ui.reason}</p>
			{/if}
			<button class="text" onclick={ondecline}>Not now</button>
		</div>
	{/if}
</div>

<style>
	.card {
		margin: 8px 12px 0;
		padding: 10px 14px;
		border-radius: 10px;
		background: var(--dusk);
		color: var(--moon);
	}
	p {
		margin: 4px 0;
	}
	.actions {
		display: flex;
		gap: 20px;
		align-items: center;
	}
	.muted {
		opacity: 0.75;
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
</style>
