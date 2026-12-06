import { GBA_BUTTONS, type GbaButton } from '../emulator/types.ts';

interface KeyCore {
	press(button: GbaButton): void;
	release(button: GbaButton): void;
}

/**
 * The keys held on the touch controls and keyboard, as a GBA key mask. While free-running they
 * also go straight to the core. During a co-op battle they reach the game only through key words
 * (BattleSession.localWord): a press or release sent to the core then would change one phone's
 * frame and break lockstep.
 */
export class HeldKeys {
	mask = 0;

	constructor(
		private readonly core: KeyCore,
		private readonly battleRunning: () => boolean
	) {}

	press(button: GbaButton): void {
		this.mask |= 1 << GBA_BUTTONS.indexOf(button);
		if (!this.battleRunning()) this.core.press(button);
	}

	release(button: GbaButton): void {
		this.mask &= ~(1 << GBA_BUTTONS.indexOf(button));
		if (!this.battleRunning()) this.core.release(button);
	}
}
