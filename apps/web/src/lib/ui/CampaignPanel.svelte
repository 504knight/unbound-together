<script lang="ts">
	import type { ApplierState } from '#lib/campaign/applier.ts';

	interface Props {
		state: ApplierState;
	}
	let { state }: Props = $props();
</script>

<div class="campaign" role="status">
	<p>Shared progress: {state.applied} of {state.head}</p>
	{#if state.blocked}
		<p class="warn">
			{state.blocked.label} is waiting for an app update. Nothing was changed in your game.
		</p>
	{:else if state.waiting}
		<p class="muted">{state.waiting.label}: recorded when you reach it in the story.</p>
	{:else if state.applied > state.acked}
		<p class="muted">Save in the game to finish.</p>
	{/if}
</div>

<style>
	.campaign p {
		margin: 6px 0;
	}
	.muted {
		opacity: 0.75;
	}
	.warn {
		color: var(--brass);
	}
</style>
