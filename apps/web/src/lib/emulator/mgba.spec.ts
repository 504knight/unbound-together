import { describe, expect, it } from 'vitest';
import { MgbaCore } from './mgba';

/** Minimal stand-in for the stepping part of the wasm module. */
function fakeModule(framesPerPoll = 1) {
	let budget = 0;
	let frames = 0;
	let stalled = false;
	return {
		utSetStepped: () => true,
		utStepFrames: (n: number) => {
			if (budget > 0) return false;
			budget = n;
			return true;
		},
		utIsStepping: () => {
			if (stalled) return true;
			const run = Math.min(budget, framesPerPoll);
			budget -= run;
			frames += run;
			return budget > 0;
		},
		utFrameCount: () => frames,
		stall: () => {
			stalled = true;
		}
	};
}

function coreWith(mod: ReturnType<typeof fakeModule>) {
	const core = new MgbaCore();
	(core as unknown as { m: unknown }).m = mod;
	return core;
}

describe('MgbaCore.stepFrames', () => {
	it('rejects when stepped mode is off', async () => {
		await expect(coreWith(fakeModule()).stepFrames(1)).rejects.toThrow(/stepped mode/);
	});

	it('rejects a non-positive or fractional frame count', async () => {
		const core = coreWith(fakeModule());
		core.setStepped(true);
		await expect(core.stepFrames(0)).rejects.toThrow(/frame count/);
		await expect(core.stepFrames(1.5)).rejects.toThrow(/frame count/);
	});

	it('resolves after exactly n frames', async () => {
		const mod = fakeModule(7);
		const core = coreWith(mod);
		core.setStepped(true);
		await core.stepFrames(60);
		expect(core.frameCount()).toBe(60);
	});

	it('rejects a second step while one is in flight', async () => {
		const core = coreWith(fakeModule(1));
		core.setStepped(true);
		const first = core.stepFrames(30);
		await expect(core.stepFrames(1)).rejects.toThrow(/already/);
		await first;
	});

	it('refuses to leave stepped mode while a step is in flight', async () => {
		const core = coreWith(fakeModule(1));
		core.setStepped(true);
		const step = core.stepFrames(30);
		expect(() => core.setStepped(false)).toThrow(/in flight/);
		await step;
		core.setStepped(false);
	});

	it('rejects state save and load while a step is in flight', async () => {
		const core = coreWith(fakeModule(1));
		(core as unknown as { romName: string }).romName = 'unbound.gba';
		core.setStepped(true);
		const step = core.stepFrames(30);
		await expect(core.saveStateBytes()).rejects.toThrow(/in flight/);
		await expect(core.loadStateBytes(new Uint8Array(1))).rejects.toThrow(/in flight/);
		await step;
	});

	it('times out instead of hanging when the core never finishes', async () => {
		const mod = fakeModule();
		const core = coreWith(mod);
		core.setStepped(true);
		mod.stall();
		await expect(core.stepFrames(1, 20)).rejects.toThrow(/timed out/);
	});
});

describe('MgbaCore.start', () => {
	it('attaches the save callback after the game loads (the core drops it before)', () => {
		const calls: string[] = [];
		const core = coreWith({
			...fakeModule(),
			loadGame: () => (calls.push('loadGame'), true),
			addCoreCallbacks: () => void calls.push('addCoreCallbacks')
		} as never);
		core.start('unbound.gba');
		expect(calls).toEqual(['loadGame', 'addCoreCallbacks']);
	});
});

describe('MgbaCore save callbacks', () => {
	it('reports the flush at once and the save after it settles', async () => {
		let coreCallback = () => {};
		const core = coreWith({
			...fakeModule(),
			loadGame: () => true,
			addCoreCallbacks: (cbs: { saveDataUpdatedCallback: () => void }) =>
				void (coreCallback = cbs.saveDataUpdatedCallback),
			FSSync: () => Promise.resolve(),
			getSave: () => new Uint8Array(4),
			quitGame: () => {}
		} as never);
		const seen: string[] = [];
		core.onSaveFlushed(() => seen.push('flushed'));
		core.onSaveWritten(() => seen.push('written'));
		core.start('unbound.gba');
		coreCallback();
		expect(seen).toEqual(['flushed']);
		await new Promise((r) => setTimeout(r, 600));
		expect(seen).toEqual(['flushed', 'written']);
		core.dispose();
	});
});

/** Files plus a loaded game that, like mGBA, writes its in-memory save back when unloaded. */
function fakeFsModule() {
	const files = new Map<string, Uint8Array>();
	let loadedSave: string | null = null;
	const unload = () => {
		if (loadedSave) files.set(loadedSave, new Uint8Array(8).fill(0xff));
		loadedSave = null;
	};
	return {
		files,
		FS: { writeFile: (path: string, data: Uint8Array) => files.set(path, data) },
		FSSync: async () => {},
		quitGame: unload,
		loadGame: (romPath: string) => {
			unload();
			loadedSave = romPath.replace('/data/games/', '/data/saves/').replace(/\.gba$/, '.sav');
			return true;
		},
		addCoreCallbacks: () => {},
		utSetStepped: () => true
	};
}

describe('MgbaCore.importSave', () => {
	it('keeps the imported save when a game is already running', async () => {
		const mod = fakeFsModule();
		const core = new MgbaCore();
		(core as unknown as { m: unknown }).m = mod;
		core.start('unbound.gba');
		const save = Uint8Array.of(1, 2, 3, 4);
		await core.importSave('unbound.gba', save);
		expect(mod.files.get('/data/saves/unbound.sav')).toEqual(save);
	});
});
