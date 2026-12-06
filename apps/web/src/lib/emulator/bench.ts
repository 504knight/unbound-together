/** Frame-time summary for the stepped-mode bench (/dev/bench). Times are in milliseconds. */
export interface FrameStats {
	frames: number;
	mean: number;
	p50: number;
	p95: number;
	/** Frames slower than one 60 Hz display frame. */
	over16_7: number;
}

const FRAME_BUDGET_MS = 1000 / 60;

/** Nearest-rank percentiles; the mean is rounded to 0.1 ms. */
export function frameStats(ms: readonly number[]): FrameStats {
	if (ms.length === 0) return { frames: 0, mean: 0, p50: 0, p95: 0, over16_7: 0 };
	const sorted = [...ms].sort((a, b) => a - b);
	const rank = (p: number) => sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
	const sum = ms.reduce((a, b) => a + b, 0);
	return {
		frames: ms.length,
		mean: Math.round((sum / ms.length) * 10) / 10,
		p50: rank(50),
		p95: rank(95),
		over16_7: ms.filter((t) => t > FRAME_BUDGET_MS).length
	};
}
