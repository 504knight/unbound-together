import { describe, expect, it } from 'vitest';
import { backupsToPrune, type BackupMeta } from './backups';

const b = (id: string, createdAt: number): BackupMeta => ({
	id,
	createdAt,
	reason: 'auto',
	sha1: id
});

describe('backupsToPrune', () => {
	it('keeps everything while under the limit', () => {
		expect(backupsToPrune([b('a', 1), b('b', 2)], 3)).toEqual([]);
	});

	it('removes the oldest backups beyond the limit', () => {
		const list = [b('new', 30), b('old', 10), b('mid', 20), b('oldest', 5)];
		expect(backupsToPrune(list, 2).sort()).toEqual(['old', 'oldest']);
	});

	it('never prunes manual backups', () => {
		const list = [b('a', 1), { ...b('m', 2), reason: 'manual' as const }, b('c', 3)];
		expect(backupsToPrune(list, 1)).toEqual(['a']);
	});
});
