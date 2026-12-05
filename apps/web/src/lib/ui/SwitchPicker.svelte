<script lang="ts">
	interface Props {
		options: number[];
		describe: (slot: number) => string;
		onpick: (slot: number) => void;
	}
	let { options, describe, onpick }: Props = $props();
</script>

<div class="card" role="dialog">
	<p>Choose who goes in</p>
	{#each options as slot (slot)}
		<button class="row" onclick={() => onpick(slot)}>{describe(slot)}</button>
	{/each}
</div>

<style>
	.card {
		margin: 8px 12px 0;
		padding: 10px 14px;
		border-radius: 10px;
		background: var(--dusk);
		color: var(--moon);
		display: flex;
		flex-direction: column;
	}
	p {
		margin: 4px 0;
	}
	.row {
		text-align: left;
		padding: 11px 0;
		border: 0;
		border-bottom: 1px solid rgb(165 157 201 / 0.18);
		background: none;
		color: var(--moon);
		font: inherit;
		cursor: pointer;
	}
</style>
