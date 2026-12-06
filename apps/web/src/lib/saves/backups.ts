export type BackupReason = 'auto' | 'manual' | 'before-import' | 'before-recipe' | 'before-battle';

export interface BackupMeta {
	id: string;
	createdAt: number;
	reason: BackupReason;
	sha1: string;
}

/** IDs of non-manual backups to delete so at most `keep` of them remain (newest kept). */
export function backupsToPrune(backups: BackupMeta[], keep: number): string[] {
	return backups
		.filter((b) => b.reason !== 'manual')
		.sort((a, b) => b.createdAt - a.createdAt)
		.slice(keep)
		.map((b) => b.id);
}
