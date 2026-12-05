import { describe, expect, it } from 'vitest';
import {
	bank2Owner,
	CHOOSE_POKEMON,
	NO_PICK,
	pickByte,
	replacementOptions,
	replacementStep,
	type ReplacementState
} from './replacement.ts';

// Party slots 3, 4 and 5 (the guest's), as `{ species, hp }`; null = empty slot.
const party = (...mons: ({ species: number; hp: number } | null)[]) => mons;

describe('replacementOptions', () => {
	it('lists the guest slots that can come in: present, not fainted, not already in', () => {
		expect(
			replacementOptions(
				party({ species: 346, hp: 0 }, { species: 25, hp: 30 }, { species: 4, hp: 12 }),
				3
			)
		).toEqual([4, 5]);
		expect(
			replacementOptions(party({ species: 346, hp: 0 }, { species: 25, hp: 0 }, null), 3)
		).toEqual([]);
		expect(
			replacementOptions(party({ species: 346, hp: 9 }, { species: 25, hp: 30 }, null), 4)
		).toEqual([3]);
	});
});

const fainted = { species: 346, hp: 0 };

describe('bank2Owner', () => {
	it('gives bank 2 to the partner controller while a fainted guest Pokémon awaits its replacement', () => {
		expect(bank2Owner(fainted, [4, 5])).toBe('partner');
	});

	it('keeps the human in control otherwise', () => {
		expect(bank2Owner({ species: 346, hp: 12 }, [4, 5])).toBe('human');
		expect(bank2Owner(fainted, [])).toBe('human'); // nothing to send in: the guest is out of the fight
		expect(bank2Owner({ species: 0, hp: 0 }, [4, 5])).toBe('human'); // not loaded yet
	});
});

describe('replacementStep', () => {
	const fresh: ReplacementState = { armed: false, taken: false };
	const input = { bank2: fainted, options: [4, 5], switchout0: NO_PICK, bank2Command: 0x33 };

	it('writes the pick once bank 2 has fainted', () => {
		expect(replacementStep(fresh, input, 5)).toEqual({
			state: { armed: true, taken: false },
			write: 5
		});
		expect(replacementStep(fresh, input, null).write).toBe(4); // no pick: the first option
	});

	it('does nothing before bank 2 is loaded, or once the new Pokémon is in', () => {
		expect(replacementStep(fresh, { ...input, bank2: { species: 0, hp: 0 } }, 5)).toEqual({
			state: fresh,
			write: null
		});
		const armed = { armed: true, taken: true };
		expect(replacementStep(armed, { ...input, bank2: { species: 346, hp: 31 } }, 5)).toEqual({
			state: fresh,
			write: null
		});
	});

	it('writes it again if the engine clears it before asking (end of turn)', () => {
		const armed = { armed: true, taken: false };
		expect(replacementStep(armed, input, 5).write).toBe(5);
		expect(replacementStep(armed, { ...input, switchout0: 5 }, 5).write).toBe(null);
	});

	it('stops once the engine has asked bank 2 for its replacement', () => {
		const armed = { armed: true, taken: false };
		const asked = replacementStep(armed, { ...input, bank2Command: CHOOSE_POKEMON }, 5);
		expect(asked).toEqual({ state: { armed: true, taken: true }, write: null });
		expect(replacementStep(asked.state, { ...input, bank2Command: 0x00 }, 5).write).toBe(null);
	});
});

describe('pickByte', () => {
	it('accepts only a slot the guest can send in', () => {
		expect(pickByte(5, [4, 5])).toBe(5);
		expect(() => pickByte(3, [4, 5])).toThrow(RangeError);
		expect(() => pickByte(1, [4, 5])).toThrow(RangeError); // the host's own Pokémon
	});
});
