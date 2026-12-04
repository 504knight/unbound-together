/**
 * The partner's walk cycle, run on the receiver from its own ROM (ADR 0004). Updates carry
 * the sender's frame at most 10 times a second, too coarse for 3–8-frame poses; the step
 * player knows exactly how far through a step the partner is, so the frame is picked here.
 * Only the player's on-foot table, as measured, is trusted; anything else returns null and
 * the overlay keeps the sender's own frame.
 */
import type { PartnerPose } from '../coop/step-player';
import type { Read } from './checks';
import { inRom, type SpriteRef } from './sprite-ref';
import { ANIM_GO_RUN, ANIM_GO_WALK, AVATAR_FLAG_DASH, AVATAR_FLAG_ON_FOOT } from './symbols';

const CMD_END = 0xffff;
const CMD_JUMP = 0xfffe;
const MAX_CMDS = 16;
const MAX_IMAGES = 64;

interface Cmd {
	image: number;
	frames: number;
	hFlip: boolean;
}

const u32 = (b: Uint8Array, o = 0) => new DataView(b.buffer, b.byteOffset).getUint32(o, true);

/** An animation's frame cmds up to its end or jump, or null if it can't be read safely. */
function readAnim(read: Read, anims: number, n: number): { cmds: Cmd[]; ends: number } | null {
	if (!inRom(anims + n * 4, 4)) return null;
	const at = u32(read(anims + n * 4, 4));
	if (at % 4 !== 0) return null;
	const cmds: Cmd[] = [];
	for (let k = 0; k <= MAX_CMDS; k++) {
		if (!inRom(at + k * 4, 4)) return null;
		const v = u32(read(at + k * 4, 4));
		const image = v & 0xffff;
		if (image === CMD_END || image === CMD_JUMP) return { cmds, ends: image };
		if (image >= MAX_IMAGES) return null;
		cmds.push({ image, frames: (v >>> 16) & 0x3f, hFlip: ((v >>> 22) & 1) === 1 });
	}
	return null;
}

const sum = (cmds: Cmd[]) => cmds.reduce((t, c) => t + c.frames, 0);

/** True if `anims` has the measured on-foot shape: face 0–3 one frame, walk and run loops. */
function isPlayerTable(read: Read, anims: number): boolean {
	for (let d = 0; d < 4; d++) {
		const f = readAnim(read, anims, d);
		const w = readAnim(read, anims, ANIM_GO_WALK + d);
		const r = readAnim(read, anims, ANIM_GO_RUN + d);
		if (f?.ends !== CMD_END || f.cmds.length !== 1) return false;
		if (w?.ends !== CMD_JUMP || w.cmds.length !== 4 || sum(w.cmds) !== 32) return false;
		if (r?.ends !== CMD_JUMP || r.cmds.length !== 4 || sum(r.cmds) !== 16) return false;
	}
	return true;
}

/** ROM never changes: one check per (ROM reader, table). */
const checked = new WeakMap<Read, Map<number, boolean>>();
function playerTable(read: Read, anims: number): boolean {
	let seen = checked.get(read);
	if (!seen) checked.set(read, (seen = new Map<number, boolean>()));
	let ok = seen.get(anims);
	if (ok === undefined) seen.set(anims, (ok = isPlayerTable(read, anims)));
	return ok;
}

/** The frame to draw for the partner now: ROM tiles and flip, or null to keep ref's own frame. */
export function walkFrame(
	read: Read,
	ref: SpriteRef,
	pose: PartnerPose
): { tiles: number; hFlip: boolean } | null {
	const dir = pose.facing - 1;
	if (dir < 0 || dir > 3 || !(pose.movement & AVATAR_FLAG_ON_FOOT)) return null;
	if (!inRom(ref.anims, 4) || !playerTable(read, ref.anims)) return null;
	let cmd: Cmd | undefined;
	if (pose.stepProgress === null) {
		cmd = readAnim(read, ref.anims, dir)?.cmds[0];
	} else {
		const running = (pose.movement & AVATAR_FLAG_DASH) !== 0;
		if (pose.stepFrames !== (running ? 8 : 16)) return null;
		const cmds = readAnim(read, ref.anims, (running ? ANIM_GO_RUN : ANIM_GO_WALK) + dir)?.cmds;
		// The first step after standing plays the loop's second half; then they alternate.
		const half = pose.stepParity === 0 ? 1 : 0;
		let at = (half + Math.min(pose.stepProgress, 0.999)) * pose.stepFrames;
		for (const c of cmds ?? []) {
			if (at < c.frames) {
				cmd = c;
				break;
			}
			at -= c.frames;
		}
	}
	if (!cmd) return null;
	const entry = ref.images + cmd.image * 8;
	if (!inRom(entry, 8)) return null;
	const e = read(entry, 8);
	const tiles = u32(e);
	const size = e[4] | (e[5] << 8);
	if (size !== (ref.width * ref.height) / 2 || tiles % 4 !== 0 || !inRom(tiles, size)) return null;
	return { tiles, hFlip: cmd.hFlip };
}
