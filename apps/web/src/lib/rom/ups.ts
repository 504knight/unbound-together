import { crc32 } from './crc32';

export class UpsError extends Error {
	override name = 'UpsError';
}

const FOOTER = 12;

/**
 * Applies a UPS patch (byuu's format) to `source`. All three footer CRCs
 * (source, target, patch) are verified; any mismatch throws UpsError.
 * Runs entirely in memory: the ROM never leaves the device.
 */
export function applyUps(source: Uint8Array, patch: Uint8Array): Uint8Array<ArrayBuffer> {
	if (patch.length < 4 + FOOTER || new TextDecoder().decode(patch.subarray(0, 4)) !== 'UPS1') {
		throw new UpsError('File is not a UPS patch.');
	}
	const footer = new DataView(patch.buffer, patch.byteOffset + patch.length - FOOTER, FOOTER);
	const sourceCrc = footer.getUint32(0, true);
	const targetCrc = footer.getUint32(4, true);
	const patchCrc = footer.getUint32(8, true);

	if (crc32(patch.subarray(0, patch.length - 4)) !== patchCrc) {
		throw new UpsError('UPS patch checksum mismatch: the patch file is corrupted.');
	}
	if (crc32(source) !== sourceCrc) {
		throw new UpsError('This patch does not apply to the selected ROM (source checksum mismatch).');
	}

	let p = 4;
	const end = patch.length - FOOTER;
	const varint = (): number => {
		let value = 0;
		let shift = 1;
		for (;;) {
			if (p >= end) throw new UpsError('UPS patch is truncated.');
			const x = patch[p++];
			value += (x & 0x7f) * shift;
			if (x & 0x80) return value;
			shift *= 128;
			value += shift;
		}
	};

	const sourceSize = varint();
	const targetSize = varint();
	if (sourceSize !== source.length) {
		throw new UpsError('This patch does not apply to the selected ROM (size mismatch).');
	}

	const target = new Uint8Array(targetSize);
	target.set(source.subarray(0, Math.min(source.length, targetSize)));

	let pos = 0;
	while (p < end) {
		pos += varint();
		for (;;) {
			if (p >= end) throw new UpsError('UPS patch is truncated.');
			const x = patch[p++];
			if (x === 0) {
				pos++;
				break;
			}
			if (pos < targetSize) target[pos] ^= x;
			pos++;
		}
	}

	if (crc32(target) !== targetCrc) {
		throw new UpsError('Patched result checksum mismatch.');
	}
	return target;
}
