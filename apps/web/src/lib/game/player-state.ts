/**
 * The local player's overworld position, read from memory each frame for presence.
 * Offsets are CFRU's (include/global.h, include/global.fieldmap.h); see
 * docs/research/address-verification.md for the runtime evidence.
 */
import type { Read } from './checks';
import type { SpriteRef } from './sprite-ref';
import { candidate, EVENT_OBJECT_SIZE } from './symbols';

export interface PlayerState {
	mapGroup: number;
	mapNum: number;
	/** Map tile coordinates (currentCoords; includes the 7-tile map border offset). */
	x: number;
	y: number;
	/** DIR_* code: 1 south, 2 north, 3 west, 4 east. */
	facing: number;
	/** gPlayerAvatar.flags: on foot, bikes, surfing… */
	movement: number;
	/** The current overworld sprite as ROM addresses (ADR 0003), when it could be checked. */
	sprite?: SpriteRef;
}

const EWRAM_START = 0x02000000;
const EWRAM_END = 0x02040000;
const MAX_EVENT_OBJECTS = 16;

export function readPlayerState(read: Read): PlayerState | null {
	const ptr = new DataView(read(candidate('gSaveBlock1').address, 4).buffer).getUint32(0, true);
	if (ptr < EWRAM_START || ptr >= EWRAM_END) return null;
	const [mapGroup, mapNum] = read(ptr + 4, 2);
	const avatar = read(candidate('gPlayerAvatar').address, 6);
	const id = avatar[5];
	if (id >= MAX_EVENT_OBJECTS) return null;
	const obj = read(candidate('gEventObjects').address + id * EVENT_OBJECT_SIZE, EVENT_OBJECT_SIZE);
	const view = new DataView(obj.buffer, obj.byteOffset, obj.byteLength);
	return {
		mapGroup,
		mapNum,
		x: view.getInt16(0x10, true),
		y: view.getInt16(0x12, true),
		facing: obj[0x18] & 0xf,
		movement: avatar[0]
	};
}

/** Same map, tile, facing and movement; ignores the sprite. Drives interpolation. */
export function samePlace(a: PlayerState | null, b: PlayerState | null): boolean {
	if (a === null || b === null) return a === b;
	return (
		a.mapGroup === b.mapGroup &&
		a.mapNum === b.mapNum &&
		a.x === b.x &&
		a.y === b.y &&
		a.facing === b.facing &&
		a.movement === b.movement
	);
}

/** samePlace and the same sprite: decides whether to publish. */
export function samePlayerState(a: PlayerState | null, b: PlayerState | null): boolean {
	return samePlace(a, b) && (a === null || sameSprite(a.sprite, b!.sprite));
}

function sameSprite(a: SpriteRef | undefined, b: SpriteRef | undefined): boolean {
	if (!a || !b) return a === b;
	return (
		a.tiles === b.tiles &&
		a.colors.length === b.colors.length &&
		a.colors.every((v, i) => v === b.colors[i]) &&
		a.width === b.width &&
		a.height === b.height &&
		a.hFlip === b.hFlip
	);
}
