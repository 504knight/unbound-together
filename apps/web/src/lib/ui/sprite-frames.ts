/**
 * Decoded partner sprite frames, cached by SpriteRef. The pixels are read from this player's
 * own ROM, the colours are the partner's (ADR 0003). A frame that can't be read or decoded is
 * cached as null (marker).
 */
import { decodeSprite, firstOpaqueRow } from '../game/sprite-decode';
import type { SpriteRef } from '../game/sprite-ref';

const MAX_FRAMES = 256;

export interface SpriteFrame {
	img: HTMLCanvasElement;
	/** First row with visible pixels: the name label sits just above it. */
	headTop: number;
}

export function spriteFrames(
	readRom: (address: number, length: number) => Uint8Array
): (ref: SpriteRef) => SpriteFrame | null {
	const frames = new Map<string, SpriteFrame | null>();
	const decode = (ref: SpriteRef): SpriteFrame | null => {
		try {
			const tiles = readRom(ref.tiles, (ref.width * ref.height) / 2);
			const px = decodeSprite(tiles, ref.colors, ref.width, ref.height, ref.hFlip);
			const img = document.createElement('canvas');
			img.width = ref.width;
			img.height = ref.height;
			img.getContext('2d')?.putImageData(new ImageData(px, ref.width, ref.height), 0, 0);
			return { img, headTop: firstOpaqueRow(px, ref.width, ref.height) };
		} catch {
			return null;
		}
	};
	return (ref) => {
		const colors = Array.from(ref.colors, (b) => b.toString(16).padStart(2, '0')).join('');
		const key = `${ref.tiles}:${colors}:${ref.width}:${ref.height}:${ref.hFlip}`;
		const hit = frames.get(key);
		if (hit !== undefined) return hit;
		const img = decode(ref);
		if (frames.size >= MAX_FRAMES) frames.clear();
		frames.set(key, img);
		return img;
	};
}
