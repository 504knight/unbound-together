import { sha1Hex } from '../rom/intake';
import { backupsToPrune, type BackupMeta, type BackupReason } from './backups';

const DB_NAME = 'unbound-together';
const STORE = 'save-backups';
const KEEP_AUTO = 10;

let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
	dbPromise ??= new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, 1);
		req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'meta.id' });
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
	});
	return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
	return db().then(
		(d) =>
			new Promise((resolve, reject) => {
				const req = run(d.transaction(STORE, mode).objectStore(STORE));
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
			})
	);
}

interface Row {
	meta: BackupMeta;
	bytes: Uint8Array;
}

export async function listBackups(): Promise<BackupMeta[]> {
	const rows = await tx<Row[]>('readonly', (s) => s.getAll() as IDBRequest<Row[]>);
	return rows.map((r) => r.meta).sort((a, b) => b.createdAt - a.createdAt);
}

export async function readBackup(id: string): Promise<Uint8Array | null> {
	const row = await tx<Row | undefined>(
		'readonly',
		(s) => s.get(id) as IDBRequest<Row | undefined>
	);
	return row?.bytes ?? null;
}

/** Stores a copy of a save unless it is identical to the newest backup. Prunes old auto backups. */
export async function addBackup(bytes: Uint8Array, reason: BackupReason): Promise<void> {
	const sha1 = await sha1Hex(bytes);
	const existing = await listBackups();
	if (existing[0]?.sha1 === sha1 && reason === 'auto') return;
	const meta: BackupMeta = { id: crypto.randomUUID(), createdAt: Date.now(), reason, sha1 };
	await tx('readwrite', (s) => s.put({ meta, bytes: bytes.slice() } satisfies Row));
	for (const id of backupsToPrune([meta, ...existing], KEEP_AUTO)) {
		await tx('readwrite', (s) => s.delete(id));
	}
}

/** Asks the browser not to evict our data (best effort; iOS may still decline). */
export async function requestPersistentStorage(): Promise<boolean> {
	return (await navigator.storage?.persist?.()) ?? false;
}
