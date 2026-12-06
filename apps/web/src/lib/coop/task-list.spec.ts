import { describe, expect, it } from 'vitest';
import { insertTask, TASK_SIZE, NUM_TASKS } from './task-list.ts';

const HEAD = 0xfe;
const TAIL = 0xff;

function list(entries: { id: number; priority: number; prev: number; next: number }[]) {
	const t = new Uint8Array(NUM_TASKS * TASK_SIZE);
	for (const e of entries) {
		const o = e.id * TASK_SIZE;
		t[o] = 1; // non-zero func
		t[o + 4] = 1;
		t[o + 5] = e.prev;
		t[o + 6] = e.next;
		t[o + 7] = e.priority;
	}
	return t;
}
const field = (t: Uint8Array, id: number, off: number) => t[id * TASK_SIZE + off];
const func = (t: Uint8Array, id: number) => new DataView(t.buffer).getUint32(id * TASK_SIZE, true);
const data = (t: Uint8Array, id: number, i: number) =>
	new DataView(t.buffer).getInt16(id * TASK_SIZE + 8 + i * 2, true);

describe('insertTask (CreateTask + InsertTask, as memory writes)', () => {
	it('starts the list when no task is active', () => {
		const { tasks, id } = insertTask(list([]), 0x080cdd29, 0, { 2: 445, 3: 1, 10: 0 });
		expect(id).toBe(0);
		expect([field(tasks, 0, 4), field(tasks, 0, 5), field(tasks, 0, 6)]).toEqual([1, HEAD, TAIL]);
		expect(func(tasks, 0)).toBe(0x080cdd29);
		expect([data(tasks, 0, 0), data(tasks, 0, 2), data(tasks, 0, 3)]).toEqual([0, 445, 1]);
	});

	it('takes the first free slot and goes before the first task of higher priority', () => {
		// 0 (prio 0) -> 2 (prio 5); slot 1 free
		const before = list([
			{ id: 0, priority: 0, prev: HEAD, next: 2 },
			{ id: 2, priority: 5, prev: 0, next: TAIL }
		]);
		const { tasks, id } = insertTask(before, 0x1234, 3, {});
		expect(id).toBe(1);
		expect([field(tasks, 1, 5), field(tasks, 1, 6)]).toEqual([0, 2]);
		expect(field(tasks, 0, 6)).toBe(1);
		expect(field(tasks, 2, 5)).toBe(1);
		expect(before[1 * TASK_SIZE + 4]).toBe(0); // input untouched
	});

	it('appends after the tail when nothing has a higher priority', () => {
		const { tasks, id } = insertTask(
			list([{ id: 0, priority: 0, prev: HEAD, next: TAIL }]),
			1,
			0,
			{}
		);
		expect(id).toBe(1);
		expect([field(tasks, 1, 5), field(tasks, 1, 6), field(tasks, 0, 6)]).toEqual([0, TAIL, 1]);
	});

	it('becomes the head when it outranks the first task', () => {
		const { tasks } = insertTask(list([{ id: 0, priority: 4, prev: HEAD, next: TAIL }]), 1, 0, {});
		expect([field(tasks, 1, 5), field(tasks, 1, 6), field(tasks, 0, 5)]).toEqual([HEAD, 0, 1]);
	});

	it('refuses when all 16 slots are taken', () => {
		const full = list(
			Array.from({ length: 16 }, (_, i) => ({
				id: i,
				priority: 0,
				prev: i === 0 ? HEAD : i - 1,
				next: i === 15 ? TAIL : i + 1
			}))
		);
		expect(() => insertTask(full, 1, 0, {})).toThrow(/no free task/i);
	});
});
