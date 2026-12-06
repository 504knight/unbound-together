/**
 * Memory-address CANDIDATES for Unbound 2.1.1.1, taken from CFRU's BPRE.ld.
 * None of these is trusted until docs/research/address-verification.md records
 * runtime and static evidence for it.
 */
export interface Candidate {
	name: string;
	address: number;
	size: number;
	source:
		| 'CFRU BPRE.ld'
		| 'CFRU include/global.fieldmap.h'
		| 'CFRU include/new/ram_locs_battle.h'
		| 'runtime search (ADR 0003)';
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
	c('gPlttBufferUnfaded', 0x20371f8, 0x400, 'runtime search (ADR 0003)'),
	c('gPlttBufferFaded', 0x20375f8, 0x400, 'runtime search (ADR 0003)'),
	c('gSpriteCoordOffsetX', 0x2021bc8, 2),
	c('gSpriteCoordOffsetY', 0x2021bca, 2),
	c('sScriptContext2Enabled', 0x3000f9c, 1),
	c('gTrainerBattleOpponent_A', 0x20386ae, 2, 'CFRU include/new/ram_locs_battle.h'),
	c('gBattleScripting', 0x2023fc4, 0x24),
	c('gBattleStruct', 0x2023fe8, 4),
	c('gBattleMoveDamage', 0x2023d50, 4),
	c('gSentPokesToOpponent', 0x2023f4e, 2)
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
export const OBJ_VRAM = 0x06010000;
/** Hardware OBJ palettes: the colours as shown, time-of-day tint and screen fades included. */
export const OBJ_PALETTE_RAM = 0x05000200;
/** OBJ palettes start 0x200 into a palette buffer (16 BG palettes come first). */
export const OBJ_PALETTE_OFFSET = 0x200;

/** gEventObjects[].movementActionId (ADR 0004). */
export const EVENT_OBJECT_MOVEMENT_ACTION = 0x1c;
/** gPlayerAvatar.tileTransitionState: 0 at rest (ADR 0004). */
export const AVATAR_TILE_TRANSITION = 0x03;
/** gPlayerAvatar.flags bit set while running. */
export const AVATAR_FLAG_DASH = 0x80;
/** gPlayerAvatar.flags bit set on foot (walking or running), clear on a bike or surfing. */
export const AVATAR_FLAG_ON_FOOT = 0x01;
/** Game frames per tile, by movementActionId: walk 16–19, run 61–64 (ADR 0004). */
export const STEP_FRAMES_BY_ACTION: Readonly<Record<number, number>> = {
	16: 16,
	17: 16,
	18: 16,
	19: 16,
	61: 8,
	62: 8,
	63: 8,
	64: 8
};
/** First go-animation (facing south) by step speed, for the player's sheet (ADR 0004). */
export const ANIM_GO_WALK = 4;
export const ANIM_GO_RUN = 20;

/**
 * CFRU's EXP award (src/exp.c `atk23_getexp`, ROM 0x089E1C4C in Unbound); see docs/research/guest-exp.md.
 * Offsets into gBattleScripting and into the struct gBattleStruct points to.
 */
export const EXP_STATE_TRACKER = 0x1c;
export const BATTLE_STRUCT_EXP = {
	expGetterMonId: 0x10,
	/** 0 = battle participants pass, 1 = Exp. Share pass. */
	expValue: 0x50,
	sentInPokes: 0x53,
	expGetterBank: 0x8f,
	givenExpMons: 0xdf
} as const;
export const GET_EXP = {
	start: 0,
	checkCurrentMonDeserving: 1,
	calculation: 2,
	distribute: 3,
	setStats: 4,
	levelUp: 5,
	prepareLoop: 6,
	end: 7
} as const;
/** Unbound's own flags and vars read by the EXP award and the level cap (ROM, verified on the owner's save). */
export const EXP_RULES = {
	flagExpShare: 0x9f2,
	flagHardLevelCap: 0x16e0,
	flagGameClear: 0x82c,
	varDifficulty: 0x50df,
	varLuckyEggLevel: 0x50f6
} as const;
