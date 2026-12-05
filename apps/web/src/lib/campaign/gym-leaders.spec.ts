import { describe, expect, it } from 'vitest';
import { GYM_LEADERS, gymForTrainer } from './gym-leaders';

describe('GYM_LEADERS', () => {
	it('lists gyms 1–8 once each, four distinct trainer IDs each, with evidence', () => {
		expect(GYM_LEADERS.map((l) => l.gym)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		const ids = GYM_LEADERS.flatMap((l) => l.trainerIds);
		expect(ids).toHaveLength(32);
		expect(new Set(ids).size).toBe(32);
		GYM_LEADERS.forEach((l) => expect(l.evidence).toMatch(/0x0[89][0-9a-f]{6}/i));
	});

	it('maps every leader ID to its gym and anyone else to null', () => {
		expect(gymForTrainer(0x6)).toBe(1); // var 0x50DF = 0, the owner's setting
		expect(gymForTrainer(0x2d1)).toBe(1);
		expect(gymForTrainer(0x2e6)).toBe(8);
		expect(gymForTrainer(0x2)).toBeNull(); // Picnicker Kelly
		expect(gymForTrainer(0xffff)).toBeNull();
	});

	it.todo('has runtime evidence for gym 1 (needs gym1-before.state)');
});
