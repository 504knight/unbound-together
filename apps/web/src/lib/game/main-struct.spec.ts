import { describe, expect, it } from 'vitest';
import { decodeMain } from './main-struct';

describe('decodeMain', () => {
	it('reads callbacks, the vblank counter, and raw held keys at CFRU include/main.h offsets', () => {
		const bytes = new Uint8Array(0x40);
		const v = new DataView(bytes.buffer);
		v.setUint32(0x00, 0x08000abc, true);
		v.setUint32(0x04, 0x08001def, true);
		v.setUint32(0x24, 123456, true);
		v.setUint16(0x28, 0x0009, true);
		expect(decodeMain(bytes)).toEqual({
			callback1: 0x08000abc,
			callback2: 0x08001def,
			vblankCounter2: 123456,
			heldKeysRaw: 0x0009
		});
	});

	it('rejects a buffer too short to hold those fields', () => {
		expect(() => decodeMain(new Uint8Array(0x20))).toThrow(/0x2a/i);
	});
});
