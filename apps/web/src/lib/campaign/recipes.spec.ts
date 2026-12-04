import { describe, expect, it } from 'vitest';
import { FLAG_BADGE } from '../game/flags';
import { GYM_RECIPES } from './recipes';

describe('GYM_RECIPES', () => {
	it('has gym-1 … gym-8, each marked by its own badge flag', () => {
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
		GYM_RECIPES.forEach((r, id) => {
			const n = Number(id.slice(4));
			expect(r.id).toBe(id);
			expect(r.label).toBe(`Gym ${n} badge`);
			expect(r.marker).toBe(FLAG_BADGE(n));
		});
	});

	it('sets its marker among its own ops, so applying it is idempotent', () => {
		GYM_RECIPES.forEach((r) => {
			expect(r.ops).toContainEqual({ op: 'setFlag', flag: r.marker });
		});
	});

	it('stays candidate until a before/after save fixture verifies it', () => {
		GYM_RECIPES.forEach((r) => {
			expect(r.status).toBe('candidate');
			expect(r.evidence).toMatch(/0x09e7/);
		});
	});
});
