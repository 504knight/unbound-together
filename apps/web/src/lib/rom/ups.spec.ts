import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { crc32 } from './crc32';
import { applyUps, UpsError } from './ups';

/** Builds a UPS patch with hunks given explicitly, then appends correct CRCs. */
function buildUps(
	source: Uint8Array,
	target: Uint8Array,
	hunks: { skip: number; xor: number[] }[]
): Uint8Array {
	const bytes: number[] = [...new TextEncoder().encode('UPS1')];
	const varint = (n: number) => {
		for (;;) {
			const x = n & 0x7f;
			n = Math.floor(n / 128);
			if (n === 0) {
				bytes.push(0x80 | x);
				return;
			}
			bytes.push(x);
			n--;
		}
	};
	varint(source.length);
	varint(target.length);
	for (const h of hunks) {
		varint(h.skip);
		bytes.push(...h.xor, 0x00);
	}
	const u32 = (v: number) => bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24);
	u32(crc32(source));
	u32(crc32(target));
	u32(crc32(Uint8Array.from(bytes)));
	return Uint8Array.from(bytes);
}

describe('applyUps', () => {
	it('XORs hunks into the source at relative offsets', () => {
		const source = Uint8Array.from([1, 2, 3, 4, 5, 6]);
		const target = Uint8Array.from([1, 9, 3, 4, 5, 7]);
		// skip 1 -> pos1 gets 2^9. The 0x00 terminator occupies pos2 (XOR 0), so pos=3.
		// skip 2 -> pos5 gets 6^7.
		const patch = buildUps(source, target, [
			{ skip: 1, xor: [2 ^ 9] },
			{ skip: 2, xor: [6 ^ 7] }
		]);
		expect(applyUps(source, patch)).toEqual(target);
	});

	it('grows the output past the source size, treating missing source bytes as zero', () => {
		const source = Uint8Array.from([0xaa]);
		const target = Uint8Array.from([0xaa, 0x00, 0x42]);
		const patch = buildUps(source, target, [{ skip: 2, xor: [0x42] }]);
		expect(applyUps(source, patch)).toEqual(target);
	});

	it('rejects a source whose CRC does not match the patch', () => {
		const source = Uint8Array.from([1, 2, 3]);
		const patch = buildUps(source, Uint8Array.from([1, 2, 4]), [{ skip: 2, xor: [3 ^ 4] }]);
		expect(() => applyUps(Uint8Array.from([9, 9, 9]), patch)).toThrow(UpsError);
	});

	it('rejects data that is not a UPS patch', () => {
		expect(() => applyUps(new Uint8Array(4), new TextEncoder().encode('IPS1........'))).toThrow(
			/not a UPS patch/
		);
	});

	it('rejects a corrupted patch body', () => {
		const source = Uint8Array.from([1, 2, 3]);
		const patch = buildUps(source, Uint8Array.from([1, 2, 4]), [{ skip: 2, xor: [3 ^ 4] }]);
		patch[7] ^= 0xff;
		expect(() => applyUps(source, patch)).toThrow(/patch checksum/);
	});

	// Real-file check. Runs only when the developer points at local files; never in CI.
	const base = process.env.UT_BASE_ROM;
	const ups = process.env.UT_UNBOUND_UPS;
	it.runIf(base && ups && existsSync(base) && existsSync(ups))(
		'turns FireRed 1.0 into Unbound 2.1.1.1 (local files only)',
		async () => {
			const out = applyUps(readFileSync(base!), readFileSync(ups!));
			const digest = Buffer.from(await crypto.subtle.digest('SHA-1', out)).toString('hex');
			expect(digest).toBe('b4776b82a4c7915d0fadeaa27e013523f99dfd94');
		}
	);
});
