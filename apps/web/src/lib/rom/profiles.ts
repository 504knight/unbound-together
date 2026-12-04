import type { RomProfile } from './intake';

/**
 * Pokémon Unbound 2.1.1.1 (English), the only supported build.
 * Evidence: UPS footer CRCs (src dd88761c → dst 4b3d4957) and the hashes below;
 * see docs/research/repository-audit.md §0.
 */
export const UNBOUND_2_1_1_1: RomProfile = {
	id: 'unbound-2.1.1.1-en',
	label: 'Pokémon Unbound 2.1.1.1',
	sha1: 'b4776b82a4c7915d0fadeaa27e013523f99dfd94',
	base: {
		label: 'Pokémon FireRed (USA) 1.0',
		sha1: '41cb23d8dccc8ebd7c649cd8fbb58eeace6e2fdc'
	}
};
