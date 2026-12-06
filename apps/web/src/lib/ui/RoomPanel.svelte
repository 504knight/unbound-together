<script lang="ts">
	import type { RoomController } from '#lib/coop/room.svelte.ts';

	interface Props {
		room: RoomController;
		romSha1: string;
		/** Invite code from a `?join=CODE` link. */
		joinCode?: string;
		/** False during a co-op battle: leaving would strand it. */
		canLeave?: boolean;
	}
	let { room, romSha1, joinCode = '', canLeave = true }: Props = $props();

	const NAME_KEY = 'ut-name';
	let name = $state(globalThis.localStorage?.getItem(NAME_KEY) ?? '');
	let code = $state('');
	let copied = $state(false);
	let renaming = $state(false);
	let draft = $state('');
	/** The name the room knows us by, else the one saved on this device. */
	const myName = $derived(
		room.members.find((m) => m.userId === room.userId)?.displayName ||
			name ||
			(globalThis.localStorage?.getItem(NAME_KEY) ?? '')
	);
	$effect(() => {
		if (!code) code = joinCode || room.lastRoomCode;
	});

	const statusText: Record<typeof room.conn, string> = {
		idle: '',
		connecting: 'Connecting…',
		online: 'Connected',
		reconnecting: 'Connection lost. Reconnecting…',
		'room-lost': '',
		closed: ''
	};
	const connected = $derived(
		room.conn === 'online' || room.conn === 'reconnecting' || room.conn === 'connecting'
	);
	const link = $derived(room.code ? `${location.origin}/?join=${room.code}` : '');

	function start(e: SubmitEvent) {
		e.preventDefault();
		const trimmed = name.trim();
		if (!trimmed) return;
		localStorage.setItem(NAME_KEY, trimmed);
		room.start(trimmed, romSha1);
	}

	/** A fresh Hello with the new name: same player, same room; the partner sees it at once. */
	function rename(e: SubmitEvent) {
		e.preventDefault();
		const trimmed = draft.trim();
		if (!trimmed) return;
		renaming = false;
		if (trimmed === myName) return;
		name = trimmed;
		localStorage.setItem(NAME_KEY, trimmed);
		room.start(trimmed, romSha1);
	}

	function join(e: SubmitEvent) {
		e.preventDefault();
		if (code.trim()) room.join(code);
	}

	async function copyLink() {
		await navigator.clipboard.writeText(link);
		copied = true;
		setTimeout(() => (copied = false), 2000);
	}
</script>

<section class="room">
	{#if !connected}
		<form onsubmit={start}>
			<label>
				Your name
				<input bind:value={name} maxlength="20" autocomplete="nickname" required />
			</label>
			<button class="row" type="submit">Play together</button>
		</form>
	{:else}
		{#if renaming}
			<form onsubmit={rename}>
				<label>
					Your name
					<!-- svelte-ignore a11y_autofocus -->
					<input bind:value={draft} maxlength="20" autocomplete="nickname" required autofocus />
				</label>
				<div class="actions">
					<button class="text" type="submit">Save</button>
					<button class="text" type="button" onclick={() => (renaming = false)}>Cancel</button>
				</div>
			</form>
		{:else}
			<p class="you">
				Playing as <strong>{myName}</strong>
				<button
					class="text"
					onclick={() => {
						draft = myName;
						renaming = true;
					}}
				>
					Change name
				</button>
			</p>
		{/if}
	{/if}
	{#if connected && !room.code}
		<p class="status">{statusText[room.conn]}</p>
		<button class="row" onclick={() => room.create()} disabled={room.conn !== 'online'}>
			Create room
		</button>
		<form onsubmit={join}>
			<label>
				Invite code
				<input
					bind:value={code}
					maxlength="6"
					autocapitalize="characters"
					autocomplete="off"
					spellcheck="false"
					class="code"
				/>
			</label>
			<button class="row" type="submit" disabled={room.conn !== 'online'}>Join</button>
		</form>
	{:else if connected}
		<p class="status">{statusText[room.conn]}</p>
		<p class="invite">
			Invite code <strong class="code">{room.code}</strong>
			<button class="text" onclick={copyLink}>{copied ? 'Copied' : 'Copy link'}</button>
		</p>
		<ul>
			{#each room.members as m (m.userId)}
				<li>
					<span class="dot" class:online={m.online} aria-hidden="true"></span>
					{m.displayName}{m.userId === room.userId ? ' (you)' : ''}
					<small>{m.online ? 'online' : 'offline'}</small>
				</li>
			{/each}
		</ul>
		{#if room.members.length < 2}<p class="muted">Waiting for your partner to join…</p>{/if}
		<button class="row" disabled={!canLeave} onclick={() => room.leave()}>Leave room</button>
		{#if !canLeave}<p class="muted">You can leave once the battle is over.</p>{/if}
	{/if}
	{#if room.error}<p class="error" role="alert">{room.error}</p>{/if}
</section>

<style>
	/* Same look as the menu sheet's rows and text buttons. */
	.row {
		text-align: left;
		padding: 13px 0;
		border: 0;
		border-bottom: 1px solid rgb(165 157 201 / 0.18);
		background: none;
		color: var(--moon);
		font: inherit;
		cursor: pointer;
	}
	.row:disabled {
		opacity: 0.5;
		cursor: default;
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
	.room {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	form {
		display: flex;
		flex-direction: column;
		gap: 8px;
	}
	label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		color: var(--mist);
		font-size: 0.9rem;
	}
	input {
		font: inherit;
		font-size: 1rem;
		padding: 10px 12px;
		border-radius: 10px;
		border: 1px solid var(--ridge);
		background: var(--night);
		color: var(--moon);
	}
	.code {
		font-family: ui-monospace, monospace;
		letter-spacing: 0.15em;
		text-transform: uppercase;
	}
	.status,
	.muted {
		margin: 0;
		color: var(--mist);
		font-size: 0.9rem;
	}
	.you {
		margin: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		color: var(--mist);
	}
	.you strong {
		color: var(--moon);
	}
	.actions {
		display: flex;
		gap: 20px;
	}
	.invite {
		margin: 0;
		display: flex;
		align-items: center;
		gap: 10px;
		color: var(--moon);
	}
	.invite strong {
		font-size: 1.3rem;
		color: var(--brass);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	li {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 0;
		color: var(--moon);
	}
	li small {
		color: var(--mist);
	}
	.dot {
		width: 9px;
		height: 9px;
		border-radius: 50%;
		background: var(--mist);
	}
	.dot.online {
		background: #6fd08c;
	}
	.error {
		margin: 0;
		padding: 10px 12px;
		border-left: 3px solid var(--ember);
		background: rgb(242 120 92 / 0.1);
		color: var(--moon);
	}
</style>
