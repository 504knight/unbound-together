<script lang="ts">
	import '@fontsource-variable/bricolage-grotesque';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Unbound Together</title>
</svelte:head>

{@render children()}

<style>
	:global(:root) {
		--night: #16112e;
		--dusk: #2a2150;
		--ridge: #3b3170;
		--brass: #e8b44c;
		--moon: #eeeaf8;
		--mist: #a59dc9;
		--ember: #f2785c;
		color-scheme: dark;
	}
	:global(html, body) {
		margin: 0;
		height: 100%;
		background: var(--night);
		color: var(--moon);
		font-family: 'Bricolage Grotesque Variable', system-ui, sans-serif;
		font-size: 17px;
		line-height: 1.45;
		-webkit-text-size-adjust: 100%;
		overscroll-behavior: none;
	}
	@media (prefers-reduced-motion: reduce) {
		:global(*) {
			transition: none !important;
			animation: none !important;
		}
	}
</style>
