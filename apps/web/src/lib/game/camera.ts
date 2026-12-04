/**
 * The local player's exact position as the camera shows it, mid-step included (ADR 0004).
 * gSpriteCoordOffsetX/Y scroll 16 px per tile; offset + 16 × tile is constant while the
 * player stands on one map, so it is learned at rest and the glide read back from it.
 *
 * "At rest" needs the tile and offset unchanged since an earlier emulator frame: on a
 * step's first frame the tile has already moved while tileTransitionState still reads 0,
 * and the display can read that same frame twice. Until the anchor is known (a new map,
 * after a connection), the position glides from the last tile at the step's own speed.
 */
import type { Read } from './checks';
import type { PlayerState } from './player-state';
import { AVATAR_TILE_TRANSITION, candidate } from './symbols';

/** Tile step per facing: 1 south, 2 north, 3 west, 4 east. */
const DIR: Record<number, [number, number]> = { 1: [0, 1], 2: [0, -1], 3: [-1, 0], 4: [1, 0] };

export class CameraTracker {
	#map = '';
	#k: { x: number; y: number } | null = null;
	#last = '';
	#lastFrame = -1;
	#tile: { x: number; y: number } | null = null;
	#glide: { fromX: number; fromY: number; frame: number } | null = null;

	/** Where the camera centres the player, in fractional tiles of the player's map. */
	at(read: Read, self: PlayerState, frame: number): { x: number; y: number } {
		const map = `${self.mapGroup}.${self.mapNum}`;
		const newMap = map !== this.#map;
		if (newMap) {
			this.#map = map;
			this.#k = null;
		}
		this.#track(self, frame, newMap);
		const b = read(candidate('gSpriteCoordOffsetX').address, 4);
		const v = new DataView(b.buffer, b.byteOffset, 4);
		const ox = v.getInt16(0, true);
		const oy = v.getInt16(2, true);
		const still = `${map} ${self.x},${self.y} ${ox},${oy}`;
		const unchanged = still === this.#last && frame > this.#lastFrame;
		if (still !== this.#last || frame > this.#lastFrame) {
			this.#last = still;
			this.#lastFrame = frame;
		}
		const idle = read(candidate('gPlayerAvatar').address + AVATAR_TILE_TRANSITION, 1)[0] === 0;
		if (idle && unchanged) this.#k = { x: ox + 16 * self.x, y: oy + 16 * self.y };
		if (this.#k) {
			const x = (this.#k.x - ox) / 16;
			const y = (this.#k.y - oy) / 16;
			if (Math.abs(x - self.x) <= 1 && Math.abs(y - self.y) <= 1) return { x, y };
		}
		return this.#glidePos(self, frame);
	}

	/** Note the frame each one-tile move began, for the glide fallback. */
	#track(self: PlayerState, frame: number, newMap: boolean): void {
		const prev = this.#tile;
		this.#tile = { x: self.x, y: self.y };
		if (!prev || (prev.x === self.x && prev.y === self.y && !newMap)) return;
		const [dx, dy] = DIR[self.facing] ?? [0, 0];
		const from = newMap ? { x: self.x - dx, y: self.y - dy } : prev;
		const oneTile = Math.abs(from.x - self.x) + Math.abs(from.y - self.y) === 1;
		this.#glide = oneTile ? { fromX: from.x, fromY: from.y, frame } : null;
	}

	#glidePos(self: PlayerState, frame: number): { x: number; y: number } {
		const g = this.#glide;
		if (!g) return { x: self.x, y: self.y };
		const t = Math.min(1, (frame - g.frame + 1) / (self.stepFrames || 16));
		return { x: g.fromX + (self.x - g.fromX) * t, y: g.fromY + (self.y - g.fromY) * t };
	}
}
