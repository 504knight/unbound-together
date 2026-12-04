/**
 * What changed in the story flags and vars between two saves (for example just before and
 * just after a gym), to derive or check a recipe empirically. Covers the vanilla SaveBlock1
 * arrays only.
 */
import type { Read } from '../game/checks';
import { FLAGS_BYTES, readFlag, readVar, VARS_COUNT, VARS_START } from '../game/flags';

export interface ProgressDiff {
	flagsSet: number[];
	flagsCleared: number[];
	vars: { id: number; before: number; after: number }[];
}

export function diffProgress(before: Read, after: Read): ProgressDiff {
	const out: ProgressDiff = { flagsSet: [], flagsCleared: [], vars: [] };
	for (let flag = 0; flag < FLAGS_BYTES * 8; flag++) {
		const a = readFlag(before, flag);
		const b = readFlag(after, flag);
		if (!a && b) out.flagsSet.push(flag);
		if (a && !b) out.flagsCleared.push(flag);
	}
	for (let id = VARS_START; id < VARS_START + VARS_COUNT; id++) {
		const a = readVar(before, id);
		const b = readVar(after, id);
		if (a !== b) out.vars.push({ id, before: a, after: b });
	}
	return out;
}
