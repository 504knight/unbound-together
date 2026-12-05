/**
 * What changed in the story flags and vars between two saves (for example just before and
 * just after a gym), to derive or check a recipe empirically. Covers the vanilla SaveBlock1
 * arrays and CFRU's expanded flags and vars, where the leader and story flags live.
 */
import type { Read } from '../game/checks';
import {
	EXPANDED_FLAGS_END,
	EXPANDED_VARS_END,
	EXPANDED_VARS_START,
	readFlag,
	readVar,
	VARS_COUNT,
	VARS_START
} from '../game/flags';

const VAR_RANGES = [
	[VARS_START, VARS_START + VARS_COUNT],
	[EXPANDED_VARS_START, EXPANDED_VARS_END]
] as const;

export interface ProgressDiff {
	flagsSet: number[];
	flagsCleared: number[];
	vars: { id: number; before: number; after: number }[];
}

export function diffProgress(before: Read, after: Read): ProgressDiff {
	const out: ProgressDiff = { flagsSet: [], flagsCleared: [], vars: [] };
	for (let flag = 0; flag < EXPANDED_FLAGS_END; flag++) {
		const a = readFlag(before, flag);
		const b = readFlag(after, flag);
		if (!a && b) out.flagsSet.push(flag);
		if (a && !b) out.flagsCleared.push(flag);
	}
	for (const [start, end] of VAR_RANGES) {
		for (let id = start; id < end; id++) {
			const a = readVar(before, id);
			const b = readVar(after, id);
			if (a !== b) out.vars.push({ id, before: a, after: b });
		}
	}
	return out;
}
