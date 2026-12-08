import { describe, expect, it } from 'vitest';
import {
	BATTLE_CONTROLLER_DUMMY,
	routingStarted,
	routeBank2,
	type Bank2Frame
} from './bank2-router.ts';

const PARTNER = 0x089fb8ed;
const PLAYER = 0x0802e3b5;
const idle: Bank2Frame = { controller: PLAYER, pending: false, command: 0x33, caseId: 0 };
const ctx = { partnerIdle: PARTNER, player: PLAYER };

describe('routeBank2', () => {
	it('parks an idle bank 2 so the next command waits for the router', () => {
		expect(routeBank2(idle, ctx, null)).toEqual({ controller: BATTLE_CONTROLLER_DUMMY });
		expect(routeBank2({ ...idle, controller: PARTNER }, ctx, null)).toEqual({
			controller: BATTLE_CONTROLLER_DUMMY
		});
	});

	it('leaves bank 2 alone while a controller is busy with a command', () => {
		expect(routeBank2({ ...idle, controller: 0x0802f001 }, ctx, null)).toEqual({});
		expect(routeBank2({ ...idle, pending: true }, ctx, null)).toEqual({});
	});

	it('sends ordinary commands to the player controller (the guest)', () => {
		const parked = { ...idle, controller: BATTLE_CONTROLLER_DUMMY, pending: true };
		expect(routeBank2(parked, ctx, null)).toEqual({ controller: PLAYER });
		// A voluntary switch from the action menu keeps the game's own menu, with Cancel.
		expect(routeBank2({ ...parked, command: 0x16, caseId: 0 }, ctx, null)).toEqual({
			controller: PLAYER
		});
	});

	// Unbound puts bank 2 back on its partner controller when a command completes, in the same
	// frame the engine may send the next one: after Fight, the move request arrives on the
	// partner controller, whose AI would choose the move (lab trace, 2026-12-07).
	it('takes an ordinary command back from the partner controller before its AI runs it', () => {
		const onPartner = { controller: PARTNER, pending: true, command: 0x14, caseId: 0 };
		expect(routeBank2(onPartner, ctx, null)).toEqual({ controller: PLAYER });
		// A forced replacement the router handed over itself stays with the partner controller.
		const handedOver = { ...onPartner, command: 0x16, caseId: 1 };
		expect(routeBank2(handedOver, ctx, null)).toEqual({});
	});

	it("answers a forced replacement with the guest's pick through the partner controller", () => {
		const forced = { controller: BATTLE_CONTROLLER_DUMMY, pending: true, command: 0x16, caseId: 1 };
		expect(routeBank2(forced, ctx, 5)).toEqual({ controller: PARTNER, switchoutIndex: 5 });
	});

	it('holds a forced replacement until the guest has picked', () => {
		const forced = { controller: BATTLE_CONTROLLER_DUMMY, pending: true, command: 0x16, caseId: 1 };
		expect(routeBank2(forced, ctx, null)).toEqual({ needsPick: true });
	});

	// The session stops at the outcome frame and the host plays on alone: a parked bank 2 would
	// wait forever for the end-of-battle messages (E9c two-window run 2).
	it('hands bank 2 to the player controller for good once the battle is over', () => {
		const over = { battleOver: true };
		const parked = { ...idle, controller: BATTLE_CONTROLLER_DUMMY };
		expect(routeBank2({ ...parked, ...over, pending: true, command: 0x10 }, ctx, null)).toEqual({
			controller: PLAYER
		});
		expect(routeBank2({ ...parked, ...over }, ctx, null)).toEqual({ controller: PLAYER });
		expect(routeBank2({ ...idle, ...over }, ctx, null)).toEqual({});
	});

	it('does nothing while parked with no command', () => {
		expect(routeBank2({ ...idle, controller: BATTLE_CONTROLLER_DUMMY }, ctx, null)).toEqual({});
	});
});

describe('routingStarted', () => {
	// The battle intro sends bank 0 and bank 2 out together; a parked bank 2 stalls it.
	it('starts routing only once bank 2 has been asked for its first action', () => {
		expect(routingStarted(false, 0x2f)).toBe(false); // intro ball throw
		expect(routingStarted(false, 0x12)).toBe(true); // CONTROLLER_CHOOSEACTION
		expect(routingStarted(true, 0x2f)).toBe(true);
	});
});
