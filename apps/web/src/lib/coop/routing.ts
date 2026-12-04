/**
 * The GBA has one keypad. During a co-op battle the guest's keys drive it while bank 2
 * (the guest's side) has a pending controller command and bank 0 does not, which is
 * when bank 2's menus wait for input; otherwise the host's keys do. gActiveBattler is
 * useless here: at every frame boundary it equals gBattlersCount. Both tabs evaluate
 * this on identical memory, so they always agree.
 */
export interface RouteState {
	/** gBattleExecBuffer: one pending-command bit per battler. */
	execBuffer: number;
}

const BANK0 = 1 << 0;
const BANK2 = 1 << 2;

export function routeKeys(s: RouteState, host: number, guest: number): number {
	return (s.execBuffer & BANK2) !== 0 && (s.execBuffer & BANK0) === 0 ? guest : host;
}
