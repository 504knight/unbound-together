/**
 * ADR 0006 writes 1-5, applied after every battle frame on both phones (identical memory, so
 * identical writes): bank 2's hand-over and command routing with the guest's replacement pick
 * (write 4, amendment 1; E9c), the guest's EXP by the guest's rules (writes 1-3; E7), and the
 * guest's name for the partner (write 5; E10). See docs/adr/0006-coop-battle-memory-writes.md.
 */
import type { Read, Write } from '../game/checks';
import { FLAG_BADGE, readFlag, readVar } from '../game/flags';
import { PARTY_MON_SIZE } from '../game/pokemon';
import {
	BATTLE_MON_SIZE,
	BATTLE_STRUCT_EXP,
	candidate,
	codeAnchor,
	EXP_RULES,
	EXP_STATE_TRACKER,
	GET_EXP
} from '../game/symbols';
import { routeBank2, routingStarted } from './bank2-router';
import { readBattleFrame } from './battle-frame';
import { expLoopAction } from './exp-loop';
import { guestExpGain, guestLevelCap, type GuestExpRules } from './guest-exp';
import { pickByte, replacementOptions, SWITCHOUT_INDEX, type GuestSlot } from './replacement';
import { UNBOUND_PARTNER_IDLE } from './tag-battle';
import { ownerOf, unpackKeys } from './turn-lockstep';

export interface BattleWritesConfig {
	read: Read;
	write: Write;
	rules: GuestExpRules;
	guestCount: number;
	/** Game-charset bytes of the guest's name for write 5, or null to skip it. */
	guestName: number[] | null;
	/** The name the host's save prints for the partner (partnerNames), or null. */
	partnerName: number[] | null;
}

export interface BattleWritesReport {
	/** A forced replacement is waiting for the guest's pick (show the guest's picker). */
	needsPick: boolean;
	/** The guest's options for that pick: slots 3-5. */
	pickOptions: number[];
}

const BANK2 = 2;
const CHOOSE_POKEMON = 0x16;
const PARTY_MUST_CHOOSE_MON = 1;
const le32b = (v: number) => Uint8Array.of(v, v >>> 8, v >>> 16, v >>> 24);
const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);

export function createBattleWrites(cfg: BattleWritesConfig): {
	afterFrame(frame: number, word: number): BattleWritesReport;
	/** What writes 1-3 did, one line per event (E7's log). */
	expLog: readonly string[];
} {
	const { read, write } = cfg;
	const exp = createExpWrites(read, write, cfg.rules, cfg.guestCount);
	const ctx = { partnerIdle: UNBOUND_PARTNER_IDLE, player: codeAnchor('PlayerBufferRunCommand') };
	const funcs2 = candidate('gBattlerControllerFuncs').address + BANK2 * 4;
	const party = candidate('gPlayerParty').address;
	let started = false;

	/** The guest's options for a forced replacement: its healthy slots 3-5 not already in. */
	const options = (active: number) => {
		const slots: GuestSlot[] = [3, 4, 5].map((slot) => {
			const m = read(party + slot * PARTY_MON_SIZE, PARTY_MON_SIZE);
			const species = u16(m, 0x20);
			return species ? { species, hp: u16(m, 0x56) } : null;
		});
		return replacementOptions(slots, active);
	};

	function route(word: number): BattleWritesReport {
		const fr = readBattleFrame(read);
		const buf = fr.bufferA(BANK2);
		started = routingStarted(started, buf[0]);
		if (!started) {
			// ADR 0001's hand-over, until bank 2's first action choice.
			if (fr.controller(BANK2) === ctx.partnerIdle && (fr.execBuffer & 0x4) === 0)
				write(funcs2, le32b(ctx.player));
			return { needsPick: false, pickOptions: [] };
		}
		const f = {
			controller: fr.controller(BANK2),
			pending: (fr.execBuffer & 0x4) !== 0,
			command: buf[0],
			caseId: buf[1],
			battleOver: fr.outcome !== 0
		};
		const isForced = f.command === CHOOSE_POKEMON && (f.caseId & 0x0f) === PARTY_MUST_CHOOSE_MON;
		const opts = isForced ? options(fr.partyIndex(BANK2)) : [];
		let pick: number | null = null;
		const wanted = unpackKeys(word).pick;
		// The pick rides only in a frame the guest owns; anything else is ignored and the request waits.
		if (isForced && wanted !== null && ownerOf(fr.execBuffer) === 'guest' && opts.includes(wanted))
			pick = pickByte(wanted, opts);
		const a = routeBank2(f, ctx, pick);
		if (a.switchoutIndex !== undefined)
			write(fr.battleStructPtr + SWITCHOUT_INDEX, Uint8Array.of(a.switchoutIndex));
		if (a.controller !== undefined) write(funcs2, le32b(a.controller));
		return { needsPick: a.needsPick === true, pickOptions: a.needsPick ? opts : [] };
	}

	return {
		expLog: exp.log,
		afterFrame(frame, word) {
			const report = route(word);
			exp.step(frame);
			if (cfg.guestName && cfg.partnerName)
				patchDisplayedName(read, write, cfg.partnerName, cfg.guestName);
			return report;
		}
	};
}

const BASE_EXP_BY_SPECIES = 0x08a7ad60;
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
		gameClear: readFlag(read, EXP_RULES.flagGameClear)
	};
}

/** ADR 0006 writes 1-3: the guest's Pokémon (slots 3-5) earn EXP by the guest's rules (E7). */
export function createExpWrites(
	read: Read,
	write: Write,
	rules: GuestExpRules,
	guestCount: number
) {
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

/**
 * ASCII letters, digits and spaces to the game's charset (E10), or null if the name has any
 * other character: write 5 is then skipped and the game shows its own partner name.
 */
export function encodeName(s: string): number[] | null {
	const out: number[] = [];
	for (const c of s) {
		if (c >= 'A' && c <= 'Z') out.push(0xbb + c.charCodeAt(0) - 65);
		else if (c >= 'a' && c <= 'z') out.push(0xd5 + c.charCodeAt(0) - 97);
		else if (c >= '0' && c <= '9') out.push(0xa1 + c.charCodeAt(0) - 48);
		else if (c === ' ') out.push(0x00);
		else return null;
	}
	return out;
}

const DISPLAYED = DISPLAYED_STRING_BATTLE;
const SAVE_BLOCK1_PTR = 0x3005008;
const RIVAL_NAME = 0x3a4c; // FireRed SaveBlock1.rivalName

const untilEos = (b: Uint8Array) => {
	const a = Array.from(b);
	const end = a.indexOf(EOS);
	return end < 0 ? a : a.slice(0, end);
};

/**
 * The name the game printed for the partner in the one battle seen: the host's rival name
 * ("Rival B"). Other partners may print another name.
 */
export function partnerNames(read: Read): number[][] {
	const sb1 = new DataView(read(SAVE_BLOCK1_PTR, 4).buffer).getUint32(0, true);
	return [untilEos(read(sb1 + RIVAL_NAME, 8))].filter((n) => n.length > 0);
}

const isLetter = (c: number | undefined) => c !== undefined && c >= 0xa1 && c <= 0xee;

/** Rewrites each whole-word copy of `from` in gDisplayedStringBattle; returns how many. */
export function patchDisplayedName(read: Read, write: Write, from: number[], to: number[]): number {
	if (!from.length) return 0;
	let s = Array.from(read(DISPLAYED, DISPLAYED_LENGTH));
	let count = 0;
	for (let i = 0; i + from.length <= s.length && s[i] !== EOS; i++) {
		if (!from.every((c, k) => s[i + k] === c)) continue;
		if (isLetter(s[i - 1]) || isLetter(s[i + from.length])) continue;
		s = [...s.slice(0, i), ...to, ...s.slice(i + from.length)].slice(0, DISPLAYED_LENGTH);
		i += to.length - 1;
		count++;
	}
	if (count) write(DISPLAYED, Uint8Array.from(s));
	return count;
}
