/**
 * Overworld presence: when to publish this player's position, and where to draw the
 * partner. Cosmetic only; nothing here touches either player's save.
 */
import { samePlayerState, type PlayerState } from '../game/player-state';

export const PUBLISH_MIN_MS = 100;
/** One walking step: 16 frames at 60 fps. */
export const STEP_MS = 267;
const TILE_PX = 16;
/**
 * Screen pixel (top-left) of the tile the player stands on: the camera keeps the player's
 * feet tile at the screen centre (120, 80). Checked against a partner 6 tiles east.
 */
export const PLAYER_ANCHOR = { x: 112, y: 72 };

export class PresencePublisher {
	#last: PlayerState | null = null;
	#lastAt = -Infinity;

	constructor(
		private readonly send: (s: PlayerState, frame: number) => void,
		private readonly now: () => number
	) {}

	/** Call every frame with the current state; sends only changes, at most every PUBLISH_MIN_MS. */
	offer(s: PlayerState | null, frame: number): void {
		if (s === null || samePlayerState(s, this.#last)) return;
		const t = this.now();
		if (t - this.#lastAt < PUBLISH_MIN_MS) return;
		this.#last = s;
		this.#lastAt = t;
		this.send(s, frame);
	}

	/** Forget the last sent state, so the next offer sends (e.g. a partner just joined). */
	reset(): void {
		this.#last = null;
		this.#lastAt = -Infinity;
	}
}

export interface Timed {
	state: PlayerState;
	atMs: number;
}

/** The partner's tile position at nowMs, walking from prev to cur over one step. */
export function interpolate(
	prev: Timed | null,
	cur: Timed,
	nowMs: number,
	stepMs = STEP_MS
): { x: number; y: number } {
	const to = { x: cur.state.x, y: cur.state.y };
	if (
		!prev ||
		prev.state.mapGroup !== cur.state.mapGroup ||
		prev.state.mapNum !== cur.state.mapNum ||
		Math.abs(cur.state.x - prev.state.x) + Math.abs(cur.state.y - prev.state.y) > 1
	)
		return to;
	const t = Math.min(1, Math.max(0, (nowMs - cur.atMs) / stepMs));
	return {
		x: prev.state.x + (to.x - prev.state.x) * t,
		y: prev.state.y + (to.y - prev.state.y) * t
	};
}

/** Screen pixel of the partner's tile, or null when the partner is on another map. */
export function partnerScreenPos(
	self: PlayerState,
	partner: { x: number; y: number; mapGroup: number; mapNum: number }
): { x: number; y: number } | null {
	if (partner.mapGroup !== self.mapGroup || partner.mapNum !== self.mapNum) return null;
	return {
		x: PLAYER_ANCHOR.x + TILE_PX * (partner.x - self.x),
		y: PLAYER_ANCHOR.y + TILE_PX * (partner.y - self.y)
	};
}
