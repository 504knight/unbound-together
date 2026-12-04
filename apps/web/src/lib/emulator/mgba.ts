import type { mGBAEmulator } from '@unbound-together/mgba-wasm';
import { assertMemoryRange } from './memory-range';
import type { EmulatorCore, EmulatorDebug, GbaButton } from './types';

type Module = mGBAEmulator & { FS: typeof FS };

const GAMES = '/data/games';
const SAVES = '/data/saves';

const saveNameFor = (romName: string) => `${SAVES}/${romName.replace(/\.[^.]+$/, '')}.sav`;

/** Adapter over @unbound-together/mgba-wasm (packages/mgba-wasm). Requires a cross-origin-isolated page. */
export class MgbaCore implements EmulatorCore, EmulatorDebug {
	private m: Module | null = null;
	private romName: string | null = null;
	private saveListeners = new Set<(save: Uint8Array) => void>();
	private persistTimer: ReturnType<typeof setTimeout> | null = null;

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
		this.m = (await factory({ canvas })) as Module;
		await this.m.FSInit();
		// We own input (touch + keyboard) so every key reaches the core through one path.
		this.m.toggleInput(false);
		this.m.setCoreSettings({
			// The in-game battery save is the source of truth; our own backups cover recovery.
			autoSaveStateEnable: false,
			restoreAutoSaveStateOnLoad: false,
			rewindEnable: false
		});
		this.m.addCoreCallbacks({
			saveDataUpdatedCallback: () => this.handleSaveWritten()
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
		if (!this.mod.loadGame(`${GAMES}/${name}`)) throw new Error(`Failed to load ${name}`);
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
		this.mod.FS.writeFile(saveNameFor(name), save);
		await this.persist();
		this.start(name);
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
		this.m = null;
	}

	readBytes(address: number, length: number): Uint8Array {
		assertMemoryRange(address, length);
		const bytes = this.mod.utReadBytes(address, length);
		if (bytes.length !== length) throw new Error('Read failed: no game is running');
		return bytes;
	}

	writeBytes(address: number, data: Uint8Array): void {
		assertMemoryRange(address, data.length);
		if (this.mod.utWriteBytes(address, data) !== data.length) {
			throw new Error('Write failed: no game is running');
		}
	}

	setStepped(_on: boolean): void {
		throw new Error('not implemented');
	}

	stepFrames(_n: number): Promise<void> {
		return Promise.reject(new Error('not implemented'));
	}

	frameCount(): number {
		throw new Error('not implemented');
	}

	setKeys(_mask: number): void {
		throw new Error('not implemented');
	}

	setRtcFakeEpoch(_epochMs: number): void {
		throw new Error('not implemented');
	}

	saveStateBytes(): Promise<Uint8Array> {
		return Promise.reject(new Error('not implemented'));
	}

	loadStateBytes(_state: Uint8Array): Promise<void> {
		return Promise.reject(new Error('not implemented'));
	}

	private handleSaveWritten(): void {
		// The core may write the save in several chunks; settle before persisting.
		if (this.persistTimer) clearTimeout(this.persistTimer);
		this.persistTimer = setTimeout(async () => {
			this.persistTimer = null;
			await this.persist();
			const save = this.exportSave();
			if (save && this.romName) for (const cb of this.saveListeners) cb(save);
		}, 500);
	}
}
