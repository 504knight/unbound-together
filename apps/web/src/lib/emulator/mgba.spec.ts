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

describe('MgbaCore.peekBytes', () => {
	/** A heap holding EWRAM at heap address 1000, and a counter of interrupting reads. */
	function memory(mapped = true) {
		const heap = new Uint8Array(0x50000).map((_, i) => i & 0xff);
		const calls = { map: 0, interrupting: 0 };
		let regions = mapped ? [{ bus: 0x02000000, heap: 1000, size: 0x40000 }] : [];
		const mod = {
			...fakeModule(),
			utMemoryMap: () => (calls.map++, regions),
			utReadHeap: (at: number, n: number) => heap.slice(at, at + n),
			utReadBytes: (_a: number, n: number) => (calls.interrupting++, new Uint8Array(n)),
			loadGame: () => true,
			addCoreCallbacks: () => {}
		};
		return { core: coreWith(mod), calls, map: (r: typeof regions) => (regions = r) };
	}

	it('reads mapped memory from the heap without interrupting the core', () => {
		const { core, calls } = memory();
		expect(core.peekBytes(0x02000010, 3)).toEqual(
			Uint8Array.of(1016 & 0xff, 1017 & 0xff, 1018 & 0xff)
		);
		core.peekBytes(0x0203fffc, 4);
		expect(calls.interrupting).toBe(0);
		expect(calls.map).toBe(1);
	});

	it('readBytes still pauses the core for a consistent copy', () => {
		const { core, calls } = memory();
		core.readBytes(0x02000000, 4);
		expect(calls.interrupting).toBe(1);
	});

	it('falls back to the interrupting read outside the map or across a region end', () => {
		const { core, calls } = memory();
		core.peekBytes(0x03000000, 4);
		core.peekBytes(0x0203fffe, 4);
		expect(calls.interrupting).toBe(2);
	});

	it('asks for the map again after a game starts, and while none is running', () => {
		const empty = memory(false);
		empty.core.peekBytes(0x02000000, 1);
		empty.map([{ bus: 0x02000000, heap: 1000, size: 0x40000 }]);
		expect(empty.core.peekBytes(0x02000000, 1)).toEqual(Uint8Array.of(1000 & 0xff));
		expect(empty.calls.interrupting).toBe(1);

		const { core, calls, map } = memory();
		core.peekBytes(0x02000000, 1);
		map([{ bus: 0x02000000, heap: 2000, size: 0x40000 }]);
		core.start('unbound.gba');
		expect(core.peekBytes(0x02000000, 1)).toEqual(Uint8Array.of(2000 & 0xff));
		expect(calls.map).toBe(2);
	});
});
