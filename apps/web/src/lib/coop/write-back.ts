/**
 * After a co-op battle the guest copies its Pokémon's new state (HP, PP, status) back
 * into its own party. A struct is matched to a slot by personality value and OT ID,
 * never by position, and anything that does not match exactly one slot is refused.
 */
const key = (m: Uint8Array) => {
	const v = new DataView(m.buffer, m.byteOffset, m.byteLength);
	return `${v.getUint32(0, true)}:${v.getUint32(4, true)}`;
};

export function writeBack(
	party: readonly Uint8Array[],
	updated: readonly Uint8Array[]
): Uint8Array[] {
	const slots = new Map<string, number[]>();
	party.forEach((m, i) => {
		if (m.every((b) => b === 0)) return; // empty slot
		slots.set(key(m), [...(slots.get(key(m)) ?? []), i]);
	});
	const out = party.map((m) => m.slice());
	for (const u of updated) {
		const k = key(u);
		const matches = slots.get(k) ?? [];
		if (matches.length === 0)
			throw new Error(`Post-battle Pokémon ${k} has no matching party slot`);
		if (matches.length > 1)
			throw new Error(
				`Party is ambiguous: slots ${matches.join(', ')} share personality and OT ID ${k}`
			);
		out[matches[0]] = u.slice();
	}
	return out;
}
