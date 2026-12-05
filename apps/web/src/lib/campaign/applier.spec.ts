import { describe, expect, it } from 'vitest';
import type { Read, Write } from '../game/checks';
import { readFlag, readVar, writeFlag } from '../game/flags';
import { CampaignApplier, type ApplierDeps } from './applier';
import type { Recipe } from './recipes';

const recipe = (id: string, flag: number, status: Recipe['status'] = 'verified'): Recipe => ({
	id,
	label: `Recipe ${id}`,
	marker: flag,
	ops: [{ op: 'setFlag', flag }],
	status,
	evidence: 'test',
	skipped: []
});

const RECIPES = new Map([
	['a', recipe('a', 0x820)],
	['b', recipe('b', 0x821)],
	['c', recipe('c', 0x822)],
	['cand', recipe('cand', 0x823, 'candidate')],
	[
		'story',
		{
			...recipe('story', 0x824),
			ops: [
				{ op: 'raiseVar', id: 0x5011, value: 21 },
				{ op: 'setFlag', flag: 0x824 }
			],
			requires: { var: 0x5011, atLeast: 20, evidence: 'test' }
		}
	],
	['nocheck', { ...recipe('nocheck', 0x825), requires: 'not-located' }]
]);

/** Story var 0x5011 (expanded vars, 0x0203B374 + 0x22). */
const story = (g: { write: Write }, v: number) => g.write(0x0203b374 + 0x22, Uint8Array.of(v, 0));

function game(over: Partial<ApplierDeps> = {}) {
	const mem = new Map<number, number>();
	const writes: number[] = [];
	const write: Write = (a, d) => {
		writes.push(a);
		d.forEach((b, i) => mem.set(a + i, b));
	};
	let reads = 0;
	const read: Read = (a, n) => {
		reads++;
		return Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	};
	write(0x3005008, Uint8Array.of(0x2c, 0x55, 0x02, 0x02));
	writes.length = 0;
	const g = {
		safe: true,
		backups: 0,
		acks: [] as number[],
		writes,
		read,
		write,
		clock: 0,
		get reads() {
			return reads;
		}
	};
	const applier = new CampaignApplier({
		read,
		write,
		isSafe: () => g.safe,
		backup: () => {
			g.backups++;
			return Promise.resolve();
		},
		sendAck: (v) => g.acks.push(v),
		now: () => g.clock,
		recipes: RECIPES,
		allowCandidates: false,
		...over
	});
	return { g, applier };
}

const ev = (version: number, recipeId: string) => ({ version, eventId: `e${version}`, recipeId });

describe('CampaignApplier', () => {
	it('applies in version order even when events arrive out of order', async () => {
		const { g, applier } = game();
		applier.receive(ev(2, 'b'));
		expect(await applier.tick()).toBe('idle'); // waits for version 1
		applier.receive(ev(1, 'a'));
		expect(await applier.tick()).toBe('applied');
		expect(readFlag(g.read, 0x820) && !readFlag(g.read, 0x821)).toBe(true);
		expect(await applier.tick()).toBe('applied');
		expect(applier.state.applied).toBe(2);
		expect(readFlag(g.read, 0x821)).toBe(true);
	});

	it('ignores duplicates and versions it already has', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'a'));
		await applier.tick();
		applier.receive(ev(1, 'a'));
		expect(await applier.tick()).toBe('idle');
		expect(g.backups).toBe(1);
	});

	it('waits without writing while the game is not at a safe point', async () => {
		const { g, applier } = game();
		g.safe = false;
		applier.receive(ev(1, 'a'));
		expect(await applier.tick()).toBe('waiting');
		expect(g.writes).toEqual([]);
		expect(g.backups).toBe(0);
	});

	it('writes nothing if the game leaves the safe point during the backup', async () => {
		const { g, applier } = game({
			backup: () => {
				g.safe = false;
				return Promise.resolve();
			}
		});
		applier.receive(ev(1, 'a'));
		expect(await applier.tick()).toBe('waiting');
		expect(g.writes).toEqual([]);
		expect(applier.state.applied).toBe(0);
	});

	it('skips the backup and the writes when the marker is already set, and acks after the save', async () => {
		const { g, applier } = game();
		writeFlag(g.read, g.write, 0x820);
		g.writes.length = 0;
		applier.receive(ev(1, 'a'));
		expect(await applier.tick()).toBe('applied');
		expect(g.backups).toBe(0);
		expect(g.writes).toEqual([]);
		expect(g.acks).toEqual([]);
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
	});

	it('acks only events applied before the save was flushed', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'a'));
		await applier.tick();
		applier.saveFlushed();
		// The menu closed and the next event applied before the app processed the save.
		applier.receive(ev(2, 'b'));
		await applier.tick();
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
		expect(applier.state).toMatchObject({ applied: 2, acked: 1 });
		applier.saveFlushed();
		applier.saveWritten();
		expect(g.acks).toEqual([1, 2]);
	});

	it('reports what it wrote, not what was already there', async () => {
		const labels: string[] = [];
		const { g, applier } = game({ onApplied: (label) => labels.push(label) });
		writeFlag(g.read, g.write, 0x821);
		applier.receive(ev(1, 'a'));
		applier.receive(ev(2, 'b'));
		await applier.tick();
		await applier.tick();
		expect(labels).toEqual(['Recipe a']);
	});

	it('acks only after an in-game save', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'a'));
		await applier.tick();
		expect(g.acks).toEqual([]);
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
		applier.saveWritten();
		expect(g.acks).toEqual([1]); // nothing new to ack
	});

	it('re-applies an event whose marker vanished before the save (a reloaded state)', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'a'));
		applier.receive(ev(2, 'b'));
		await applier.tick();
		await applier.tick();
		g.write(0x202552c + 0xee0 + 0x104, Uint8Array.of(0b01)); // flag 0x821 cleared again
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
		expect(applier.state.applied).toBe(1);
		expect(await applier.tick()).toBe('applied');
		expect(readFlag(g.read, 0x821)).toBe(true);
	});

	it('blocks on an unknown recipe, and later events wait behind it', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'a'));
		applier.receive(ev(2, 'from-a-newer-app'));
		applier.receive(ev(3, 'c'));
		await applier.tick();
		expect(await applier.tick()).toBe('blocked');
		expect(await applier.tick()).toBe('blocked');
		expect(applier.state.blocked).toEqual({
			version: 2,
			label: 'from-a-newer-app',
			reason: 'unknown-recipe'
		});
		expect(readFlag(g.read, 0x822)).toBe(false);
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
	});

	it('blocks a candidate recipe unless candidates are allowed (DEV)', async () => {
		const prod = game();
		prod.applier.receive(ev(1, 'cand'));
		expect(await prod.applier.tick()).toBe('blocked');
		expect(prod.applier.state.blocked).toEqual({
			version: 1,
			label: 'Recipe cand',
			reason: 'unverified'
		});
		expect(prod.g.writes).toEqual([]);

		const dev = game({ allowCandidates: true });
		dev.applier.receive(ev(1, 'cand'));
		expect(await dev.applier.tick()).toBe('applied');
	});

	it('starts after the acked version from CampaignStatus', async () => {
		const { g, applier } = game();
		applier.status({ head: 3, acked: 2 });
		applier.receive(ev(1, 'a'));
		applier.receive(ev(2, 'b'));
		applier.receive(ev(3, 'c'));
		expect(await applier.tick()).toBe('applied');
		expect(readFlag(g.read, 0x820) || readFlag(g.read, 0x821)).toBe(false);
		expect(readFlag(g.read, 0x822)).toBe(true);
		expect(applier.state).toMatchObject({ head: 3, acked: 2, applied: 3 });
	});

	it('waits without writing until the partner reaches the gym in their story, then applies', async () => {
		const { g, applier } = game();
		story(g, 12);
		applier.receive(ev(1, 'story'));
		applier.receive(ev(2, 'a'));
		expect(await applier.tick()).toBe('waiting');
		expect(await applier.tick()).toBe('waiting'); // later events wait behind it
		expect(applier.state.waiting).toEqual({ version: 1, label: 'Recipe story' });
		expect(g.backups).toBe(0);
		expect(readFlag(g.read, 0x820)).toBe(false);
		story(g, 20);
		g.clock += 5000;
		expect(await applier.tick()).toBe('applied');
		expect(applier.state.waiting).toBeNull();
		expect(readVar(g.read, 0x5011)).toBe(21);
		expect(await applier.tick()).toBe('applied'); // then 'a'
		expect(readFlag(g.read, 0x820)).toBe(true);
	});

	it('DEV candidates do not skip the story wait', async () => {
		const { g, applier } = game({ allowCandidates: true });
		story(g, 0);
		applier.receive(ev(1, 'story'));
		expect(await applier.tick()).toBe('waiting');
		expect(readFlag(g.read, 0x824)).toBe(false);
	});

	it('blocks a recipe with no ready check, DEV included', async () => {
		const { g, applier } = game({ allowCandidates: true });
		applier.receive(ev(1, 'nocheck'));
		expect(await applier.tick()).toBe('blocked');
		expect(applier.state.blocked).toEqual({
			version: 1,
			label: 'Recipe nocheck',
			reason: 'no-ready-check'
		});
		expect(g.writes).toEqual([]);
	});

	it('an event whose badge is already set applies even with no ready check', async () => {
		const { g, applier } = game();
		writeFlag(g.read, g.write, 0x825);
		applier.receive(ev(1, 'nocheck'));
		expect(await applier.tick()).toBe('applied');
		applier.saveWritten();
		expect(g.acks).toEqual([1]);
	});

	it('re-checks a story wait only every 5 s: each check pauses the core', async () => {
		const { g, applier } = game();
		story(g, 12);
		applier.receive(ev(1, 'story'));
		expect(await applier.tick()).toBe('waiting');
		const reads = g.reads;
		g.clock = 4999;
		story(g, 20);
		expect(await applier.tick()).toBe('waiting');
		expect(g.reads).toBe(reads);
		g.clock = 5000;
		expect(await applier.tick()).toBe('applied');
	});

	it('re-checks a recipe with no ready check only every 5 s', async () => {
		const { g, applier } = game();
		applier.receive(ev(1, 'nocheck'));
		expect(await applier.tick()).toBe('blocked');
		const reads = g.reads;
		g.clock = 4999;
		expect(await applier.tick()).toBe('blocked');
		expect(g.reads).toBe(reads);
		g.clock = 5000;
		writeFlag(g.read, g.write, 0x825); // the partner beat it themselves
		expect(await applier.tick()).toBe('applied');
	});
});
