/**
 * @file test/unit/node-backup-failed-restore-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A restore that fails in its last step leaves the server as it was, its files too: a file
 *   a person removed after the backup is not put back into the node's file store by the next start.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-failed-restore-files.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

/** The node's bucket. */
const bucket = new Map<string, Buffer>();
vi.mock('../../src/services/file-store/file-store-resolver.js', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    storeTargetOf: async () => ({ store: {
        getRange: async (key: string, start: number, length: number) => bucket.get(key)?.subarray(start, start + length) ?? null,
        put: async (key: string, data: Buffer) => { bucket.set(key, data); },
    } }),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { createBackup } = await import('../../src/services/node-backup/create.js');
const { restoreFromFile } = await import('../../src/services/node-backup/restore.js');
const { returnFiles, waitingFiles } = await import('../../src/services/node-backup/files.js');
type AimeatConfig = import('../../src/config.js').AimeatConfig;

const dir = mkdtempSync(join(tmpdir(), 'aimeat-failed-restore-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a restore that fails in its last step', () => {
    it('leaves no file of the backup behind, and the next start puts none into the file store', async () => {
        const NODE = 'aimeat-bkp-unit-002';
        const config = {
            nodeId: NODE, storageProvider: 'sqlite', sqlitePath: join(dir, 'node.db'), dbUrl: null, backupDir: join(dir, 'backups'),
            nodeKeyPath: join(dir, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database',
        } as unknown as AimeatConfig;
        const st = await createStorage({ provider: 'sqlite', sqlitePath: config.sqlitePath });
        await st.createStorageFile({ key: 'letter.txt', ownerGaii: `alice@${NODE}`, visibility: 'private', mimeType: 'text/plain', size: 6, data: Buffer.from('secret'), tags: [], createdAt: '2026-12-01T00:00:00.000Z' } as never);
        await (st as unknown as { close?: () => unknown }).close?.();
        // The file's bytes are in the node's bucket, as with AIMEAT_FILE_STORE=s3.
        const db = new Database(config.sqlitePath);
        db.prepare("UPDATE storage_files SET blobRef = 'node:s3|files/letter' WHERE key = 'letter.txt'").run();
        bucket.set('files/letter', Buffer.from('secret'));
        const file = join(dir, 'one.aimeat-backup');
        const made = await createBackup(config, { path: file, envFile: null, env: { AIMEAT_BASE_URL: 'https://old.example' } });
        expect(made.summary.files).toBe(1);

        // Alice removes her file: the row and the bytes.
        db.prepare("DELETE FROM storage_files WHERE key = 'letter.txt'").run();
        db.close();
        bucket.delete('files/letter');

        // The settings cannot be written, so the restore fails and the database stays as it was.
        const blocked = join(dir, 'blocked');
        mkdirSync(dir, { recursive: true });
        writeFileSync(blocked, 'a file where a folder is needed');
        await expect(restoreFromFile(config, { path: file, envFile: null, writeEnvTo: join(blocked, '.env'), env: {}, say: () => { /* quiet */ } })).rejects.toThrow();
        const after = new Database(config.sqlitePath, { readonly: true });
        expect(after.prepare('SELECT count(*) AS n FROM storage_files').get()).toEqual({ n: 0 });
        after.close();

        const waiting = waitingFiles(config);
        await returnFiles({ storage: {} as never, config });   // the next start (server-bootstrap/service-init.ts)
        expect({ waiting, inTheBucket: [...bucket.keys()] }).toEqual({ waiting: 0, inTheBucket: [] });
    });
});
