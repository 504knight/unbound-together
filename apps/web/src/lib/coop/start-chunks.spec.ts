import { describe, expect, it } from 'vitest';
import { CHUNK, MAX_STATE, splitStart, StartAssembler, type StartChunk } from './start-chunks';

const state = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7) & 0xff);

async function assemble(chunks: StartChunk[]) {
	const a = new StartAssembler();
	let out: Awaited<ReturnType<StartAssembler['add']>> = null;
	for (const c of chunks) out = await a.add(c);
	return out;
}

describe('start chunks', () => {
	it('split then assemble returns the same bytes and epoch', async () => {
		const s = state(CHUNK * 2 + 123);
		const chunks = await splitStart(s, 1_700_000_000_000);
		expect(chunks).toHaveLength(3);
		const out = await assemble([chunks[2], chunks[0], chunks[1]]);
		expect(out?.epochMs).toBe(1_700_000_000_000);
		expect(out?.state).toEqual(s);
	});

	it('refuses a missing chunk, a duplicate, a size or hash mismatch', async () => {
		const chunks = await splitStart(state(CHUNK * 2 + 5), 1);
		expect(await assemble(chunks.slice(0, 2))).toBeNull(); // missing: never complete
		await expect(assemble([chunks[0], chunks[0]])).rejects.toThrow();
		await expect(
			assemble([chunks[0], { ...chunks[1], totalSize: chunks[1].totalSize + 1 }])
		).rejects.toThrow();
		await expect(
			assemble([chunks[0], chunks[1], { ...chunks[2], data: chunks[2].data.subarray(1) }])
		).rejects.toThrow();
		const bad = Uint8Array.from(chunks[2].data);
		bad[0] ^= 1;
		await expect(assemble([chunks[0], chunks[1], { ...chunks[2], data: bad }])).rejects.toThrow(
			/hash/i
		);
		await expect(assemble([chunks[0], { ...chunks[1], index: 3 }])).rejects.toThrow();
	});

	it('refuses a total over 1 MiB', async () => {
		await expect(splitStart(state(MAX_STATE + 1), 1)).rejects.toThrow();
		const [c] = await splitStart(state(10), 1);
		await expect(assemble([{ ...c, totalSize: MAX_STATE + 1 }])).rejects.toThrow();
	});
});
