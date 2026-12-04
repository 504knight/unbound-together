/**
 * Emulator abstraction. UI and game code depend on this, never on a concrete core.
 * Phase 1 subset; memory access and deterministic stepping arrive with our
 * mgba-wasm patch set in Phase 2 (docs/architecture/system-design.md §3).
 */
export const GBA_BUTTONS = [
	'A',
	'B',
	'Select',
	'Start',
	'Right',
	'Left',
	'Up',
	'Down',
	'R',
	'L'
] as const;
export type GbaButton = (typeof GBA_BUTTONS)[number];

export interface EmulatorCore {
	init(canvas: HTMLCanvasElement): Promise<void>;
	/** True if a ROM with this file name is already stored on this device. */
	hasRom(name: string): boolean;
	/** Stores the ROM on this device only. */
	installRom(name: string, rom: Uint8Array): Promise<void>;
	start(name: string): void;
	pause(): void;
	resume(): void;
	press(button: GbaButton): void;
	release(button: GbaButton): void;
	/** Current battery save (.sav) bytes, or null if the game hasn't saved yet. */
	exportSave(): Uint8Array | null;
	/** Replaces the battery save and restarts the game so it takes effect. */
	importSave(name: string, save: Uint8Array): Promise<void>;
	/** Called after the game writes its battery save (already persisted). */
	onSaveWritten(cb: (save: Uint8Array) => void): () => void;
	/** Flushes emulator storage to IndexedDB. */
	persist(): Promise<void>;
	dispose(): void;
}

/**
 * Low-level access for probes, lockstep, and co-op battles (our mgba-wasm patches).
 * Addresses are GBA bus addresses (EWRAM 0x02000000, IWRAM 0x03000000, ROM 0x08000000).
 */
export interface EmulatorDebug {
	/** A consistent copy: pauses the core thread (blocks this thread ~1–5 ms). */
	readBytes(address: number, length: number): Uint8Array;
	/**
	 * Without pausing the core: RAM, VRAM, palette, OAM and ROM come straight from the
	 * heap and may show a frame in progress. For cosmetic readers that run every frame
	 * (the partner overlay); anything that decides or writes uses readBytes.
	 */
	peekBytes(address: number, length: number): Uint8Array;
	writeBytes(address: number, data: Uint8Array): void;
	/** Stepped mode freezes the game between explicit `stepFrames` calls. Off by default. */
	setStepped(on: boolean): void;
	/** Runs exactly `n` frames; requires stepped mode and no step in flight. */
	stepFrames(n: number): Promise<void>;
	frameCount(): number;
	/** Sets the exact held-key mask (bit i = GBA_BUTTONS[i]) until changed. */
	setKeys(mask: number): void;
	/** Makes the cartridge clock advance with emulated frames from `epochMs`, not wall time. */
	/** Clock starts at `epochMs` and advances with emulated frames. Loading a state restores
	 * the state's own clock mode, so call this after `loadStateBytes`. */
	setRtcFakeEpoch(epochMs: number): void;
	saveStateBytes(): Promise<Uint8Array>;
	loadStateBytes(state: Uint8Array): Promise<void>;
}
