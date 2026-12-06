/**
 * Gym leader trainer IDs for Unbound 2.1.1.1 (docs/research/gym-leaders.md).
 *
 * Each leader script does `setvar 0x8000 <gym>`, `callasm 0x09ECA98D`, then
 * `trainerbattle 3 0x800D`: the routine picks the ID from var 0x50DF, so each gym has
 * four. `trainerIds[v]` is the ID for 0x50DF = v (0–3); any other value uses `trainerIds[0]`.
 * All 32 are class 0x54 entries of gTrainers (0x0823EAC8) with one leader name per gym.
 */
export interface GymLeader {
	gym: number;
	name: string;
	trainerIds: readonly [number, number, number, number];
	/** Leader-script address that sets 0x8000 and starts the battle. */
	evidence: string;
	/** True once a runtime read of gTrainerBattleOpponent_A matched one of the IDs. */
	runtime: boolean;
}

const leader = (
	gym: number,
	name: string,
	trainerIds: GymLeader['trainerIds'],
	script: number
): GymLeader => ({
	gym,
	name,
	trainerIds,
	evidence: `setvar 0x8000 ${gym}; callasm 0x09ECA98D at 0x0${script.toString(16).toUpperCase()}`,
	runtime: false
});

export const GYM_LEADERS: readonly GymLeader[] = [
	leader(1, 'Mirskle', [0x006, 0x2cf, 0x2d0, 0x2d1], 0x9e726cf),
	leader(2, 'Véga', [0x19f, 0x2d2, 0x2d3, 0x2d4], 0x9e72bef),
	leader(3, 'Alice', [0x014, 0x2d5, 0x2d6, 0x2d7], 0x9e72e30),
	leader(4, 'Mel', [0x1a0, 0x2d8, 0x2d9, 0x2da], 0x9e7309c),
	leader(5, 'Galavan', [0x1a2, 0x2db, 0x2dc, 0x2dd], 0x9e731ce),
	leader(6, 'Big Mo', [0x1a3, 0x2e1, 0x2e2, 0x2e3], 0x9e7336a),
	leader(7, 'Tessy', [0x1a1, 0x2de, 0x2df, 0x2e0], 0x9e7352a),
	leader(8, 'Benjamin', [0x1a4, 0x2e4, 0x2e5, 0x2e6], 0x9e73665)
];

const BY_ID = new Map(GYM_LEADERS.flatMap((l) => l.trainerIds.map((id) => [id, l.gym] as const)));

/** The gym whose leader has this trainer ID, or null for any other trainer. */
export function gymForTrainer(trainerId: number): number | null {
	return BY_ID.get(trainerId) ?? null;
}
