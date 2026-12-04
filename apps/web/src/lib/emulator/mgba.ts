import type { mGBAEmulator } from '@unbound-together/mgba-wasm';
import { assertMemoryRange } from './memory-range';
import type { EmulatorCore, EmulatorDebug, GbaButton } from './types';

type Module = mGBAEmulator & { FS: typeof FS };

const GAMES = '/data/games';
const SAVES = '/data/saves';

const STATES = '/data/states';
/** Slot reserved for our in-memory save-state transfers (users never see it). */
const TRANSFER_SLOT = 9;

const baseName = (romName: string) => romName.replace(/\.[^.]+$/, '');
const saveNameFor = (romName: string) => `${SAVES}/${baseName(romName)}.sav`;

/** Adapter over @unbound-together/mgba-wasm (packages/mgba-wasm). Requires a cross-origin-isolated page. */
export class MgbaCore implements EmulatorCore, EmulatorDebug {
	private m: Module | null = null;
	private romName: string | null = null;
	/** Where emulated memory lives in the heap, fetched lazily per game (see readBytes). */
	private regions: { bus: number; heap: number; size: number }[] | null = null;
	private saveListeners = new Set<(save: Uint8Array) => void>();
	private readonly flushListeners = new Set<() => void>();
	private persistTimer: ReturnType<typeof setTimeout> | null = null;
	private stepped = false;
	private stepping = false;

	private get mod(): Module {
		if (!this.m) throw new Error('Emulator not initialized');
		return this.m;
	}

	async init(canvas: HTMLCanvasElement): Promise<void> {
		if (!globalThis.crossOriginIsolated) {
			throw new Error(
				'This page is not cross-origin isolated, so the emulator cannot start. (Missing COOP/COEP headers or not served over HTTPS.)'
			);
		}
		const { default: factory } = await import('@unbound-together/mgba-wasm');
		this.m = await factory({ canvas });
		await this.m.FSInit();
		// We own input (touch + keyboard) so every key reaches the core through one path.
		this.m.toggleInput(false);
		this.m.setCoreSettings({
			// The in-game battery save is the source of truth; our own backups cover recovery.
			autoSaveStateEnable: false,
			restoreAutoSaveStateOnLoad: false,
			rewindEnable: false
		});
	}

	hasRom(name: string): boolean {
		return this.mod.FS.analyzePath(`${GAMES}/${name}`).exists;
	}

	async installRom(name: string, rom: Uint8Array): Promise<void> {
		this.mod.FS.writeFile(`${GAMES}/${name}`, rom);
		await this.persist();
	}

	start(name: string): void {
		this.romName = name;
		this.regions = null;
		// Normal play is never stepped. The game thread may not exist yet, in which case
		// there is nothing to unfreeze; our own flag is what guards stepFrames.
		if (this.stepped) this.mod.utSetStepped(false);
		this.stepped = false;
		if (!this.mod.loadGame(`${GAMES}/${name}`)) throw new Error(`Failed to load ${name}`);
		// The core attaches callbacks only to a loaded game: registered before, they are dropped.
		this.mod.addCoreCallbacks({ saveDataUpdatedCallback: () => this.handleSaveWritten() });
	}

	pause(): void {
		this.mod.pauseGame();
	}

	resume(): void {
		this.mod.resumeGame();
	}

	press(button: GbaButton): void {
		this.mod.buttonPress(button);
	}

	release(button: GbaButton): void {
		this.mod.buttonUnpress(button);
	}

	exportSave(): Uint8Array | null {
		return this.mod.getSave();
	}

	async importSave(name: string, save: Uint8Array): Promise<void> {
		// Unload first: a running game writes its own save back to the file when it unloads,
		// which would overwrite the import.
		if (this.romName) this.mod.quitGame();
		this.regions = null;
		this.mod.FS.writeFile(saveNameFor(name), save);
		await this.persist();
		this.start(name);
	}

	/**
	 * The core just wrote the game's save file. Fires at once, on the main thread, before the
	 * save settles and is persisted: what the game saved is what it had before this moment.
	 */
	onSaveFlushed(cb: () => void): () => void {
		this.flushListeners.add(cb);
		return () => this.flushListeners.delete(cb);
	}

	onSaveWritten(cb: (save: Uint8Array) => void): () => void {
		this.saveListeners.add(cb);
		return () => this.saveListeners.delete(cb);
	}

	persist(): Promise<void> {
		return this.mod.FSSync();
	}

	dispose(): void {
		if (this.persistTimer) clearTimeout(this.persistTimer);
		this.m?.quitGame();
		this.regions = null;
		this.m = null;
	}

	readBytes(address: number, length: number): Uint8Array {
		assertMemoryRange(address, length);
		const bytes = this.mod.utReadBytes(address, length);
		if (bytes.length !== length) throw new Error('Read failed: no game is running');
		return bytes;
	}

	/**
	 * Reads without pausing the core (see EmulatorDebug.peekBytes). A pausing read blocks
	 * this thread until the core loop next yields, ~5 ms under load; the browser plays
	 * audio on this thread, and the overlay's ~20 reads a frame made the sound crackle.
	 * Anything outside the mapped regions (I/O, mirrors) falls back to readBytes.
	 */
	peekBytes(address: number, length: number): Uint8Array {
		assertMemoryRange(address, length);
		if (!this.regions?.length) this.regions = this.mod.utMemoryMap();
		const r = this.regions.find((r) => address >= r.bus && address + length <= r.bus + r.size);
		if (r) return this.mod.utReadHeap(r.heap + (address - r.bus), length);
		return this.readBytes(address, length);
	}

	writeBytes(address: number, data: Uint8Array): void {
		assertMemoryRange(address, data.length);
		if (this.mod.utWriteBytes(address, data) !== data.length) {
			throw new Error('Write failed: no game is running');
		}
	}

	setStepped(on: boolean): void {
		if (this.stepping) throw new Error('A step is in flight');
		if (!this.mod.utSetStepped(on)) throw new Error('The game is not running yet');
		this.stepped = on;
	}

	/** Runs exactly `n` frames. Rejects rather than hangs if the core stops responding. */
	async stepFrames(n: number, timeoutMs = n * 50 + 1000): Promise<void> {
		if (!this.stepped) throw new Error('stepFrames requires stepped mode');
		if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid frame count: ${n}`);
		if (this.stepping) throw new Error('A step is already in flight');
		if (!this.mod.utStepFrames(n)) throw new Error('The core refused the step');
		this.stepping = true;
		const deadline = Date.now() + timeoutMs;
		try {
			while (this.mod.utIsStepping()) {
				if (Date.now() > deadline) throw new Error(`stepFrames(${n}) timed out`);
				await new Promise((r) => setTimeout(r, 0));
			}
		} finally {
			this.stepping = false;
		}
	}

	frameCount(): number {
		return this.mod.utFrameCount();
	}

	setKeys(mask: number): void {
		if (!Number.isInteger(mask) || mask < 0 || mask > 0x3ff)
			throw new Error(`Invalid key mask: ${mask}`);
		this.mod.utSetKeys(mask);
	}

	setRtcFakeEpoch(epochMs: number): void {
		if (!Number.isFinite(epochMs)) throw new Error(`Invalid epoch: ${epochMs}`);
		this.mod.utSetRtcFakeEpoch(epochMs);
	}

	/** The core is interrupted inside the save; a running game keeps running. */
	// eslint-disable-next-line @typescript-eslint/require-await -- async so a refused call rejects instead of throwing
	async saveStateBytes(): Promise<Uint8Array> {
		const path = this.transferStatePath();
		if (!this.mod.utSaveStateSlot(TRANSFER_SLOT)) throw new Error('Save state failed');
		const bytes = this.mod.FS.readFile(path);
		this.mod.FS.unlink(path);
		return bytes;
	}

	// eslint-disable-next-line @typescript-eslint/require-await -- async so a refused call rejects instead of throwing
	async loadStateBytes(state: Uint8Array): Promise<void> {
		const path = this.transferStatePath();
		this.mod.FS.writeFile(path, state);
		try {
			if (!this.mod.utLoadStateSlot(TRANSFER_SLOT)) throw new Error('Load state failed');
		} finally {
			this.mod.FS.unlink(path);
		}
	}

	private transferStatePath(): string {
		if (this.stepping) throw new Error('A step is in flight');
		if (!this.romName) throw new Error('No game is running');
		return `${STATES}/${baseName(this.romName)}.ss${TRANSFER_SLOT}`;
	}

	private async persistAndNotify(): Promise<void> {
		await this.persist();
		const save = this.exportSave();
		if (save && this.romName) for (const cb of this.saveListeners) cb(save);
	}

	private handleSaveWritten(): void {
		for (const cb of this.flushListeners) cb();
		// The core may write the save in several chunks; settle before persisting.
		if (this.persistTimer) clearTimeout(this.persistTimer);
		this.persistTimer = setTimeout(() => {
			this.persistTimer = null;
			void this.persistAndNotify();
		}, 500);
	}
}
