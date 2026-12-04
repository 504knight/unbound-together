import type { GbaButton } from '../emulator/types';

type Dir = Extract<GbaButton, 'Up' | 'Down' | 'Left' | 'Right'>;

// Eight 45° sectors, starting at "east" and turning clockwise (DOM y points down).
const SECTORS: Dir[][] = [
	['Right'],
	['Down', 'Right'],
	['Down'],
	['Down', 'Left'],
	['Left'],
	['Up', 'Left'],
	['Up'],
	['Up', 'Right']
];
const ORDER: Dir[] = ['Up', 'Down', 'Left', 'Right'];

/**
 * Which directions a touch at offset (dx, dy) from the pad's centre presses.
 * A central dead zone (20% of the pad) presses nothing.
 */
export function dpadDirections(dx: number, dy: number, size: number): Dir[] {
	if (Math.hypot(dx, dy) < size * 0.2) return [];
	const sector = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8;
	return ORDER.filter((d) => SECTORS[sector].includes(d));
}
