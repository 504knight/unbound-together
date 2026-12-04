/**
 * The GBA has one keypad. During a co-op battle the guest's keys drive it while bank 2
 * (the guest's side) is the active battler; otherwise the host's keys do. Both tabs
 * evaluate this on identical memory, so they always agree.
 */
export interface RouteState {
	inBattleLoop: boolean;
	activeBattler: number;
}

export function routeKeys(s: RouteState, host: number, guest: number): number {
	return s.inBattleLoop && s.activeBattler === 2 ? guest : host;
}
