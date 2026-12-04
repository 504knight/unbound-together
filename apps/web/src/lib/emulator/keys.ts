import { GBA_BUTTONS, type GbaButton } from './types';

/** Held-key mask for the core: bit i is GBA_BUTTONS[i] (GBA KEYINPUT order, A=bit 0 … L=bit 9). */
export function keysToMask(buttons: readonly GbaButton[]): number {
	let mask = 0;
	for (const b of buttons) mask |= 1 << GBA_BUTTONS.indexOf(b);
	return mask;
}
