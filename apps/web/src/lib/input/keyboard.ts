import type { GbaButton } from '../emulator/types';

/** Desktop keyboard layout (KeyboardEvent.code → GBA button). */
export const KEYBOARD: Readonly<Record<string, GbaButton>> = {
	ArrowUp: 'Up',
	ArrowDown: 'Down',
	ArrowLeft: 'Left',
	ArrowRight: 'Right',
	KeyX: 'A',
	KeyZ: 'B',
	KeyA: 'L',
	KeyS: 'R',
	Enter: 'Start',
	Backspace: 'Select'
};
