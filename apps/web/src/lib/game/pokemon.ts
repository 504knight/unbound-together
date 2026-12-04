/**
 * Party Pokémon decoding. Which layout Unbound uses is an open question: vanilla
 * FireRed encrypts and checksums the four substructs; CFRU's `struct Pokemon`
 * (include/pokemon.h) shows them unencrypted in a fixed order. We accept either
 * and report which one matched, so the probe can settle it with evidence.
 */
export type MonLayout = 'plain-cfru' | 'encrypted-vanilla';

export interface PartyMon {
	layout: MonLayout;
	personality: number;
	otId: number;
	species: number;
	level: number;
	hp: number;
	maxHp: number;
}

export const PARTY_MON_SIZE = 100;
/** Generous upper bound: CFRU-based hacks stay well below 2048 species. */
const MAX_SPECIES = 0x7ff;

/** Gen 3 substruct orders (G=Growth A=Attacks E=EVs M=Misc), indexed by personality % 24. */
const ORDERS = [
	'GAEM',
	'GAME',
	'GEAM',
	'GEMA',
	'GMAE',
	'GMEA',
	'AGEM',
	'AGME',
	'AEGM',
	'AEMG',
	'AMGE',
	'AMEG',
	'EGAM',
	'EGMA',
	'EAGM',
	'EAMG',
	'EMGA',
	'EMAG',
	'MGAE',
	'MGEA',
	'MAGE',
	'MAEG',
	'MEGA',
	'MEAG'
] as const;

export function decodePartyMon(bytes: Uint8Array): PartyMon | null {
	if (bytes.length !== PARTY_MON_SIZE)
		throw new RangeError(`A party slot is 100 bytes, got ${bytes.length}`);
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const personality = v.getUint32(0, true);
	const otId = v.getUint32(4, true);
	const level = v.getUint8(0x54);
	const hp = v.getUint16(0x56, true);
	const maxHp = v.getUint16(0x58, true);
	if (level < 1 || level > 100 || hp > maxHp || maxHp === 0) return null;
	const base = { personality, otId, level, hp, maxHp };

	const encrypted = decryptedSpecies(v, personality, otId);
	if (encrypted !== null && validSpecies(encrypted)) {
		return { layout: 'encrypted-vanilla', species: encrypted, ...base };
	}
	const plain = v.getUint16(0x20, true);
	if (validSpecies(plain)) return { layout: 'plain-cfru', species: plain, ...base };
	return null;
}

const validSpecies = (s: number) => s >= 1 && s <= MAX_SPECIES;

/** Species from the vanilla encrypted layout, or null if the checksum does not match. */
function decryptedSpecies(v: DataView, personality: number, otId: number): number | null {
	const key = (personality ^ otId) >>> 0;
	const data = new DataView(new ArrayBuffer(48));
	for (let i = 0; i < 48; i += 4)
		data.setUint32(i, (v.getUint32(0x20 + i, true) ^ key) >>> 0, true);
	let sum = 0;
	for (let i = 0; i < 48; i += 2) sum = (sum + data.getUint16(i, true)) & 0xffff;
	if (sum !== v.getUint16(0x1c, true)) return null;
	const growth = ORDERS[personality % 24].indexOf('G');
	return data.getUint16(growth * 12, true);
}
