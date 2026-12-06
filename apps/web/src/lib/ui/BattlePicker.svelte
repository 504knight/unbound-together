<script lang="ts">
	interface Props {
		slots: number[];
		maxPick: number;
		/** A line for the Pokémon in a party slot. */
		describe: (slot: number) => string;
		onpick: (slots: number[]) => void;
		ondecline: () => void;
	}
	let { slots, maxPick, describe, onpick, ondecline }: Props = $props();
	let chosen: number[] = $state([]);

	function toggle(slot: number) {
		if (chosen.includes(slot)) chosen = chosen.filter((s) => s !== slot);
		else if (chosen.length < maxPick) chosen = [...chosen, slot];
	}
</script>

<div class="card" role="dialog">
	<p>Pick up to {maxPick}. One healthy Pokémon stays home.</p>
	<ul>
		{#each slots as slot (slot)}
			<li>
				<label>
					<input
						type="checkbox"
						checked={chosen.includes(slot)}
						disabled={!chosen.includes(slot) && chosen.length >= maxPick}
						onchange={() => toggle(slot)}
					/>
					{describe(slot)}
				</label>
			</li>
		{/each}
	</ul>
	<div class="actions">
		<button class="text" disabled={chosen.length === 0} onclick={() => onpick(chosen)}>Go</button>
		<button class="text" onclick={ondecline}>Not now</button>
	</div>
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
	ul {
		list-style: none;
		margin: 6px 0;
		padding: 0;
	}
	li {
		padding: 6px 0;
	}
	.actions {
		display: flex;
		gap: 20px;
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
	.text:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
