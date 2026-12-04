import { describe, expect, it } from 'vitest';
import { dpadDirections } from './dpad';

// Pad is 100px square; centre at (50, 50). y grows downward like the DOM.
const at = (x: number, y: number) => dpadDirections(x - 50, y - 50, 100);

describe('dpadDirections', () => {
	it('returns nothing inside the dead zone', () => {
		expect(at(52, 48)).toEqual([]);
	});

	it('maps the four cardinal directions', () => {
		expect(at(95, 50)).toEqual(['Right']);
		expect(at(5, 50)).toEqual(['Left']);
		expect(at(50, 5)).toEqual(['Up']);
		expect(at(50, 95)).toEqual(['Down']);
	});

	it('maps diagonals to two buttons', () => {
		expect(at(90, 10)).toEqual(['Up', 'Right']);
		expect(at(10, 90)).toEqual(['Down', 'Left']);
	});

	it('keeps a near-cardinal press cardinal', () => {
		expect(at(95, 40)).toEqual(['Right']);
	});
});
