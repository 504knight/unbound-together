import { describe, expect, it } from 'vitest';
import { frameStats } from './bench.ts';

describe('frameStats', () => {
	it('summarises frame times', () => {
		expect(frameStats([10, 12, 14, 16, 30])).toEqual({
			frames: 5,
			mean: 16.4,
			p50: 14,
			p95: 30,
			over16_7: 1
		});
	});

	it('uses nearest-rank percentiles regardless of input order', () => {
		const ms = Array.from({ length: 100 }, (_, i) => 100 - i); // 100..1
		expect(frameStats(ms)).toMatchObject({ p50: 50, p95: 95, over16_7: 84 });
	});

	it('reports zeros for no frames', () => {
		expect(frameStats([])).toEqual({ frames: 0, mean: 0, p50: 0, p95: 0, over16_7: 0 });
	});
});
