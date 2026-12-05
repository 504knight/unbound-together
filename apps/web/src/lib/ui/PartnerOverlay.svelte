<script lang="ts">
	/**
	 * Draws the partner over the game screen and publishes the local position. The partner is
	 * their own overworld sprite, decoded from this player's ROM (ADR 0003), or an original
	 * marker when no valid sprite is known. Purely cosmetic: it only reads memory.
	 */
	import { onDestroy, onMount } from 'svelte';
	import { partnerScreenPos } from '#lib/coop/presence.ts';
	import type { RoomController } from '#lib/coop/room.svelte.ts';
	import { CameraTracker } from '#lib/game/camera.ts';
	import { applyTints, type Tint } from '#lib/game/scene-tint.ts';
	import type { PlayerState } from '#lib/game/player-state.ts';
	import { walkFrame } from '#lib/game/walk-cycle.ts';
	import { spriteFrames } from '#lib/ui/sprite-frames.ts';

	interface Props {
		room: RoomController;
		/** The local player's state, or null when it can't be read (not playing). */
		readSelf: () => PlayerState | null;
		/** True while the game isn't showing the plain overworld: a battle, a menu, a
		 * conversation or a scene. */
		hidden: () => boolean;
		/** Follows the scene's tint (screen fade, then time of day); call once per frame. */
		tint: () => readonly Tint[];
		/** Reads this player's emulator memory (bus addresses): the camera, and the ROM the
		 * partner's sprite comes from. */
		readMemory: (address: number, length: number) => Uint8Array;
		/** The emulator's frame counter: tells a new game frame from a second read of one. */
		emulatorFrame: () => number;
	}
	let { room, readSelf, hidden, tint, readMemory, emulatorFrame }: Props = $props();

	const SCALE = 4;
	const COLOR = '#5ec8e5';
	let canvas: HTMLCanvasElement;
	let hud = $state('');
	let raf = 0;
	let frame = 0;
	const camera = new CameraTracker();
	const rom = (a: number, n: number) => readMemory(a, n);
	const spriteImage = spriteFrames(rom);

	function draw(now: number) {
		raf = requestAnimationFrame(draw);
		const ctx = canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
		ctx.clearRect(0, 0, 240, 160);
		const self = readSelf();
		room.publish(self, frame++);
		// Every frame, drawn or not, so the tint is current when the partner reappears.
		const tints = tint();
		// Where the camera is, mid-step included, so the partner stays on its tile while the
		// local player walks or runs. Read every frame, partner or not, so it stays current.
		const me = self && camera.at(rom, self, emulatorFrame());
		const partner = room.partnerAt(now);
		const name = room.partner?.displayName ?? '';
		if (!self || !me || !partner) {
			hud = '';
			return;
		}
		const pos = partnerScreenPos({ ...self, ...me }, partner);
		if (!pos) {
			hud = `${name} is on another map`;
			return;
		}
		hud = '';
		if (hidden()) return;
		const cx = pos.x + 8;
		const cy = pos.y + 8;
		const sent = room.partnerSprite();
		// Walking and running animate here from the ROM; anything else shows the sender's frame.
		const own = sent && walkFrame(rom, sent, partner);
		const look = sent && own ? { ...sent, ...own } : sent;
		// Tinted like the scene; the frame cache is keyed by colour, so a steady tint decodes once.
		const ref = look && { ...look, colors: applyTints(look.colors, tints) };
		const sprite = ref && spriteImage(ref);
		if (ref && sprite) {
			// Bottom centre of the sprite on the bottom centre of the partner's tile, as the game
			// places the player (32×32 at OAM (104, 56) over the feet tile at (112, 72)).
			const top = pos.y + 16 - ref.height;
			ctx.imageSmoothingEnabled = false;
			ctx.drawImage(sprite.img, cx - ref.width / 2, top);
			// Baseline 4 px above the head: descenders and the outline reach ~2.25 px below it,
			// leaving a clear gap. Measured per frame, since the empty space above the head
			// differs between looks, bikes and surfing.
			label(ctx, name, cx, top + sprite.headTop - 4);
			return;
		}
		ctx.beginPath();
		ctx.arc(cx, cy, 5, 0, Math.PI * 2);
		ctx.fillStyle = COLOR;
		ctx.fill();
		ctx.lineWidth = 1;
		ctx.strokeStyle = '#0b1622';
		ctx.stroke();
		label(ctx, name, cx, cy - 8);
	}

	function label(ctx: CanvasRenderingContext2D, text: string, x: number, y: number) {
		ctx.font = '600 6px system-ui, sans-serif';
		ctx.textAlign = 'center';
		ctx.lineWidth = 2;
		ctx.lineJoin = 'round'; // miter joins spike on letters like M
		ctx.strokeStyle = '#0b1622';
		ctx.strokeText(text, x, y);
		ctx.fillStyle = '#fff';
		ctx.fillText(text, x, y);
	}

	onMount(() => {
		raf = requestAnimationFrame(draw);
	});
	onDestroy(() => cancelAnimationFrame(raf));
</script>

<canvas
	bind:this={canvas}
	class="overlay"
	width={240 * SCALE}
	height={160 * SCALE}
	aria-hidden="true"
></canvas>
{#if hud}<p class="hud" role="status">{hud}</p>{/if}

<style>
	.overlay {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		pointer-events: none;
	}
	.hud {
		position: absolute;
		left: 8px;
		top: 8px;
		margin: 0;
		padding: 4px 10px;
		border-radius: 999px;
		background: rgb(0 0 0 / 0.55);
		color: #fff;
		font-size: 0.8rem;
		pointer-events: none;
	}
</style>
