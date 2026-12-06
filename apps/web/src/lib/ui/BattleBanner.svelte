<script lang="ts">
	import type { BattleUi } from '#lib/coop/battle-client.svelte.ts';

	interface Props {
		ui: Extract<BattleUi, { kind: 'battling' } | { kind: 'loading' } | { kind: 'ended' }>;
		ondismiss: () => void;
	}
	let { ui, ondismiss }: Props = $props();
</script>

<div class="banner" role="status">
	{#if ui.kind === 'battling'}
		<p class:mine={ui.turn === 'me'}>
			{ui.turn === 'me' ? 'Your turn' : `Waiting for ${ui.partner}…`}
		</p>
		{#if ui.partnerGraceS > 0}
			<p class="warn">{ui.partner} disconnected — waiting ({ui.partnerGraceS} s)…</p>
		{:else if ui.behind}
			<p class="muted">Catching up…</p>
		{/if}
		<p class="muted">Items come from {ui.bagOwner}'s bag</p>
	{:else if ui.kind === 'loading'}
		<p>{ui.text}</p>
	{:else}
		<p>{ui.text}</p>
		<button class="text" onclick={ondismiss}>OK</button>
	{/if}
</div>

<style>
	.banner {
		margin: 8px 12px 0;
		padding: 8px 14px;
		border-radius: 10px;
		background: var(--dusk);
		color: var(--moon);
		font-size: 0.9rem;
	}
	p {
		margin: 3px 0;
	}
	.mine {
		color: var(--brass);
		font-weight: 650;
	}
	.muted {
		opacity: 0.75;
	}
	.warn {
		color: var(--brass);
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
