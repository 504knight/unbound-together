import { describe, expect, it } from 'vitest';
import { crc32 } from './crc32';
import { prepareRom, sha1Hex, type RomProfile } from './intake';

const bytes = (...b: number[]) => Uint8Array.from(b);

/** Minimal valid UPS patch turning [1,2,3] into [1,2,4]. */
function tinyPatch(): Uint8Array {
	const body = [...new TextEncoder().encode('UPS1'), 0x83, 0x83, 0x82, 3 ^ 4, 0x00];
	const u32 = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
	body.push(...u32(crc32(bytes(1, 2, 3))), ...u32(crc32(bytes(1, 2, 4))));
	body.push(...u32(crc32(Uint8Array.from(body))));
	return Uint8Array.from(body);
}

async function profileFor(base: Uint8Array, target: Uint8Array): Promise<RomProfile> {
	return {
		id: 'test-profile',
		label: 'Test Game 1.0',
		sha1: await sha1Hex(target),
		base: { label: 'Base Game', sha1: await sha1Hex(base) }
	};
}

describe('sha1Hex', () => {
	it('hashes with SHA-1', async () => {
		expect(await sha1Hex(new TextEncoder().encode('abc'))).toBe(
			'a9993e364706816aba3e25717850c26c9cd0d89d'
		);
	});
});

describe('prepareRom', () => {
	it('accepts an already-patched ROM with the exact supported hash', async () => {
		const profile = await profileFor(bytes(1, 2, 3), bytes(1, 2, 4));
		const result = await prepareRom(profile, bytes(1, 2, 4));
		expect(result).toEqual({ ok: true, rom: bytes(1, 2, 4), profileId: 'test-profile' });
	});

	it('patches the base ROM when a matching patch is supplied', async () => {
		const profile = await profileFor(bytes(1, 2, 3), bytes(1, 2, 4));
		const result = await prepareRom(profile, bytes(1, 2, 3), tinyPatch());
		expect(result).toEqual({ ok: true, rom: bytes(1, 2, 4), profileId: 'test-profile' });
	});

	it('asks for the patch when only the base ROM is supplied', async () => {
		const profile = await profileFor(bytes(1, 2, 3), bytes(1, 2, 4));
		const result = await prepareRom(profile, bytes(1, 2, 3));
		expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/patch/i) as string });
	});

	it('refuses an unknown ROM and shows the start of its SHA-1', async () => {
		const profile = await profileFor(bytes(1, 2, 3), bytes(1, 2, 4));
		const unknown = bytes(7, 7, 7);
		const prefix = (await sha1Hex(unknown)).slice(0, 8);
		const result = await prepareRom(profile, unknown);
		expect(result).toMatchObject({ ok: false, error: expect.stringContaining(prefix) as string });
	});

	it('refuses a patch that produces a different version', async () => {
		const profile = await profileFor(bytes(1, 2, 3), bytes(9, 9, 9));
		const result = await prepareRom(profile, bytes(1, 2, 3), tinyPatch());
		expect(result).toMatchObject({
			ok: false,
			error: expect.stringMatching(/Test Game 1\.0/) as string
		});
	});
});
