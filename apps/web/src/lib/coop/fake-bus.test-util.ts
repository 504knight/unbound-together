/** A sparse byte-addressed bus for tests: every address reads 0 until written. */
export function fakeBus() {
	const mem = new Map<number, number>();
	let reads = 0;
	const read = (a: number, n: number) => {
		reads++;
		const out = new Uint8Array(n);
		for (let i = 0; i < n; i++) out[i] = mem.get(a + i) ?? 0;
		return out;
	};
	const write = (a: number, d: Uint8Array) => d.forEach((b, i) => mem.set(a + i, b));
	const u8 = (a: number, v: number) => mem.set(a, v & 0xff);
	const u16 = (a: number, v: number) => write(a, Uint8Array.of(v, v >>> 8));
	const u32 = (a: number, v: number) => write(a, Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24));
	const get32 = (a: number) => new DataView(read(a, 4).buffer).getUint32(0, true);
	return { read, write, u8, u16, u32, get32, reads: () => reads, mem };
}
