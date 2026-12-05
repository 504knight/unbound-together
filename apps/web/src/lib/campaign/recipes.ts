/**
 * Shared-progress recipes: the save writes that give a player a milestone their partner
 * reached. Derived from the player's own ROM (docs/research/gym-recipes.md), never ROM bytes.
 *
 * A gym recipe writes what the gym's own badge script writes: the leader flag, the story
 * writes, then the badge (its marker) last, so an interrupted apply leaves no marker and
 * runs again. Gym trainers stay unbeaten and the item gift is left out (`skipped`). A
 * recipe applies only once the partner has reached that gym in their own story (`requires`),
 * so no story is skipped (design 2026-12-04, full gym recipes). Every recipe stays
 * 'candidate' (refused outside DEV) until a before/after fixture shows the full effect.
 */
import type { Read, Write } from '../game/checks';
import {
	clearFlag,
	FLAG_BADGE,
	flagStatus,
	readVar,
	varStatus,
	writeFlag,
	writeVar,
	type LayoutStatus,
	type WriteOptions
} from '../game/flags';

export type Op =
	| { op: 'setFlag'; flag: number }
	| { op: 'clearFlag'; flag: number }
	| { op: 'setVar'; id: number; value: number }
	/** Writes `value` only if the var is lower: never moves a partner's story back. */
	| { op: 'raiseVar'; id: number; value: number };

/** The recipe applies once story var `var` is at least `atLeast`. */
export interface StoryRequirement {
	var: number;
	atLeast: number;
	evidence: string;
}

export interface Recipe {
	id: string;
	label: string;
	/** Set once the recipe has been applied; checked first, so applying twice writes nothing. */
	marker: number;
	ops: Op[];
	/**
	 * When the partner's game is ready for it. Absent: always. 'not-located': no ready check
	 * is known yet, so it never applies (it would risk skipping story).
	 */
	requires?: StoryRequirement | 'not-located';
	status: 'candidate' | 'verified';
	evidence: string;
	/** Writes the game makes that this recipe does not, with the reason. */
	skipped: string[];
}

/** Whether the region `op` writes is verified for this game. */
export function opStatus(op: Op): LayoutStatus {
	return op.op === 'setFlag' || op.op === 'clearFlag' ? flagStatus(op.flag) : varStatus(op.id);
}

export function applyOp(read: Read, write: Write, op: Op, opts?: WriteOptions): void {
	switch (op.op) {
		case 'setFlag':
			return writeFlag(read, write, op.flag, opts);
		case 'clearFlag':
			return clearFlag(read, write, op.flag, opts);
		case 'setVar':
			return writeVar(read, write, op.id, op.value, opts);
		case 'raiseVar':
			if (readVar(read, op.id) < op.value) writeVar(read, write, op.id, op.value, opts);
			return;
	}
}

const hex = (n: number) => `0x${n.toString(16)}`;

interface GymScript {
	script: number;
	leaderFlag: number;
	trainerFlags: number[];
	/** The badge script's other story writes, in script order. */
	story: Op[];
	requires: StoryRequirement | 'not-located';
	/** Writes the script makes that are deliberately left out, with the reason. */
	skip?: string[];
}

const STORY_VAR = 0x5011;
const raise = (value: number): Op => ({ op: 'raiseVar', id: STORY_VAR, value });
const ready = (atLeast: number, evidence: string): StoryRequirement => ({
	var: STORY_VAR,
	atLeast,
	evidence
});

// docs/research/gym-recipes.md: badge scripts, the leader flag each sets, the gym trainers
// marked beaten (settrainerflag) and other story writes.
const GYMS: GymScript[] = [
	{
		script: 0x09e727ce,
		leaderFlag: 0x16cd,
		trainerFlags: [0x0d, 0x8e],
		story: [{ op: 'setFlag', flag: 0x18d8 }, { op: 'clearFlag', flag: 0x9a6 }, raise(21)],
		requires: ready(20, 'setvar 0x5011 20 at 0x09e86eae, compare 0x5011 20 at 0x08ba69dc (static)')
	},
	{
		script: 0x09e72c03,
		leaderFlag: 0x16ce,
		trainerFlags: [0x0f, 0x10, 0x11, 0x12],
		story: [raise(32)],
		requires: ready(31, 'setvar 0x5011 31 at 0x09e684bd, compare 0x5011 31 at 0x09e79bf9 (static)')
	},
	{
		script: 0x09e72e44,
		leaderFlag: 0x16cf,
		trainerFlags: [0x131, 0x132, 0x133, 0x12c, 0x12d, 0x12e],
		story: [raise(41)],
		requires: ready(40, 'setvar 0x5011 40 at 0x09e565e7, compare 0x5011 40 at 0x09e561e2 (static)')
	},
	{
		script: 0x09e730b0,
		leaderFlag: 0x16d0,
		trainerFlags: [0x10b, 0x113, 0x10a, 0x10c, 0x9b, 0x63, 0x1ec],
		story: [{ op: 'clearFlag', flag: 0x93d }],
		requires: 'not-located'
	},
	{
		script: 0x09e731e7,
		leaderFlag: 0x16d1,
		trainerFlags: [0x152, 0x151, 0x1d1, 0xb4, 0xb0, 0x22, 0xde, 0x11d, 0xa8],
		story: [],
		requires: 'not-located'
	},
	{
		script: 0x09e7337e,
		leaderFlag: 0x16d2,
		trainerFlags: [0x23, 0x24, 0x25],
		story: [],
		requires: 'not-located'
	},
	{
		script: 0x09e73542,
		leaderFlag: 0x16d3,
		trainerFlags: [0x21d, 0x21e, 0x21f, 0x220],
		story: [],
		requires: 'not-located'
	},
	{
		script: 0x09e73679,
		leaderFlag: 0x16d4,
		trainerFlags: [0x1a6, 0x1a7, 0x1a8, 0x1a9],
		story: [
			{ op: 'clearFlag', flag: 0x1605 },
			{ op: 'setFlag', flag: 0x16dd },
			{ op: 'clearFlag', flag: 0x161a }
		],
		requires: 'not-located',
		skip: [
			'clearflag 0x1 (FLAG_TEMP_1: vanilla FireRed clears it on map load; not checked in Unbound)'
		]
	}
];

export const GYM_RECIPES: ReadonlyMap<string, Recipe> = new Map(
	GYMS.map((g, i): [string, Recipe] => {
		const n = i + 1;
		const badge = FLAG_BADGE(n);
		return [
			`gym-${n}`,
			{
				id: `gym-${n}`,
				label: `Gym ${n}`,
				marker: badge,
				ops: [{ op: 'setFlag', flag: g.leaderFlag }, ...g.story, { op: 'setFlag', flag: badge }],
				requires: g.requires,
				status: 'candidate',
				evidence: `badge script at 0x${g.script.toString(16).padStart(8, '0')} (static decode); no before/after fixture`,
				skipped: [
					`settrainerflag ${g.trainerFlags.map(hex).join(', ')} (owner: gym trainers stay unbeaten)`,
					"post-battle item gift (backlog: both players' bags)",
					...(g.skip ?? [])
				]
			}
		];
	})
);
