/** GBA cartridge ROM is mapped at this bus address. */
export const ROM_BASE = 0x08000000;

/**
 * ROM bus addresses of every 4-byte-aligned little-endian copy of `address`.
 * Thumb code loads 32-bit constants from aligned literal pools, so these are the
 * places code can reference a RAM symbol. A hit is evidence, not proof: data
 * tables can contain the same value.
 */
export function findLiteralRefs(rom: Uint8Array, address: number): number[] {
	const v = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
	const target = address >>> 0;
	const hits: number[] = [];
	for (let i = 0; i + 4 <= rom.length; i += 4) {
		if (v.getUint32(i, true) === target) hits.push(ROM_BASE + i);
	}
	return hits;
}
