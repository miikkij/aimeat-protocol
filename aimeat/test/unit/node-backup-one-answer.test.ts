/**
 * @file test/unit/node-backup-one-answer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The command line and the page give one answer about a backup (coherence review of
 *   services/node-backup, P2 to P4), on real files and a real SQLite database:
 *   a restore on the command line withdraws the restore that waits for the next start; the shortest
 *   password has one check; what is wrong with a file has one status and one code.
 * @structure a waiting restore · the shortest password · a file that cannot be used
 * @usage pnpm exec vitest run test/unit/node-backup-one-answer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

// The rule under test is not who may ask (test/e2e-node-backup.ts): every request is the operator's own.
vi.mock('../../src/auth/middleware.js', async original => ({
    ...await original<typeof import('../../src/auth/middleware.js')>(),
    requireAuth: () => (req: Request, _res: Response, next: NextFunction) => {
        (req as { auth?: unknown }).auth = { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'], scopes: ['*'], sessionId: 's' };
        next();
    },
    requireOperator: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));

const { adminBackupsRouter } = await import('../../src/routes/admin/backups.js');
const { backupFrom, backupHere, restoreHere } = await import('../../src/cli/node-backup.js');
const { createStorage } = await import('../../src/storage/storage-factory.js');
const { createBackup } = await import('../../src/services/node-backup/create.js');
const { runPendingRestore } = await import('../../src/services/node-backup/restore.js');
const { backupDir, readPending, writePending } = await import('../../src/services/node-backup/folder.js');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-one-answer-'));
const NODE = 'aimeat-one-answer-unit-001';
const SHORT = 'abc-123';
const SENTENCE = /Give a password of at least 8 characters/;
const servers: Server[] = [];
afterAll(() => { for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });

let said: string[] = [];
beforeEach(() => {
    said = [];
    for (const how of ['log', 'warn', 'error'] as const) vi.spyOn(console, how).mockImplementation((...a: unknown[]) => { said.push(a.join(' ')); });
});
afterEach(() => { vi.restoreAllMocks(); });

let n = 0;
function server(): AimeatConfig {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    return {
        nodeId: NODE, storageProvider: 'sqlite', sqlitePath: join(home, 'node.db'), dbUrl: null, backupDir: join(home, 'backups'),
        nodeKeyPath: join(home, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database', port: 1, baseUrl: 'http://localhost:1',
    } as unknown as AimeatConfig;
}
async function on<T>(c: AimeatConfig, fn: (st: Storage) => Promise<T>): Promise<T> {
    const st = await createStorage({ provider: 'sqlite', sqlitePath: c.sqlitePath });
    try { return await fn(st); } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
}
const at = '2026-12-01T00:00:00.000Z';
const note = (c: AimeatConfig, value: string) => on(c, st => st.setMemory({ key: 'ops.probe', ownerGaii: `alice@${NODE}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never));
const read = (c: AimeatConfig) => on(c, async st => (await st.getMemory(`alice@${NODE}`, 'ops.probe'))?.value);
const where = (c: AimeatConfig) => ({ envFile: null, writeEnvTo: join(c.backupDir, '..', '.env') });

async function listen(handler: Parameters<typeof createServer>[1]): Promise<string> {
    const s = createServer(handler as never);
    servers.push(s);
    await new Promise<void>(done => { s.listen(0, '127.0.0.1', done); });
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}
async function routes(c: AimeatConfig): Promise<(method: string, path: string, body?: unknown) => Promise<{ status: number; code?: string; message?: string; data?: any }>> {
    const app = express();
    app.use(express.json());
    app.use(adminBackupsRouter(c, {} as Storage));
    app.use((err: { status?: number }, _req: Request, res: Response, _next: NextFunction) => { res.status(err.status ?? 500).json({ error: { code: 'INTERNAL_ERROR', message: 'unhandled' } }); });
    const base = await listen(app as never);
    return async (method, path, body) => {
        const raw = body instanceof Uint8Array;
        const r = await fetch(`${base}/v1/admin/backups${path}`, {
            method, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
            ...(body === undefined ? {} : { body: raw ? body as never : JSON.stringify(body) }),
        });
        const text = await r.text();
        const json = text.startsWith('{') ? JSON.parse(text) : {};
        return { status: r.status, code: json.error?.code, message: json.error?.message, data: json.data };
    };
}

describe('a restore that waits for the next start', () => {
    /** Two backups, `first` and `second`, and a restore of the first asked for on the page. */
    async function waiting(c: AimeatConfig): Promise<{ first: string; second: string }> {
        const first = 'aimeat-x-2026-12-24-000000-aaaa.aimeat-backup';
        const second = join(dir, `second-${n}.aimeat-backup`);
        await note(c, 'the first');
        await createBackup(c, { path: join(backupDir(c), first), envFile: null, env: {} });
        await note(c, 'the second');
        await createBackup(c, { path: second, envFile: null, env: {} });
        await note(c, 'now');
        writePending(c, { id: first, key: null, asked_by: `alice@${NODE}`, asked_at: new Date().toISOString() });
        return { first, second };
    }

    it('is withdrawn by a later restore on the command line, which says so', async () => {
        const c = server();
        const { first, second } = await waiting(c);
        expect(await restoreHere(c, { file: second, ...where(c) })).toBe(0);
        expect(await runPendingRestore(c, where(c))).toBe(false);
        expect(await read(c)).toBe('the second');
        expect(said.filter(l => l.includes(first) && /withdrawn/.test(l))).toHaveLength(1);
    });

    it('stays when the restore on the command line does not happen', async () => {
        const c = server();
        const { first } = await waiting(c);
        const cut = join(dir, 'cut.aimeat-backup');
        const whole = readFileSync(join(backupDir(c), first));
        writeFileSync(cut, whole.subarray(0, whole.length - 200));
        expect(await restoreHere(c, { file: cut, ...where(c) })).toBe(1);
        expect(readPending(c)).toMatchObject({ id: first });
        expect(await runPendingRestore(c, where(c))).toBe(true);
        expect(await read(c)).toBe('the first');
    });

    it('is not spoken of when nothing waited', async () => {
        const c = server();
        await note(c, 'the first');
        const file = join(dir, 'alone.aimeat-backup');
        await createBackup(c, { path: file, envFile: null, env: {} });
        expect(await restoreHere(c, { file, ...where(c) })).toBe(0);
        expect(said.join('\n')).not.toMatch(/withdrawn/);
    });
});

describe('the shortest password of a backup', () => {
    it('is asked by the download, with the code and the words it had', async () => {
        const c = server();
        await note(c, 'x');
        const id = 'aimeat-x-2026-12-24-000000-aaaa.aimeat-backup';
        await createBackup(c, { path: join(backupDir(c), id), envFile: null, env: {} });
        const call = await routes(c);
        for (const password of [undefined, SHORT]) {
            expect(await call('POST', `/${id}/download`, { password })).toMatchObject({
                status: 400, code: 'PASSWORD_REQUIRED',
                message: 'The file holds every person\'s data and the keys that open it. Give a password of at least 8 characters; the restore asks for it.',
            });
        }
        expect((await call('POST', `/${id}/download`, { password: 'abcd-123' })).status).toBe(200);
    });

    it('is asked before a backup from another machine begins, so none is made in vain', async () => {
        const asked: string[] = [];
        const base = await listen((req, res) => { asked.push(`${req.method} ${req.url}`); res.statusCode = 500; res.end('{}'); });
        expect(await backupFrom({ baseUrl: base, token: 't', file: join(dir, 'never.aimeat-backup'), password: SHORT })).toBe(1);
        expect(asked).toEqual([]);
        expect(said.join('\n')).toMatch(SENTENCE);
        expect(said.join('\n')).not.toContain(SHORT);
    });

    it('a download the server refuses is told with the server\'s reason', async () => {
        const id = 'aimeat-x-2026-12-24-000000-aaaa.aimeat-backup';
        const base = await listen((req, res) => {
            const download = req.url!.endsWith('/download');
            res.statusCode = download ? 422 : 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify(download ? { ok: false, error: { code: 'DAMAGED', message: 'The words of the server.' } } : { ok: true, data: { id, running: null, last_problem: null } }));
        });
        const file = join(dir, 'refused.aimeat-backup');
        expect(await backupFrom({ baseUrl: base, token: 't', file, password: 'abcd-123' })).toBe(1);
        expect(said.join('\n')).toMatch(/HTTP 422 DAMAGED: The words of the server\./);
        expect(said.join('\n')).toContain(id);
        expect(existsSync(file)).toBe(false);
    });

    it('is a warning on the server\'s own command line: the file is made, and its password opens it', async () => {
        const c = server();
        await note(c, 'x');
        const file = join(dir, 'short.aimeat-backup');
        expect(await backupHere(c, { file, password: SHORT, envFile: null })).toBe(0);
        expect(said.join('\n')).toMatch(/at least 8 characters/);
        expect(said.join('\n')).not.toContain(SHORT);
        await note(c, 'later');
        expect(await restoreHere(c, { file, password: SHORT, ...where(c) })).toBe(0);
        expect(await read(c)).toBe('x');
    });

    it('is not spoken of for a password that is long enough, or for no password', async () => {
        const c = server();
        await note(c, 'x');
        expect(await backupHere(c, { file: join(dir, 'long.aimeat-backup'), password: 'abcd-123', envFile: null })).toBe(0);
        expect(await backupHere(c, { file: join(dir, 'none.aimeat-backup'), envFile: null })).toBe(0);
        expect(said.join('\n')).not.toMatch(/at least 8 characters/);
    });
});

describe('a backup file that cannot be used', () => {
    it('gets one status and one code from the download, the restore and the end of an upload', async () => {
        const c = server();
        await note(c, 'x');
        const whole = join(dir, 'whole.aimeat-backup');
        await createBackup(c, { path: whole, envFile: null, env: {} });
        const bytes = readFileSync(whole);
        const newer = Buffer.from(bytes.toString('latin1').replace(/"format":\d+/, '"format":999'), 'latin1');
        const call = await routes(c);
        const files: Array<[string, Buffer, number, string]> = [
            ['aimeat-x-2026-12-24-000000-aaaa.aimeat-backup', Buffer.from('not a backup at all, only words\n'), 422, 'NOT_A_BACKUP'],
            ['aimeat-x-2026-12-24-000000-bbbb.aimeat-backup', bytes.subarray(0, 60), 422, 'DAMAGED'],
            ['aimeat-x-2026-12-24-000000-cccc.aimeat-backup', newer, 409, 'NEWER_FORMAT'],
        ];
        for (const [id, content, status, code] of files) {
            writeFileSync(join(backupDir(c), id), content);
            expect(await call('POST', `/${id}/restore`, { confirm: NODE }), `restore ${code}`).toMatchObject({ status, code });
            const down = await call('POST', `/${id}/download`, { password: 'abcd-123' });
            expect(down, `download ${code}`).toMatchObject({ status, code });
            const up = (await call('POST', '/uploads')).data.upload_id;
            expect((await call('PUT', `/uploads/${up}?offset=0`, new Uint8Array(content))).status).toBe(200);
            expect(await call('POST', `/uploads/${up}/finish`), `finish ${code}`).toMatchObject({ status, code, message: down.message });
        }
        // Nothing of the three uploads joined the list, and the database is as it was.
        expect(readdirSync(backupDir(c)).filter(f => f.startsWith('uploaded-'))).toEqual([]);
        expect(await read(c)).toBe('x');
    });
});
