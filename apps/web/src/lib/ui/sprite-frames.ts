/**
 * Decoded partner sprite frames, cached by SpriteRef. The pixels are read from this player's
 * own ROM (ADR 0003). A frame that can't be read or decoded is cached as null (marker).
 */
import { decodeSprite } from '../game/sprite-decode';
import type { SpriteRef } from '../game/sprite-ref';

const MAX_FRAMES = 256;

export function spriteFrames(
	readRom: (address: number, length: number) => Uint8Array
): (ref: SpriteRef) => HTMLCanvasElement | null {
	const frames = new Map<string, HTMLCanvasElement | null>();
	const decode = (ref: SpriteRef): HTMLCanvasElement | null => {
		try {
			const tiles = readRom(ref.tiles, (ref.width * ref.height) / 2);
			const palette = readRom(ref.palette, 32);
			const px = decodeSprite(tiles, palette, ref.width, ref.height, ref.hFlip);
			const img = document.createElement('canvas');
			img.width = ref.width;
			img.height = ref.height;
			img.getContext('2d')?.putImageData(new ImageData(px, ref.width, ref.height), 0, 0);
			return img;
		} catch {
			return null;
		}
	};
	return (ref) => {
		const key = `${ref.tiles}:${ref.palette}:${ref.width}:${ref.height}:${ref.hFlip}`;
		const hit = frames.get(key);
		if (hit !== undefined) return hit;
		const img = decode(ref);
		if (frames.size >= MAX_FRAMES) frames.clear();
		frames.set(key, img);
		return img;
	};
}
