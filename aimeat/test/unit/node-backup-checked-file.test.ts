/**
 * @file test/unit/node-backup-checked-file.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The file a restore puts back is the one that was checked, and an uploaded backup never
 *   takes another one's place (services/node-backup/desk.ts, restore.ts, folder.ts). F-38777dba4b.
 *
 *   Attack: the operator confirms a restore of the server's own backup, and before the restart another
 *   file stands under that name; the start refuses it and the page says why. Two uploads that draw the
 *   same name both stay.
 *   Usage: the file that was checked goes back, and so does one asked for by the version before, whose
 *   note holds no digest.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-checked-file.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AimeatConfig } from '../../src/config.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

/** The two random bytes of a backup's name, in the order they are drawn. */
const drawn = vi.hoisted(() => [] as string[]);
vi.mock('node:crypto', async (original) => {
    const real = await original<typeof import('node:crypto')>();
    return { ...real, randomBytes: (size: number) => (size === 2 && drawn.length ? Buffer.from(drawn.shift()!, 'hex') : real.randomBytes(size)) };
});

const { createBackup } = await import('../../src/services/node-backup/create.js');
const { runPendingRestore } = await import('../../src/services/node-backup/restore.js');
const { askRestore, backupsView } = await import('../../src/services/node-backup/desk.js');
const { addUploadPart, backupDir, finishUpload, listBackups, readPending, readRestoreNote, startUpload, writePending } = await import('../../src/services/node-backup/folder.js');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-checked-file-'));
const NODE = 'aimeat-checked-unit-001';
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

let n = 0;
function server(): AimeatConfig {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    return { nodeId: NODE, storageProvider: 'sqlite', sqlitePath: join(home, 'node.db'), dbUrl: null, backupDir: join(home, 'backups'), nodeKeyPath: join(home, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database' } as unknown as AimeatConfig;
}
async function on<T>(c: AimeatConfig, fn: (st: Storage) => Promise<T>): Promise<T> {
    const st = await createStorage({ provider: 'sqlite', sqlitePath: c.sqlitePath });
    try { return await fn(st); } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
}
const note = (c: AimeatConfig, value: string) => on(c, st => st.setMemory({ key: 'ops.probe', ownerGaii: `alice@${NODE}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' } as never));
const read = (c: AimeatConfig) => on(c, async st => (await st.getMemory(`alice@${NODE}`, 'ops.probe'))?.value);
const where = (c: AimeatConfig) => ({ envFile: null, writeEnvTo: join(c.backupDir, '..', '.env') });

/** A server with a backup of its own, asked to put it back, and stopped before it did. */
async function asked(c: AimeatConfig, id: string): Promise<void> {
    await note(c, 'at the backup');
    await createBackup(c, { path: join(backupDir(c), id), envFile: null, env: {} });
    await note(c, 'now');
    expect(await askRestore(c, { id, confirm: NODE, from_this_machine: false, asked_by: `alice@${NODE}` }, () => {})).toMatchObject({ ok: true });
    await vi.waitFor(async () => { expect((await backupsView(c)).running).toBeNull(); expect(readPending(c)).not.toBeNull(); }, { timeout: 60_000, interval: 50 });
}

describe('a restore that waits for the restart', () => {
    it('refuses another file under the name of the one that was checked, and the data stays', async () => {
        const id = 'aimeat-x-2026-12-24-000000-aaaa.aimeat-backup';
        const c = server();
        await asked(c, id);
        const elsewhere = server();
        await note(elsewhere, 'of somebody else');
        const theirs = join(dir, 'theirs.aimeat-backup');
        await createBackup(elsewhere, { path: theirs, envFile: null, env: {} });
        copyFileSync(theirs, join(backupDir(c), id));
        expect(await runPendingRestore(c, where(c))).toBe(false);
        expect(await read(c)).toBe('now');
        const said = readRestoreNote(c);
        expect(said).toMatchObject({ ok: false, backup: { id } });
        expect(said?.problem).toMatch(/not the one that was checked/);
        expect(await runPendingRestore(c, where(c))).toBe(false);
    });

    it('puts back the file that was checked', async () => {
        const c = server();
        await asked(c, 'aimeat-x-2026-12-24-000000-bbbb.aimeat-backup');
        expect(await runPendingRestore(c, where(c))).toBe(true);
        expect(await read(c)).toBe('at the backup');
        expect(readRestoreNote(c)).toMatchObject({ ok: true, problem: null });
    });

    it('that the version before asked for has no digest and is done as before', async () => {
        const c = server();
        const id = 'aimeat-x-2026-12-24-000000-cccc.aimeat-backup';
        await note(c, 'at the backup');
        await createBackup(c, { path: join(backupDir(c), id), envFile: null, env: {} });
        await note(c, 'now');
        writePending(c, { id, key: null, asked_by: `alice@${NODE}`, asked_at: new Date().toISOString() });
        expect(await runPendingRestore(c, where(c))).toBe(true);
        expect(await read(c)).toBe('at the backup');
    });
});

describe('a backup that is brought here', () => {
    it('gets a name no other file has', async () => {
        const c = server();
        await note(c, 'x');
        const made = join(dir, 'to-bring.aimeat-backup');
        await createBackup(c, { path: made, envFile: null, env: {} });
        const bytes = readFileSync(made);
        const bring = async () => {
            const up = startUpload(c);
            await addUploadPart(c, up, 0, bytes);
            return (await finishUpload(c, up))!;
        };
        drawn.push('0a0a', '0a0a', '0b0b');
        const first = await bring();
        const second = await bring();
        expect(first).toMatch(/-0a0a\.aimeat-backup$/);
        expect(second).toMatch(/-0b0b\.aimeat-backup$/);
        for (const id of [first, second]) expect(readFileSync(join(backupDir(c), id)).equals(bytes)).toBe(true);
        expect((await listBackups(c)).map(b => b.id).sort()).toEqual([first, second].sort());
    });
});
