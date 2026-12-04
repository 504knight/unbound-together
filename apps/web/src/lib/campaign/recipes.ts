/**
 * Shared-progress recipes: the save writes that give a player a milestone their partner
 * reached. Derived from the player's own ROM (docs/research/gym-recipes.md), never ROM bytes.
 *
 * Every gym's badge script also writes flags and a story var outside the vanilla SaveBlock1
 * arrays (CFRU's expanded storage, not located yet) and sets the gym trainers' flags. Those
 * writes are listed in `skipped`: until they are understood, a recipe is only the badge,
 * which could leave the leader unbeatable without advancing the story. So every recipe stays
 * 'candidate' (refused outside DEV) until a before/after fixture shows the full effect.
 */
import { FLAG_BADGE } from '../game/flags';

export type Op = { op: 'setFlag'; flag: number } | { op: 'setVar'; id: number; value: number };

export interface Recipe {
	id: string;
	label: string;
	/** Set once the recipe has been applied; checked first, so applying twice writes nothing. */
	marker: number;
	ops: Op[];
	status: 'candidate' | 'verified';
	evidence: string;
	/** Writes the game makes that this recipe does not, with the reason. */
	skipped: string[];
}

const hex = (n: number) => `0x${n.toString(16)}`;

interface GymScript {
	script: number;
	leaderFlag: number;
	trainerFlags: number[];
	extra: string[];
}

// docs/research/gym-recipes.md: badge scripts, the leader flag each sets, the gym trainers
// marked beaten (settrainerflag) and other story writes.
const GYMS: GymScript[] = [
	{
		script: 0x09e727ce,
		leaderFlag: 0x16cd,
		trainerFlags: [0x0d, 0x8e],
		extra: ['setflag 0x18d8', 'clearflag 0x9a6', 'setvar 0x5011 21']
	},
	{
		script: 0x09e72c03,
		leaderFlag: 0x16ce,
		trainerFlags: [0x0f, 0x10, 0x11, 0x12],
		extra: ['setvar 0x5011 32']
	},
	{
		script: 0x09e72e44,
		leaderFlag: 0x16cf,
		trainerFlags: [0x131, 0x132, 0x133, 0x12c, 0x12d, 0x12e],
		extra: ['setvar 0x5011 41']
	},
	{
		script: 0x09e730b0,
		leaderFlag: 0x16d0,
		trainerFlags: [0x10b, 0x113, 0x10a, 0x10c, 0x9b, 0x63, 0x1ec],
		extra: ['clearflag 0x93d']
	},
	{
		script: 0x09e731e7,
		leaderFlag: 0x16d1,
		trainerFlags: [0x152, 0x151, 0x1d1, 0xb4, 0xb0, 0x22, 0xde, 0x11d, 0xa8],
		extra: []
	},
	{ script: 0x09e7337e, leaderFlag: 0x16d2, trainerFlags: [0x23, 0x24, 0x25], extra: [] },
	{ script: 0x09e73542, leaderFlag: 0x16d3, trainerFlags: [0x21d, 0x21e, 0x21f, 0x220], extra: [] },
	{
		script: 0x09e73679,
		leaderFlag: 0x16d4,
		trainerFlags: [0x1a6, 0x1a7, 0x1a8, 0x1a9],
		extra: ['clearflag 0x1', 'clearflag 0x1605', 'setflag 0x16dd', 'clearflag 0x161a']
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
				label: `Gym ${n} badge`,
				marker: badge,
				ops: [{ op: 'setFlag', flag: badge }],
				status: 'candidate',
				evidence: `badge script at 0x${g.script.toString(16).padStart(8, '0')} (static decode); no before/after fixture`,
				skipped: [
					`setflag ${hex(g.leaderFlag)} (expanded flag storage not located)`,
					...g.extra.map((w) => `${w} (expanded storage or story state not understood)`),
					`settrainerflag ${g.trainerFlags.map(hex).join(', ')} (trainer flag base not verified)`,
					'post-battle item gift (bag layout not verified)'
				]
			}
		];
	})
);
