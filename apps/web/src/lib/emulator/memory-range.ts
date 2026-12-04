/** Largest single bus transfer: all of EWRAM. */
export const MAX_TRANSFER = 0x40000;

/** Throws unless [address, address + length) is a valid 32-bit GBA bus range we allow copying. */
export function assertMemoryRange(address: number, length: number): void {
	if (!Number.isInteger(address) || address < 0) {
		throw new RangeError(`Invalid address: ${address}`);
	}
	if (!Number.isInteger(length) || length < 0 || length > MAX_TRANSFER) {
		throw new RangeError(`Invalid length: ${length} (max ${MAX_TRANSFER})`);
	}
	if (address + length > 0x1_0000_0000) {
		throw new RangeError(`Range 0x${address.toString(16)}+${length} exceeds the 32-bit bus`);
	}
}
