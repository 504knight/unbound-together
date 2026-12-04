/**
 * Memory-address CANDIDATES for Unbound 2.1.1.1, taken from CFRU's BPRE.ld.
 * None of these is trusted until docs/research/address-verification.md records
 * runtime and static evidence for it.
 */
export interface Candidate {
	name: string;
	address: number;
	size: number;
	source: 'CFRU BPRE.ld';
}

const c = (name: string, address: number, size: number): Candidate => ({ name, address, size, source: 'CFRU BPRE.ld' });

export const CANDIDATES = [
	c('gPlayerPartyCount', 0x2024029, 1),
	c('gPlayerParty', 0x2024284, 600),
	c('gEnemyParty', 0x202402c, 600),
	c('gSaveBlock1', 0x3005008, 4),
	c('gSaveBlock2', 0x300500c, 4),
	c('gMain', 0x30030f0, 0x40),
	c('gBattleTypeFlags', 0x2022b4c, 4),
	c('gBattleOutcome', 0x2023e8a, 1)
] as const satisfies readonly Candidate[];

export type CandidateName = (typeof CANDIDATES)[number]['name'];

export function candidate(name: CandidateName): Candidate {
	const found = CANDIDATES.find((x) => x.name === name);
	if (!found) throw new Error(`Unknown candidate ${name}`);
	return found;
}
