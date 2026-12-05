/**
 * The game's task list (gTasks, 16 × 0x28 bytes), and CreateTask's insert done as plain memory
 * writes. Layout and insert order: pokefirered src/task.c, confirmed for Unbound by
 * BeginEvolutionScene (ROM 0x080CDDA8) writing data[] at +0x08.
 */
export const NUM_TASKS = 16;
export const TASK_SIZE = 0x28;
const FUNC = 0;
const IS_ACTIVE = 4;
const PREV = 5;
const NEXT = 6;
const PRIORITY = 7;
const DATA = 8;
const HEAD = 0xfe;
const TAIL = 0xff;

/**
 * Returns a copy of `tasks` with a new active task in the first free slot, linked the way
 * CreateTask links it: before the first task of a higher priority number, else at the tail.
 * `data` sets data[i] (s16); the rest are zero.
 */
export function insertTask(
	tasks: Uint8Array,
	func: number,
	priority: number,
	data: Readonly<Record<number, number>>
): { tasks: Uint8Array; id: number } {
	const t = tasks.slice();
	const at = (id: number, off: number) => id * TASK_SIZE + off;
	const id = Array.from({ length: NUM_TASKS }, (_, i) => i).find((i) => t[at(i, IS_ACTIVE)] === 0);
	if (id === undefined) throw new Error('No free task slot');

	const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
	t.fill(0, at(id, 0), at(id + 1, 0));
	v.setUint32(at(id, FUNC), func >>> 0, true);
	t[at(id, PRIORITY)] = priority;
	for (const [i, value] of Object.entries(data))
		v.setInt16(at(id, DATA + Number(i) * 2), value, true);

	let cur = Array.from({ length: NUM_TASKS }, (_, i) => i).find(
		(i) => i !== id && t[at(i, IS_ACTIVE)] !== 0 && t[at(i, PREV)] === HEAD
	);
	if (cur === undefined) {
		t[at(id, PREV)] = HEAD;
		t[at(id, NEXT)] = TAIL;
	} else {
		for (;;) {
			if (priority < t[at(cur, PRIORITY)]) {
				const prev = t[at(cur, PREV)];
				t[at(id, PREV)] = prev;
				t[at(id, NEXT)] = cur;
				if (prev !== HEAD) t[at(prev, NEXT)] = id;
				t[at(cur, PREV)] = id;
				break;
			}
			if (t[at(cur, NEXT)] === TAIL) {
				t[at(id, PREV)] = cur;
				t[at(id, NEXT)] = TAIL;
				t[at(cur, NEXT)] = id;
				break;
			}
			cur = t[at(cur, NEXT)];
		}
	}
	t[at(id, IS_ACTIVE)] = 1;
	return { tasks: t, id };
}
