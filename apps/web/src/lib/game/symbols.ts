/**
 * Memory-address CANDIDATES for Unbound 2.1.1.1, taken from CFRU's BPRE.ld.
 * None of these is trusted until docs/research/address-verification.md records
 * runtime and static evidence for it.
 */
export interface Candidate {
	name: string;
	address: number;
	size: number;
	source: 'CFRU BPRE.ld' | 'CFRU include/global.fieldmap.h' | 'runtime search (ADR 0003)';
}

const c = (
	name: string,
	address: number,
	size: number,
	source: Candidate['source'] = 'CFRU BPRE.ld'
): Candidate => ({
	name,
	address,
	size,
	source
});

export const CANDIDATES = [
	c('gPlayerPartyCount', 0x2024029, 1),
	c('gPlayerParty', 0x2024284, 600),
	c('gEnemyParty', 0x202402c, 600),
	c('gSaveBlock1', 0x3005008, 4),
	c('gSaveBlock2', 0x300500c, 4),
	c('gMain', 0x30030f0, 0x40),
	c('gBattleTypeFlags', 0x2022b4c, 4),
	c('gBattleOutcome', 0x2023e8a, 1),
	c('gActiveBattler', 0x2023bc4, 1),
	c('gBattleExecBuffer', 0x2023bc8, 4),
	c('gBattlersCount', 0x2023bcc, 1),
	c('gBattlerPartyIndexes', 0x2023bce, 8),
	c('gBattleMons', 0x2023be4, 4 * 0x58),
	c('gBattleMainFunc', 0x3004f84, 4),
	c('gLeveledUpInBattle', 0x3004fd4, 1),
	c('gBattlerControllerFuncs', 0x3004fe0, 16),
	c('gPlayerAvatar', 0x2037078, 0x24, 'CFRU include/global.fieldmap.h'),
	c('gEventObjects', 0x2036e38, 16 * 0x24),
	c('gSprites', 0x202063c, 64 * 0x44),
	c('gObjectEventPalettes', 0x8eb9e9c, 255 * 8, 'runtime search (ADR 0003)'),
	c('gSpriteCoordOffsetX', 0x2021bc8, 2),
	c('gSpriteCoordOffsetY', 0x2021bca, 2),
	c('sScriptContext2Enabled', 0x3000f9c, 1)
] as const satisfies readonly Candidate[];

export type CandidateName = (typeof CANDIDATES)[number]['name'];

export function candidate(name: CandidateName): Candidate {
	const found = CANDIDATES.find((x) => x.name === name);
	if (!found) throw new Error(`Unknown candidate ${name}`);
	return found;
}

/** Vanilla FireRed functions (Thumb, bit 0 set) that Unbound is expected to keep in place. */
export interface CodeAnchor {
	name: string;
	address: number;
	source: 'CFRU BPRE.ld';
}

const a = (name: string, address: number): CodeAnchor => ({
	name,
	address,
	source: 'CFRU BPRE.ld'
});

export const CODE_ANCHORS = [
	a('BattleMainCB2', 0x08011101),
	a('SetControllerToPlayer', 0x0802e315),
	a('PlayerBufferRunCommand', 0x0802e3b5),
	a('CB2_Overworld', 0x080565b5)
] as const satisfies readonly CodeAnchor[];

export type CodeAnchorName = (typeof CODE_ANCHORS)[number]['name'];

export function codeAnchor(name: CodeAnchorName): number {
	const found = CODE_ANCHORS.find((x) => x.name === name);
	if (!found) throw new Error(`Unknown code anchor ${name}`);
	return found.address;
}

/** struct BattlePokemon (CFRU include/battle.h): species is the first u16. */
export const BATTLE_MON_SIZE = 0x58;
/** sizeof(struct EventObject) (CFRU include/global.fieldmap.h). */
export const EVENT_OBJECT_SIZE = 0x24;

/** sizeof(struct Sprite) (CFRU include/sprite.h). Fields used: see ADR 0003. */
export const SPRITE_SIZE = 0x44;
/** Object-event palette table entries (ADR 0003): {u32 data, u16 tag, u16 pad}. */
export const OBJECT_EVENT_PALETTE_COUNT = 255;
export const OBJ_VRAM = 0x06010000;
export const OBJ_PALETTE_RAM = 0x05000200;
