import { describe, expect, it } from 'vitest';
import type { Read, Write } from '../game/checks';
import { FLAG_BADGE, readVar, writeVar } from '../game/flags';
import { applyOp, GYM_RECIPES, opStatus } from './recipes';

const gym = (n: number) => GYM_RECIPES.get(`gym-${n}`)!;

/** Fake bus with a writable memory and gSaveBlock1 → 0x202552c. */
function bus() {
	const mem = new Map<number, number>();
	const write: Write = (a, data) => data.forEach((b, i) => mem.set(a + i, b));
	const read: Read = (a, n) => Uint8Array.from({ length: n }, (_, i) => mem.get(a + i) ?? 0);
	write(0x3005008, Uint8Array.of(0x2c, 0x55, 0x02, 0x02));
	return { read, write };
}

describe('GYM_RECIPES', () => {
	it('has gym-1 … gym-8', () => {
		expect([...GYM_RECIPES.keys()]).toEqual([
			'gym-1',
			'gym-2',
			'gym-3',
			'gym-4',
			'gym-5',
			'gym-6',
			'gym-7',
			'gym-8'
		]);
		GYM_RECIPES.forEach((r, id) => expect(r.id).toBe(id));
	});

	it('labels each gym and marks it by its badge, written last', () => {
		GYM_RECIPES.forEach((r, id) => {
			const n = Number(id.slice(4));
			expect(r.label).toBe(`Gym ${n}`);
			expect(r.marker).toBe(FLAG_BADGE(n));
			expect(r.ops.at(-1)).toEqual({ op: 'setFlag', flag: r.marker });
			expect(r.ops[0]).toEqual({ op: 'setFlag', flag: 0x16cc + n }); // leader flag first
		});
	});

	it('writes each gym script story writes, in order, between leader flag and badge', () => {
		expect(gym(1).ops.slice(1, -1)).toEqual([
			{ op: 'setFlag', flag: 0x18d8 },
			{ op: 'clearFlag', flag: 0x9a6 },
			{ op: 'raiseVar', id: 0x5011, value: 21 }
		]);
		expect(gym(2).ops.slice(1, -1)).toEqual([{ op: 'raiseVar', id: 0x5011, value: 32 }]);
		expect(gym(3).ops.slice(1, -1)).toEqual([{ op: 'raiseVar', id: 0x5011, value: 41 }]);
		expect(gym(4).ops.slice(1, -1)).toEqual([{ op: 'clearFlag', flag: 0x93d }]);
		[5, 6, 7].forEach((n) => expect(gym(n).ops).toHaveLength(2));
		expect(gym(8).ops.slice(1, -1)).toEqual([
			{ op: 'clearFlag', flag: 0x1605 },
			{ op: 'setFlag', flag: 0x16dd },
			{ op: 'clearFlag', flag: 0x161a }
		]);
	});

	it('never writes trainer flags, items or temp flags, and says why', () => {
		GYM_RECIPES.forEach((r) => {
			expect(r.skipped.join('\n')).toMatch(/settrainerflag/);
			expect(r.skipped.join('\n')).toMatch(/item/);
		});
		expect(gym(8).skipped.join('\n')).toMatch(/clearflag 0x1 .*FLAG_TEMP_1/);
	});

	it('waits for the step before each gym, and has no ready check yet for gyms 4–8', () => {
		expect([1, 2, 3].map((n) => gym(n).requires)).toMatchObject([
			{ var: 0x5011, atLeast: 20 },
			{ var: 0x5011, atLeast: 31 },
			{ var: 0x5011, atLeast: 40 }
		]);
		[4, 5, 6, 7, 8].forEach((n) => expect(gym(n).requires).toBe('not-located'));
	});

	it('touches only verified regions', () => {
		GYM_RECIPES.forEach((r) => r.ops.forEach((op) => expect(opStatus(op)).toBe('verified')));
	});

	it('stays candidate until a before/after save fixture verifies it', () => {
		GYM_RECIPES.forEach((r) => {
			expect(r.status).toBe('candidate');
			expect(r.evidence).toMatch(/0x09e7/);
		});
	});
});

describe('applyOp', () => {
	it('raiseVar moves a var up and never down', () => {
		const { read, write } = bus();
		applyOp(read, write, { op: 'raiseVar', id: 0x5011, value: 21 });
		expect(readVar(read, 0x5011)).toBe(21);
		writeVar(read, write, 0x5011, 25);
		applyOp(read, write, { op: 'raiseVar', id: 0x5011, value: 21 });
		expect(readVar(read, 0x5011)).toBe(25);
	});

	it('refuses a candidate region without the override', () => {
		const { read, write } = bus();
		expect(() => applyOp(read, write, { op: 'setVar', id: 0x4001, value: 1 })).toThrow(
			/not verified/
		);
	});
});
