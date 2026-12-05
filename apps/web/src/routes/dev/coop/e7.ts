/**
 * Experiment E7 (Phase 4 spike 1): the guest's Pokémon in slots 3–5 earn EXP by the guest's own
 * rules, with memory writes only. Dev lab only. See docs/research/battle-spike.md, E7.
 */
import { expLoopAction } from '#lib/coop/exp-loop.ts';
import { guestExpGain, guestLevelCap, type GuestExpRules } from '#lib/coop/guest-exp.ts';
import type { Read, Write } from '#lib/game/checks.ts';
import { FLAG_BADGE, readFlag, readVar } from '#lib/game/flags.ts';
import { PARTY_MON_SIZE } from '#lib/game/pokemon.ts';
import {
	BATTLE_MON_SIZE,
	BATTLE_STRUCT_EXP,
	candidate,
	EXP_RULES,
	EXP_STATE_TRACKER,
	GET_EXP
} from '#lib/game/symbols.ts';

const BASE_EXP_BY_SPECIES = 0x08a7ad60;
const EXPERIENCE_TABLES = 0x08253ae4; // 6 growth rates x 101 levels, u32 (vanilla FireRed)
const BANK_FAINTED = 0x2023d6d;
const ITEM_LUCKY_EGG = 0xc5; // CFRU include/constants/items.h (unverified for Unbound)
const MON = { item: 0x22, exp: 0x24, friendship: 0x29, level: 0x54 } as const;
const BATTLE_MON_LEVEL = 0x2a;
const BATTLE_TYPE_TRAINER = 0x8;
const BATTLE_TYPE_INGAME_PARTNER = 0x400000;

const u32 = (b: Uint8Array) => (b[0] | (b[1] << 8) | (b[2] << 16) | (b[3] << 24)) >>> 0;
const le32 = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);

/** The guest's own rules, read from the guest's game while it is loaded. */
export function readGuestRules(read: Read): GuestExpRules {
	const party = candidate('gPlayerParty').address;
	const levels: number[] = [];
	for (let i = 0; i < 6; i++) {
		const m = read(party + i * PARTY_MON_SIZE, PARTY_MON_SIZE);
		if (m[0x20] | m[0x21]) levels.push(m[MON.level]);
	}
	return {
		levelCap: guestLevelCap({
			hardCap: readFlag(read, EXP_RULES.flagHardLevelCap),
			difficulty: readVar(read, EXP_RULES.varDifficulty),
			badges: Array.from({ length: 8 }, (_, i) => readFlag(read, FLAG_BADGE(i + 1))),
			var5010: readVar(read, 0x5010),
			gameClear: readFlag(read, EXP_RULES.flagGameClear),
			flag16E4: readFlag(read, 0x16e4),
			flag170B: readFlag(read, 0x170b),
			partyLevels: levels
		}),
		expShare: readFlag(read, EXP_RULES.flagExpShare),
		gameClear: readFlag(read, EXP_RULES.flagGameClear)
	};
}

/** Lab only: sets a mon's EXP one point below its next level (any growth rate that fits). */
export function primeLevelUp(read: Read, mon: Uint8Array): void {
	const v = new DataView(mon.buffer, mon.byteOffset);
	const level = mon[MON.level];
	const exp = v.getUint32(MON.exp, true);
	const exact: number[] = [];
	const fits: number[] = [];
	for (let rate = 0; rate < 6; rate++) {
		const row = EXPERIENCE_TABLES + rate * 101 * 4;
		const at = u32(read(row + level * 4, 4));
		const up = u32(read(row + (level + 1) * 4, 4));
		if (at === exp) exact.push(up);
		if (at <= exp && exp < up) fits.push(up);
	}
	// A trainer's Pokémon has exactly its level's EXP, which names the growth rate.
	const next = exact.length ? exact : fits;
	if (next.length) v.setUint32(MON.exp, Math.min(...next) - 1, true);
}

export function createE7(read: Read, write: Write, rules: GuestExpRules, guestCount: number) {
	const guestSlots = [3, 4, 5].slice(0, guestCount);
	const party = candidate('gPlayerParty').address;
	const scripting = candidate('gBattleScripting').address;
	const damage = candidate('gBattleMoveDamage').address;
	const log: string[] = [];
	let prev = -1;
	let lastExp = '';

	const amount = (slot: number, pass: 'participant' | 'expShare') => {
		const mon = read(party + slot * PARTY_MON_SIZE, PARTY_MON_SIZE);
		const bank = read(BANK_FAINTED, 1)[0];
		const battleMons = candidate('gBattleMons').address + bank * BATTLE_MON_SIZE;
		const b = read(battleMons, BATTLE_MON_SIZE);
		const species = b[0] | (b[1] << 8);
		const baseExp = read(BASE_EXP_BY_SPECIES + species * 2, 2);
		const flags = u32(read(candidate('gBattleTypeFlags').address, 4));
		return guestExpGain(
			{
				baseExp: baseExp[0] | (baseExp[1] << 8),
				faintedLevel: b[BATTLE_MON_LEVEL],
				recipientLevel: mon[MON.level],
				pass,
				trainerBattle: (flags & BATTLE_TYPE_TRAINER) !== 0,
				luckyEggLevel: (mon[MON.item] | (mon[MON.item + 1] << 8)) === ITEM_LUCKY_EGG ? 0 : null,
				friendship: mon[MON.friendship],
				couldHaveEvolved: false // spike 2 decides how to read evolutions
			},
			rules
		);
	};

	function step(frame: number): void {
		const tracker = read(scripting + EXP_STATE_TRACKER, 1)[0];
		const bs = u32(read(candidate('gBattleStruct').address, 4));
		const getter = read(bs + BATTLE_STRUCT_EXP.expGetterMonId, 1)[0];
		const pass = read(bs + BATTLE_STRUCT_EXP.expValue, 1)[0];
		const flags = u32(read(candidate('gBattleTypeFlags').address, 4));
		const partner = (flags & BATTLE_TYPE_INGAME_PARTNER) !== 0;
		const action = expLoopAction(
			{ tracker, prevTracker: prev, getter, pass, partner },
			guestSlots,
			amount
		);
		prev = tracker;
		if (action.write === 'continue') {
			write(scripting + EXP_STATE_TRACKER, Uint8Array.of(GET_EXP.checkCurrentMonDeserving));
			prev = GET_EXP.checkCurrentMonDeserving;
			log.push(`f${frame}: pass ${pass}: loop continued into slot 3`);
		} else if (action.write === 'amount') {
			const engine = u32(read(damage, 4));
			write(damage, le32(action.amount));
			const patched = patchExpNumber(read, write, engine, action.amount);
			log.push(
				`f${frame}: pass ${pass} slot ${getter}: engine ${engine} -> guest ${action.amount}; message numbers patched at ${patched.map((a) => a.toString(16)).join(',') || 'none'}`
			);
		}
		const exps = Array.from({ length: 6 }, (_, i) => {
			const m = read(party + i * PARTY_MON_SIZE, PARTY_MON_SIZE);
			return `${m[MON.level]}:${u32(m.subarray(MON.exp, MON.exp + 4))}`;
		}).join(' ');
		if (exps !== lastExp) log.push(`f${frame}: lv:exp ${(lastExp = exps)}`);
	}

	return { step, log, rules };
}

const BATTLE_TEXT_BUFF3 = 0x2022ad8;
const BATTLE_BUFFER_A = 0x2022bc4; // 4 banks x 0x200

/**
 * The "gained N Exp. P" message is prepared before the amount is replaced: its number buffer
 * (B_BUFF_PLACEHOLDER_BEGIN 0xFD, B_BUFF_NUMBER 1, size 4, digits, u32) sits in gBattleTextBuff3
 * and in the copy the print command carries in gBattleBufferA. Rewrites every copy of `from`.
 */
function patchExpNumber(read: Read, write: Write, from: number, to: number): number[] {
	const found: number[] = [];
	for (const [start, length] of [
		[BATTLE_TEXT_BUFF3, 0x10],
		[BATTLE_BUFFER_A, 0x800]
	]) {
		const bytes = read(start, length);
		for (let i = 0; i + 8 <= bytes.length; i++) {
			if (bytes[i] !== 0xfd || bytes[i + 1] !== 0x01 || bytes[i + 2] !== 0x04) continue;
			if (u32(bytes.subarray(i + 4, i + 8)) !== from) continue;
			write(start + i + 4, le32(to));
			found.push(start + i);
		}
	}
	const shown = patchDisplayedNumber(read, write, from, to);
	if (shown >= 0) found.push(shown);
	return found;
}

const DISPLAYED_STRING_BATTLE = 0x202298c;
const DISPLAYED_LENGTH = 0x100;
const CHAR_0 = 0xa1;
const EOS = 0xff;
const digits = (n: number) => [...String(n)].map((d) => CHAR_0 + Number(d));

/**
 * The text box may already have expanded the message into gDisplayedStringBattle in the same
 * frame. The number comes after "gained", so it isn't drawn yet: rewrite it there, shifting the
 * rest of the string. Returns the address patched, or -1.
 */
function patchDisplayedNumber(read: Read, write: Write, from: number, to: number): number {
	const s = Array.from(read(DISPLAYED_STRING_BATTLE, DISPLAYED_LENGTH));
	const old = digits(from);
	const end = s.indexOf(EOS);
	for (let i = 1; i + old.length <= (end < 0 ? s.length : end); i++) {
		if (!old.every((c, k) => s[i + k] === c)) continue;
		const before = s[i - 1];
		const after = s[i + old.length];
		if (before >= CHAR_0 && before < CHAR_0 + 10) continue;
		if (after >= CHAR_0 && after < CHAR_0 + 10) continue;
		const next = [...s.slice(0, i), ...digits(to), ...s.slice(i + old.length)].slice(
			0,
			DISPLAYED_LENGTH
		);
		write(DISPLAYED_STRING_BATTLE, Uint8Array.from(next));
		return DISPLAYED_STRING_BATTLE + i;
	}
	return -1;
}
