/**
 * Plays the partner's steps back at the game's own speed (ADR 0004). Updates arrive
 * unevenly; each tile change becomes a step that lasts its real duration. Steps that
 * arrive while another is playing follow it back to back, so the buffer absorbs network
 * jitter; a step after standing waits PLAYBACK_DELAY_MS to rebuild that buffer.
 */
import type { PlayerState } from '../game/player-state';
import { STEP_MS } from './presence';

export const PLAYBACK_DELAY_MS = 120;
/** More unfinished steps than this and the partner snaps to the latest tile. */
export const MAX_BEHIND_STEPS = 4;
/** Speed-up for a step that starts this much later than the buffer asks: the partner is behind. */
const CATCH_UP = 1.5;
const CATCH_UP_AFTER_MS = 50;

export interface PartnerPose {
	/** Fractional tiles. */
	x: number;
	y: number;
	mapGroup: number;
	mapNum: number;
	facing: number;
	/** 0..1 progress through the step being played, or null when standing. */
	stepProgress: number | null;
	/** Game frames per tile of the step being played (0 when standing). */
	stepFrames: number;
	/** 0 or 1: which half of the two-step walk loop this step is (ADR 0004). */
	stepParity: 0 | 1;
	movement: number;
}

interface Step {
	from: PlayerState;
	to: PlayerState;
	arrivedMs: number;
}

interface Playing extends Step {
	startMs: number;
	durMs: number;
	parity: 0 | 1;
}

const stepMs = (s: PlayerState) => (s.stepFrames ? (s.stepFrames * 1000) / 60 : STEP_MS);

export class StepPlayer {
	/** The latest state pushed: where the partner ends up. */
	#latest: PlayerState | null = null;
	#waiting: Step[] = [];
	#playing: Playing | null = null;

	push(state: PlayerState, atMs: number): void {
		const prev = this.#latest;
		this.#latest = state;
		if (!prev) return;
		const moved = Math.abs(prev.x - state.x) + Math.abs(prev.y - state.y);
		if (moved === 0 && prev.mapGroup === state.mapGroup && prev.mapNum === state.mapNum) return;
		const sameMap = prev.mapGroup === state.mapGroup && prev.mapNum === state.mapNum;
		this.#advance(atMs);
		if (!sameMap || moved !== 1) return this.#snap();
		this.#waiting.push({ from: prev, to: state, arrivedMs: atMs });
		if (this.#waiting.length + (this.#playing ? 1 : 0) > MAX_BEHIND_STEPS) this.#snap();
	}

	at(nowMs: number): PartnerPose | null {
		const latest = this.#latest;
		if (!latest) return null;
		this.#advance(nowMs);
		const p = this.#playing;
		if (!p || nowMs >= p.startMs + p.durMs) {
			const rest = this.#waiting[0]?.from;
			const s = rest ?? latest;
			return { ...pose(s), facing: rest ? s.facing : latest.facing, movement: latest.movement };
		}
		const t = (nowMs - p.startMs) / p.durMs;
		return {
			...pose(p.to),
			x: p.from.x + (p.to.x - p.from.x) * t,
			y: p.from.y + (p.to.y - p.from.y) * t,
			stepProgress: t,
			stepFrames: p.to.stepFrames ?? 0,
			stepParity: p.parity
		};
	}

	reset(): void {
		this.#latest = null;
		this.#snap();
	}

	#snap(): void {
		this.#waiting = [];
		this.#playing = null;
	}

	/** Start every waiting step whose start time is at or before nowMs. */
	#advance(nowMs: number): void {
		for (;;) {
			const p = this.#playing;
			const next = this.#waiting[0];
			if (!next) return;
			const prevEnd = p ? p.startMs + p.durMs : -Infinity;
			if (p && nowMs < prevEnd) return;
			const chained = next.arrivedMs <= prevEnd;
			const startMs = chained ? prevEnd : next.arrivedMs + PLAYBACK_DELAY_MS;
			if (nowMs < startMs) return;
			this.#waiting.shift();
			const behind = startMs - next.arrivedMs > PLAYBACK_DELAY_MS + CATCH_UP_AFTER_MS;
			this.#playing = {
				...next,
				startMs,
				durMs: stepMs(next.to) / (behind ? CATCH_UP : 1),
				parity: chained && p ? ((1 - p.parity) as 0 | 1) : 0
			};
		}
	}
}

function pose(s: PlayerState): PartnerPose {
	return {
		x: s.x,
		y: s.y,
		mapGroup: s.mapGroup,
		mapNum: s.mapNum,
		facing: s.facing,
		stepProgress: null,
		stepFrames: 0,
		stepParity: 0,
		movement: s.movement
	};
}
