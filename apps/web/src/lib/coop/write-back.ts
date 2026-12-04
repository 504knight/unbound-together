/**
 * After a co-op battle the guest copies its Pokémon's new state (HP, PP, status) back
 * into its own party. A struct is matched to a slot by personality value and OT ID,
 * never by position, and anything that does not match exactly one slot is refused.
 */
const key = (m: Uint8Array) => {
	const v = new DataView(m.buffer, m.byteOffset, m.byteLength);
	return `${v.getUint32(0, true)}:${v.getUint32(4, true)}`;
};

export function writeBack(party: readonly Uint8Array[], updated: readonly Uint8Array[]): Uint8Array[] {
	const slots = new Map<string, number>();
	party.forEach((m, i) => {
		if (m.every((b) => b === 0)) return; // empty slot
		const k = key(m);
		if (slots.has(k)) throw new Error(`Party is ambiguous: two slots share personality and OT ID ${k}`);
		slots.set(k, i);
	});
	const out = party.map((m) => m.slice());
	for (const u of updated) {
		const slot = slots.get(key(u));
		if (slot === undefined) throw new Error(`Post-battle Pokémon ${key(u)} has no matching party slot`);
		out[slot] = u.slice();
	}
	return out;
}
