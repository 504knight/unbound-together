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
