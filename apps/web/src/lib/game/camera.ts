/**
 * The local player's exact position as the camera shows it, mid-step included (ADR 0004).
 * gSpriteCoordOffsetX/Y scroll 16 px per tile; offset + 16 × tile is constant while the
 * player stands on one map, so it is learned at rest and the glide read back from it.
 * "At rest" also needs the tile and offset unchanged since the last frame: on a step's
 * first frame the tile has already moved while tileTransitionState still reads 0.
 */
import type { Read } from './checks';
import type { PlayerState } from './player-state';
import { AVATAR_TILE_TRANSITION, candidate } from './symbols';

export class CameraTracker {
	#map = '';
	#k: { x: number; y: number } | null = null;
	#last = '';

	/** The camera's fractional tile, or null until known on this map or when off by a tile. */
	at(read: Read, self: PlayerState): { x: number; y: number } | null {
		const map = `${self.mapGroup}.${self.mapNum}`;
		if (map !== this.#map) {
			this.#map = map;
			this.#k = null;
		}
		const b = read(candidate('gSpriteCoordOffsetX').address, 4);
		const v = new DataView(b.buffer, b.byteOffset, 4);
		const ox = v.getInt16(0, true);
		const oy = v.getInt16(2, true);
		const still = `${map} ${self.x},${self.y} ${ox},${oy}`;
		const unchanged = still === this.#last;
		this.#last = still;
		const idle = read(candidate('gPlayerAvatar').address + AVATAR_TILE_TRANSITION, 1)[0] === 0;
		if (idle && unchanged) this.#k = { x: ox + 16 * self.x, y: oy + 16 * self.y };
		if (!this.#k) return null;
		const x = (this.#k.x - ox) / 16;
		const y = (this.#k.y - oy) / 16;
		return Math.abs(x - self.x) <= 1 && Math.abs(y - self.y) <= 1 ? { x, y } : null;
	}
}
