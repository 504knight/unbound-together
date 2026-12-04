import { applyUps, UpsError } from './ups';

export interface RomProfile {
	id: string;
	label: string;
	/** SHA-1 of the exact supported (patched) ROM. */
	sha1: string;
	/** The clean base ROM the official patch applies to. */
	base: { label: string; sha1: string };
}

export type IntakeResult =
	| { ok: true; rom: Uint8Array; profileId: string }
	| { ok: false; error: string };

export async function sha1Hex(data: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-1', data as Uint8Array<ArrayBuffer>);
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Checks a user-supplied ROM (and optional patch) against one exact profile.
 * Everything happens locally; nothing is uploaded.
 */
export async function prepareRom(
	profile: RomProfile,
	rom: Uint8Array,
	patch?: Uint8Array
): Promise<IntakeResult> {
	const romSha = await sha1Hex(rom);
	if (romSha === profile.sha1) return { ok: true, rom, profileId: profile.id };

	if (romSha !== profile.base.sha1) {
		return {
			ok: false,
			error: `Unsupported ROM (SHA-1 ${romSha.slice(0, 8)}…). Use ${profile.label}, or ${profile.base.label} plus the official patch.`
		};
	}
	if (!patch) {
		return {
			ok: false,
			error: `This is ${profile.base.label}. Also select the official ${profile.label} UPS patch.`
		};
	}

	let patched: Uint8Array;
	try {
		patched = applyUps(rom, patch);
	} catch (e) {
		if (e instanceof UpsError) return { ok: false, error: e.message };
		throw e;
	}
	const patchedSha = await sha1Hex(patched);
	if (patchedSha !== profile.sha1) {
		return {
			ok: false,
			error: `That patch produced a different version (SHA-1 ${patchedSha.slice(0, 8)}…). ${profile.label} is required.`
		};
	}
	return { ok: true, rom: patched, profileId: profile.id };
}
