/**
 * Applies the room's shared progress to this player's own game: one event at a time, in
 * version order, only at a safe point, with a backup first. The server hears about it only
 * after the next in-game save (CampaignAck), so quitting without saving just delivers the
 * event again; applying is idempotent because each recipe's marker is checked first.
 */
import type { Read, Write } from '../game/checks';
import { readFlag, VARS_STATUS, writeFlag, writeVar } from '../game/flags';
import type { Recipe } from './recipes';

export interface ApplierDeps {
	read: Read;
	write: Write;
	isSafe(): boolean;
	backup(): Promise<void>;
	sendAck(version: number): void;
	recipes: ReadonlyMap<string, Recipe>;
	/** DEV only: apply candidate recipes and write candidate layouts. */
	allowCandidates: boolean;
	/** Called after a recipe's writes (not when its marker was already set). */
	onApplied?(label: string, version: number): void;
}

export interface CampaignEventIn {
	version: number;
	eventId: string;
	recipeId: string;
}

export interface ApplierState {
	head: number;
	acked: number;
	applied: number;
	blocked: { version: number; label: string; reason: 'unknown-recipe' | 'unverified' } | null;
}

export type TickResult = 'idle' | 'waiting' | 'applied' | 'blocked';

export class CampaignApplier {
	#head = 0;
	#acked = 0;
	#applied = 0;
	#blocked: ApplierState['blocked'] = null;
	#busy = false;
	/** `applied` when the core last flushed the save: later writes aren't in that save. */
	#savedUpTo: number | null = null;
	readonly #events = new Map<number, CampaignEventIn>();

	constructor(private readonly deps: ApplierDeps) {}

	get state(): ApplierState {
		return { head: this.#head, acked: this.#acked, applied: this.#applied, blocked: this.#blocked };
	}

	/** CampaignStatus: everything up to `acked` is already in this player's saved game. */
	status(s: { head: number; acked: number }): void {
		this.#head = Math.max(this.#head, s.head);
		this.#acked = Math.max(this.#acked, s.acked);
		this.#applied = Math.max(this.#applied, this.#acked);
	}

	receive(e: CampaignEventIn): void {
		this.#head = Math.max(this.#head, e.version);
		if (e.version <= this.#applied || this.#events.has(e.version)) return;
		this.#events.set(e.version, e);
	}

	/** Applies at most the next event. Call regularly while the game runs. */
	async tick(): Promise<TickResult> {
		if (this.#busy) return 'waiting';
		const e = this.#events.get(this.#applied + 1);
		if (!e) return 'idle';
		const recipe = this.deps.recipes.get(e.recipeId);
		if (!recipe) return this.#block(e.version, e.recipeId, 'unknown-recipe');
		if (!this.#writable(recipe)) return this.#block(e.version, recipe.label, 'unverified');
		this.#blocked = null;
		if (!this.deps.isSafe()) return 'waiting';
		if (readFlag(this.deps.read, recipe.marker)) {
			this.#applied = e.version;
			return 'applied';
		}
		this.#busy = true;
		try {
			await this.deps.backup();
			// The game kept running during the backup: re-check before touching memory.
			if (!this.deps.isSafe()) return 'waiting';
			const opts = { allowCandidate: this.deps.allowCandidates };
			for (const op of recipe.ops) {
				if (op.op === 'setFlag') writeFlag(this.deps.read, this.deps.write, op.flag, opts);
				else writeVar(this.deps.read, this.deps.write, op.id, op.value, opts);
			}
			this.#applied = e.version;
			this.deps.onApplied?.(recipe.label, e.version);
			return 'applied';
		} finally {
			this.#busy = false;
		}
	}

	/**
	 * The core flushed the game's save (call it synchronously from that callback). Events
	 * applied after this point are not in that save, so saveWritten won't ack them. The
	 * game is saving from its menu, never at a safe point, so nothing applies between the
	 * game's own write and this flush in practice.
	 */
	saveFlushed(): void {
		this.#savedUpTo ??= this.#applied;
	}

	/**
	 * The save has settled. Acks every event applied before the flush whose marker is still
	 * set, in order; from the first one whose marker is gone (an older state was loaded),
	 * events apply again.
	 */
	saveWritten(): void {
		const upTo = this.#savedUpTo ?? this.#applied;
		this.#savedUpTo = null;
		let saved = this.#acked;
		while (saved < upTo) {
			const e = this.#events.get(saved + 1);
			const recipe = e && this.deps.recipes.get(e.recipeId);
			if (!recipe || !readFlag(this.deps.read, recipe.marker)) break;
			saved++;
		}
		if (saved < upTo) this.#applied = saved;
		if (saved > this.#acked) {
			this.#acked = saved;
			this.deps.sendAck(saved);
		}
	}

	#writable(recipe: Recipe): boolean {
		if (this.deps.allowCandidates) return true;
		if (recipe.status !== 'verified') return false;
		return recipe.ops.every((op) => op.op === 'setFlag' || VARS_STATUS === 'verified');
	}

	#block(version: number, label: string, reason: 'unknown-recipe' | 'unverified'): TickResult {
		this.#blocked = { version, label, reason };
		return 'blocked';
	}
}
