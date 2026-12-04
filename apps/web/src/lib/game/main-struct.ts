/** Fields of `gMain` (CFRU include/main.h `struct Main`) that the probe and lockstep use. */
export interface MainState {
	callback1: number;
	callback2: number;
	/** Incremented once per VBlank (0x24). */
	vblankCounter2: number;
	/** Held keys as the game read them, without L=A remapping (0x28). */
	heldKeysRaw: number;
}

export function decodeMain(bytes: Uint8Array): MainState {
	if (bytes.length < 0x2a)
		throw new RangeError(`gMain read must cover 0x2A bytes, got 0x${bytes.length.toString(16)}`);
	const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	return {
		callback1: v.getUint32(0x00, true),
		callback2: v.getUint32(0x04, true),
		vblankCounter2: v.getUint32(0x24, true),
		heldKeysRaw: v.getUint16(0x28, true)
	};
}
