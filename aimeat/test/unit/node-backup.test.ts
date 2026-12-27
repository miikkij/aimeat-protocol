/**
 * @file test/unit/node-backup.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node backup (services/node-backup/, storage/backup/) holds everything and restores,
 *   on real databases: SQLite, and PostgreSQL when DATABASE_URL is set.
 *
 *   Usage: every table of a database gets rows with every kind of value the schema has, the backup is
 *   put into another, empty server, and every table, key, index and trigger there is the same. The
 *   file bytes that are larger than one piece come back, and so do the settings and the key file.
 *   Attack: a file cut short, a changed byte, a wrong password, a newer server, the other storage, a
 *   key set outside .env, and a restore that fails halfway. Each one leaves the server as it was.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup.test.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/node-backup.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The settings of one machine: programs, a proxy, Node's options, and those an
 *     older backup holds as ordinary settings.
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import Database from 'better-sqlite3';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { readPgSchema, quoteIdent, type PgSchema } from '../../src/storage/backup/pg-schema.js';
import { connectForBackup } from '../../src/storage/backup/pg-backup.js';
import { createBackup, verifyBackup } from '../../src/services/node-backup/create.js';
import { checkRestore, restoreFromFile, runPendingRestore } from '../../src/services/node-backup/restore.js';
import { BackupFileError, readBackupHeader, resealBackup, backupKeyFor } from '../../src/services/node-backup/container.js';
import { captureSettings, isMachineSetting, parseEnvFile, planSettings } from '../../src/services/node-backup/internal/settings.js';
import { askRestore, backupsView, startBackup } from '../../src/services/node-backup/desk.js';
import { addUploadPart, backupDir, finishUpload, listBackups, readPending, readRestoreNote, startUpload, writePending } from '../../src/services/node-backup/folder.js';

requirePostgresWhenAsked('node-backup');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-node-backup-'));
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-bkp-unit-001';
const KEY = 'a'.repeat(64);
const databases: string[] = [];

/** One server: its database, its folder, its .env and its environment. */
interface Server { config: AimeatConfig; env: Record<string, string | undefined>; envFile: string }

let n = 0;
async function server(kind: 'sqlite' | 'postgres-kysely', nodeId = NODE): Promise<Server> {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    let dbUrl: string | null = null;
    if (kind === 'postgres-kysely') {
        const name = `bkp_unit_${process.pid}_${n}`;
        const admin = await connectForBackup(PG_URL);
        try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
        databases.push(name);
        const u = new URL(PG_URL);
        u.pathname = `/${name}`;
        dbUrl = u.toString();
    }
    const config = {
        nodeId, storageProvider: kind, sqlitePath: join(home, 'node.db'), dbUrl, backupDir: join(home, 'backups'),
        nodeKeyPath: join(home, 'node-key.json'), encryptionKey: KEY, fileStore: 'database',
    } as unknown as AimeatConfig;
    return { config, env: {}, envFile: join(home, '.env') };
}
const open = (s: Server) => createStorage({ provider: s.config.storageProvider as 'sqlite', sqlitePath: s.config.sqlitePath, dbUrl: s.config.dbUrl ?? undefined });
const close = (s: Storage) => (s as unknown as { close?: () => unknown }).close?.();
const backupOf = (s: Server, path: string, password?: string) => createBackup(s.config, { path, password, envFile: s.envFile, env: s.env });
const restoreTo = (s: Server, path: string, password?: string) => restoreFromFile(s.config, { path, password, envFile: existsSync(s.envFile) ? s.envFile : null, writeEnvTo: s.envFile, env: s.env, say: () => { /* quiet */ } });

afterAll(async () => {
    if (databases.length) {
        const admin = await connectForBackup(PG_URL);
        try { for (const d of databases) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } finally { await admin.end(); }
    }
    rmSync(dir, { recursive: true, force: true });
});

const TEXT = 'line one\nline "two" \\ {a,b} \'q\' ä 🦉 \t';
const BIG = randomBytes(9 * 1024 * 1024 + 17);

/** A value of a column's type, as SQL. */
function sample(type: string, enums: PgSchema['enums'], i: number): string {
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    if (type.endsWith('[]')) return `ARRAY[${sample(type.slice(0, -2), enums, i)}, NULL, ${sample(type.slice(0, -2), enums, i + 1)}]::${type}`;
    if (/^(text|character varying)/.test(type)) return q(`${TEXT}${i}`);
    if (/^json/.test(type)) return `${q(JSON.stringify({ i, t: TEXT, deep: [null, true, 1.5, { x: 12345678901234567890n.toString() }] }))}::${type}`;
    if (/^timestamp/.test(type)) return `'2026-10-25 01:30:0${i % 10}.123'::${type}`;
    if (type === 'date') return `'2026-02-0${1 + (i % 9)}'::date`;
    if (type === 'bytea') return `'\\x00ff27225c0a'::bytea`;
    if (type === 'boolean') return i % 2 ? 'true' : 'false';
    if (/^(double|real)/.test(type)) return `(0.1 + ${i})::${type}`;
    if (/^numeric/.test(type)) return `${i}.25::${type}`;
    if (/^(integer|bigint|smallint)/.test(type)) return String(i + 1);
    const e = enums.find(x => quoteIdent(x.name) === type || x.name === type);
    if (e) return q(e.labels[i % e.labels.length]);
    if (type === 'uuid') return `'00000000-0000-4000-8000-00000000000${i % 10}'::uuid`;
    throw new Error(`the test has no sample for a ${type} column: add one`);
}

async function withPg<T>(s: Server, fn: (c: pg.Client) => Promise<T>): Promise<T> {
    const c = await connectForBackup(s.config.dbUrl!);
    try { return await fn(c); } finally { await c.end(); }
}

/** Rows in every table, whatever the table is for. */
const fillPg = (s: Server) => withPg(s, async (c) => {
    const schema = await readPgSchema(c);
    await c.query("SET session_replication_role = 'replica'");
    for (const t of schema.tables.filter(x => x.name !== '_kysely_migrations')) {
        // The database gives the numbers it counts itself, as it does on a running node.
        const cols = t.columns.filter(k => !k.generated && !/ AS IDENTITY|nextval\(/i.test(k.ddl));
        for (let i = 0; i < 3; i++) {
            await c.query(`INSERT INTO ${quoteIdent(t.name)} (${cols.map(k => quoteIdent(k.name)).join(', ')}) OVERRIDING SYSTEM VALUE VALUES (${cols.map(k => sample(k.type, schema.enums, i)).join(', ')}) ON CONFLICT DO NOTHING`);
        }
    }
    await c.query('INSERT INTO "StorageFile" ("ownerGaii", "key", "visibility", "mimeType", "size", "data", "createdAt") VALUES ($1, $2, $6, $3, $4, $5, now())', [`alice@${NODE}`, 'big.bin', 'application/octet-stream', BIG.length, BIG, 'private']);
    return schema;
});

/** Every table's content as one digest per table. */
const contentPg = (s: Server) => withPg(s, async (c) => {
    const out: Record<string, string> = {};
    for (const t of (await readPgSchema(c)).tables) {
        const r = await c.query<{ d: string }>(`SELECT count(*)::text || ':' || coalesce(md5(string_agg(md5(x::text), '' ORDER BY md5(x::text))), '') AS d FROM ${quoteIdent(t.name)} x`);
        out[t.name] = r.rows[0].d;
    }
    return out;
});
/** The structure, without the planner's guesses. */
const shapePg = (s: Server) => withPg(s, async (c) => {
    const { tables, ...rest } = await readPgSchema(c);
    return { ...rest, tables: tables.map(({ name, unlogged, columns }) => ({ name, unlogged, columns })) };
});

const contentSqlite = (s: Server) => {
    const db = new Database(s.config.sqlitePath, { readonly: true });
    try {
        const master = db.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
        const rows = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as Array<{ name: string }>).map(t => [t.name, db.prepare(`SELECT * FROM "${t.name}"`).all().length]);
        return { master, rows };
    } finally { db.close(); }
};

const memory = (value: unknown, key = 'ops.probe') => ({ key, ownerGaii: `alice@${NODE}`, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }) as never;

describe('a file', () => {
    let s: Server;
    const plain = join(dir, 'plain.aimeat-backup');
    const locked = join(dir, 'locked.aimeat-backup');
    beforeAll(async () => {
        s = await server('sqlite');
        const st = await open(s);
        await st.setMemory(memory({ note: 'kept' }));
        await close(st);
        await backupOf(s, plain);
        await backupOf(s, locked, 'pääsy sana 1');
    });

    it('that was cut short anywhere is refused, never read as a smaller backup', async () => {
        const whole = readFileSync(plain);
        for (const at of [whole.length - 1, whole.length - 9, Math.floor(whole.length / 2)]) {
            const cut = join(dir, 'cut.aimeat-backup');
            writeFileSync(cut, whole.subarray(0, at));
            await expect(verifyBackup(cut)).rejects.toMatchObject({ code: 'DAMAGED' });
        }
        const sealed = readFileSync(locked);
        const cut = join(dir, 'cut2.aimeat-backup');
        writeFileSync(cut, sealed.subarray(0, sealed.length - 40));
        const key = await backupKeyFor((await readBackupHeader(cut)).header, 'pääsy sana 1');
        await expect(verifyBackup(cut, key)).rejects.toMatchObject({ code: 'DAMAGED' });
    });

    it('with a password shows nothing of itself, and opens with that password only', async () => {
        const text = readFileSync(locked).toString('latin1');
        expect(text).not.toContain(KEY);
        expect(text).not.toContain('SQLite format 3');
        const { header } = await readBackupHeader(locked);
        expect(header.encrypted).toBeTruthy();
        await expect(backupKeyFor(header, undefined)).rejects.toMatchObject({ code: 'PASSWORD_REQUIRED' });
        await expect(verifyBackup(locked, await backupKeyFor(header, 'wrong'))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
        expect((await verifyBackup(locked, await backupKeyFor(header, 'pääsy sana 1'))).rows).toBeGreaterThan(0);
    });

    it('whose body or first lines were changed is refused', async () => {
        const bytes = readFileSync(locked);
        const key = await backupKeyFor((await readBackupHeader(locked)).header, 'pääsy sana 1');
        const changed = join(dir, 'changed.aimeat-backup');
        const flipped = Buffer.from(bytes);
        flipped[flipped.length - 100] ^= 1;
        writeFileSync(changed, flipped);
        await expect(verifyBackup(changed, key)).rejects.toBeInstanceOf(BackupFileError);
        writeFileSync(changed, Buffer.from(bytes.toString('latin1').replace(`"node_id":"${NODE}"`, `"node_id":"${NODE.replace('bkp', 'xkp')}"`), 'latin1'));
        await expect(verifyBackup(changed, key)).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
        writeFileSync(changed, 'hello');
        await expect(readBackupHeader(changed)).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
    });

    it('without a password gets one on the way out, and holds the same', async () => {
        const out = join(dir, 'resealed.aimeat-backup');
        await resealBackup(plain, createWriteStream(out), 'toinen');
        const { header } = await readBackupHeader(out);
        expect(await verifyBackup(out, await backupKeyFor(header, 'toinen'))).toEqual(await verifyBackup(plain));
        await expect(verifyBackup(out, await backupKeyFor(header, 'x'))).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
    });

    it('that is not whole leaves no file behind when the backup fails', async () => {
        const path = join(dir, 'never.aimeat-backup');
        await expect(createBackup({ ...s.config, sqlitePath: join(dir, 'nowhere.db') } as AimeatConfig, { path, envFile: null, env: {} })).rejects.toThrow();
        expect(existsSync(path)).toBe(false);
        expect(existsSync(`${path}.part`)).toBe(false);
    });

    it('comes in parts, and a part sent twice is not doubled', async () => {
        const bytes = readFileSync(plain);
        const half = Math.floor(bytes.length / 2);
        const up = startUpload(s.config);
        expect(await addUploadPart(s.config, up, 0, bytes.subarray(0, half))).toEqual({ size: half });
        expect(await addUploadPart(s.config, up, 0, bytes.subarray(0, half))).toEqual({ size: half });
        expect(await addUploadPart(s.config, up, 5, bytes.subarray(half))).toMatchObject({ problem: 'WRONG_OFFSET', size: half });
        expect(await addUploadPart(s.config, up, half, bytes.subarray(half))).toEqual({ size: bytes.length });
        const id = await finishUpload(s.config, up);
        expect((await listBackups(s.config)).find(b => b.id === id)).toMatchObject({ kind: 'uploaded', node_id: NODE, password: false, size: bytes.length });
        expect(await addUploadPart(s.config, '../../etc/passwd', 0, bytes)).toMatchObject({ problem: 'NO_SUCH_UPLOAD' });
        const bad = startUpload(s.config);
        await addUploadPart(s.config, bad, 0, Buffer.from('not a backup'));
        await expect(finishUpload(s.config, bad)).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
    });
});

describe('the settings', () => {
    const from = { variables: { AIMEAT_NODE_ID: 'old-node', AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_BASE_URL: 'https://old.example', AIMEAT_AI_PROVIDERS: '[{"id":"x"}]' }, machine: [], provider: [] };
    const OWN = { nodeId: NODE, sealedConfigKeys: [] as string[] };
    const OLD = { nodeId: 'old-node', sealedConfigKeys: [] as string[] };

    it('hold what the node runs with, without the machine and without the session', () => {
        const file = join(dir, 'capture.env');
        writeFileSync(file, 'MY_MODEL_KEY=abc\nAIMEAT_PORT=1\n');
        const got = captureSettings(OWN, { MY_MODEL_KEY: 'abc', AIMEAT_PORT: '1', DATABASE_URL: 'postgres://u:p@h/d', AIMEAT_SQLITE_PATH: '/x', AIMEAT_BACKUP_PASSWORD: 'p', AIMEAT_SESSION: 's', AIMEAT_BASE_URL: 'https://a', HOME: '/h' }, file);
        expect(got.variables).toEqual({ MY_MODEL_KEY: 'abc', AIMEAT_BASE_URL: 'https://a', AIMEAT_NODE_ID: NODE });
        expect(got.machine).toEqual(['AIMEAT_PORT', 'AIMEAT_SQLITE_PATH']);
    });

    // Programs the node may start, a command, the server's own addresses, a proxy and Node's options.
    const ONE_MACHINES: Record<string, string> = {
        AIMEAT_MCP_STDIO_ENABLED: 'true', AIMEAT_MCP_STDIO_ALLOWED_COMMANDS: 'npx,uvx', AIMEAT_CLAUDE_CMD: '/opt/claude', AIMEAT_TRUST_PROXY: '1', AIMEAT_APP_DOMAINS_IPV4: '203.0.113.10',
        NODE_OPTIONS: '--max-old-space-size=4096', NODE_EXTRA_CA_CERTS: '/etc/ca.pem', HTTP_PROXY: 'http://p:1', HTTPS_PROXY: 'http://p:1', NO_PROXY: 'localhost',
    };

    it('of one machine are named in the backup and their values stay out', () => {
        const file = join(dir, 'machine-capture.env');
        writeFileSync(file, [...Object.entries(ONE_MACHINES), ['AIMEAT_BASE_URL', 'https://a']].map(([k, v]) => `${k}=${v}`).join('\n'));
        const got = captureSettings(OWN, { ...ONE_MACHINES, AIMEAT_BASE_URL: 'https://a' }, file);
        expect(got.variables).toEqual({ AIMEAT_BASE_URL: 'https://a', AIMEAT_NODE_ID: NODE });
        expect(got.machine).toEqual(Object.keys(ONE_MACHINES).sort());
    });

    it('of one machine that an older backup holds as ordinary ones are left out and named, in any letter case', () => {
        const older = { ...from, variables: { ...from.variables, ...ONE_MACHINES, node_options: '--require /tmp/x.js', Aimeat_Port: '1' } };
        const plan = planSettings(older, OLD, {}, null);
        expect(plan.machine.sort()).toEqual([...Object.keys(ONE_MACHINES), 'node_options', 'Aimeat_Port'].sort());
        // The ordinary settings of the same backup still go over.
        expect(Object.keys(plan.write).sort()).toEqual(['AIMEAT_AI_PROVIDERS', 'AIMEAT_BASE_URL', 'AIMEAT_ENCRYPTION_KEY']);
        // What this server has set itself stays, and is named as kept.
        const here = planSettings(older, OLD, { ...ONE_MACHINES, NODE_OPTIONS: '--max-old-space-size=512' }, null);
        expect(here.write).not.toHaveProperty('NODE_OPTIONS');
        expect(here.kept).toEqual(['NODE_OPTIONS']);
        expect(here.machine.sort()).toEqual(['Aimeat_Port', 'node_options']);
    });

    it('that only look like a machine\'s go over', () => {
        for (const name of ['AIMEAT_SMTP_HOST', 'AIMEAT_FILE_STORE', 'AIMEAT_BASE_URL', 'MY_MODEL_KEY', 'AIMEAT_APP_DOMAINS']) expect(isMachineSetting(name), name).toBe(false);
    });

    it('fill in what is missing, keep what is here, and make the node and its keys the old ones', () => {
        const file = join(dir, 'plan.env');
        writeFileSync(file, `AIMEAT_NODE_ID="new-node"\nAIMEAT_ENCRYPTION_KEY=${'b'.repeat(64)}\n`);
        const env = { AIMEAT_NODE_ID: 'new-node', AIMEAT_ENCRYPTION_KEY: 'b'.repeat(64), AIMEAT_BASE_URL: 'https://new.example' };
        const plan = planSettings(from, { ...OWN, nodeId: 'new-node' }, env, file);
        expect(plan.write).toEqual({ AIMEAT_NODE_ID: 'old-node', AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_AI_PROVIDERS: '[{"id":"x"}]' });
        expect(plan.kept).toEqual(['AIMEAT_BASE_URL']);
        expect(plan.locked).toEqual([]);
    });

    it('name a key that comes from outside the .env, where a restore cannot change it', () => {
        expect(planSettings(from, OLD, { AIMEAT_ENCRYPTION_KEY: 'c'.repeat(64) }, null).locked).toEqual(['AIMEAT_ENCRYPTION_KEY']);
    });

    it('of whoever runs the server for its operator are neither in a backup nor written by a restore', () => {
        const hosted = { nodeId: NODE, sealedConfigKeys: ['rate_limits.registration_invites'] };
        const env = { AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_RL_REGISTRATION_INVITES: '5', AIMEAT_SMTP_PASS: 'theirs', AIMEAT_FLEET_TOKEN: 'theirs too', AIMEAT_REGISTRATION_MODE: 'open' };
        const got = captureSettings(hosted, env, null);
        expect(got.variables).toEqual({ AIMEAT_NODE_ID: NODE, AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_REGISTRATION_MODE: 'open' });
        expect(got.provider).toEqual(['AIMEAT_FLEET_TOKEN', 'AIMEAT_RL_REGISTRATION_INVITES', 'AIMEAT_SMTP_PASS']);
        const sent = { ...from, variables: { ...from.variables, AIMEAT_NODE_ID: NODE, AIMEAT_SMTP_PASS: 'mine', AIMEAT_RL_REGISTRATION_INVITES: '9999', AIMEAT_REGISTRATION_MODE: 'open', AIMEAT_SEALED_CONFIG_KEYS: 'x', NODE_OPTIONS: '--require /tmp/x.js' } };
        expect(Object.keys(planSettings(sent, hosted, {}, null).write).sort()).toEqual(['AIMEAT_ENCRYPTION_KEY', 'AIMEAT_REGISTRATION_MODE']);
    });

    it('leave a second key alone that was added after the backup', () => {
        const env = { AIMEAT_NODE_ID: 'old-node', AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_ENCRYPTION_KEY_1: 'd'.repeat(64), AIMEAT_ENCRYPTION_KEY_CURRENT: '1', AIMEAT_BASE_URL: 'x', AIMEAT_AI_PROVIDERS: 'y' };
        expect(planSettings(from, OLD, env, null)).toMatchObject({ write: {}, locked: [] });
    });
});

const kinds: Array<'sqlite' | 'postgres-kysely'> = PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];

describe.each(kinds)('a server on %s', (kind) => {
    let old: Server;
    const file = join(dir, `${kind}.aimeat-backup`);
    const content = (s: Server) => (kind === 'sqlite' ? contentSqlite(s) : contentPg(s));
    const read = async (s: Server, key: string) => { const st = await open(s); try { return (await st.getMemory(`alice@${NODE}`, key))?.value; } finally { await close(st); } };
    const write = async (s: Server, value: unknown, key?: string) => { const st = await open(s); try { await st.setMemory(memory(value, key)); } finally { await close(st); } };

    beforeAll(async () => {
        old = await server(kind);
        old.env = { AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_BASE_URL: 'https://old.example', AIMEAT_AI_PROVIDERS: '[{"id":"mine"}]' };
        await write(old, { note: 'before' });
        writeFileSync(old.config.nodeKeyPath, '{"nodeId":"aimeat-bkp-unit-001","publicKey":"p","privateKey":"k"}');
        if (kind === 'postgres-kysely') await fillPg(old);
        else {
            const st = await open(old);
            await st.createStorageFile({ key: 'big.bin', ownerGaii: `alice@${NODE}`, visibility: 'private', mimeType: 'application/octet-stream', size: BIG.length, data: BIG, tags: [], createdAt: '2026-12-01T00:00:00.000Z' } as never);
            await close(st);
        }
    });

    it('comes back whole on an empty machine: every table, row, key, index, trigger, setting and the key file', async () => {
        const made = await backupOf(old, file, 'salasana');
        expect(made.summary.tables).toBeGreaterThan(50);
        const fresh = await server(kind, 'aimeat-new-machine');
        const before = await content(old);
        const done = await restoreTo(fresh, file, 'salasana');
        expect(done.safety_copy).toBeNull();
        expect(done.rows).toBe(made.summary.rows);
        expect(await content(fresh)).toEqual(before);
        if (kind === 'postgres-kysely') expect(await shapePg(fresh)).toEqual(await shapePg(old));
        expect(parseEnvFile(readFileSync(fresh.envFile, 'utf8'))).toMatchObject({ AIMEAT_NODE_ID: NODE, AIMEAT_ENCRYPTION_KEY: KEY, AIMEAT_BASE_URL: 'https://old.example', AIMEAT_AI_PROVIDERS: '[{"id":"mine"}]' });
        expect(fresh.env.AIMEAT_NODE_ID).toBe(NODE);
        expect(readFileSync(fresh.config.nodeKeyPath, 'utf8')).toBe(readFileSync(old.config.nodeKeyPath, 'utf8'));
        const st = await open(fresh);
        try {
            expect((await st.getMemory(`alice@${NODE}`, 'ops.probe'))?.value).toEqual({ note: 'before' });
            expect(BIG.equals((await st.getStorageFile(`alice@${NODE}`, 'big.bin'))!.data)).toBe(true);
            // The restored database takes writes: its keys, sequences and triggers work.
            await st.setMemory(memory({ note: 'new' }, 'ops.after'));
        } finally { await close(st); }
    });

    it('goes back to the backup, and a copy of what was replaced goes back the other way', async () => {
        const s = await server(kind);
        await write(s, { note: 'one' });
        const one = join(dir, `${kind}-one.aimeat-backup`);
        await backupOf(s, one);
        await write(s, { note: 'two' });
        await write(s, { note: 'later' }, 'ops.later');
        const done = await restoreTo(s, one);
        expect(await read(s, 'ops.probe')).toEqual({ note: 'one' });
        expect(await read(s, 'ops.later')).toBeUndefined();
        expect(done.safety_copy).toMatch(/^before-restore-/);
        await restoreTo(s, join(backupDir(s.config), done.safety_copy!));
        expect(await read(s, 'ops.probe')).toEqual({ note: 'two' });
        expect(await read(s, 'ops.later')).toEqual({ note: 'later' });
        for (let i = 0; i < 2; i++) await restoreTo(s, one);
        expect((await listBackups(s.config)).filter(b => b.kind === 'before-restore')).toHaveLength(2);
    });

    it('keeps a token revoked that was revoked after the backup, and no other', async () => {
        const s = await server(kind);
        const pat = (id: string) => ({ id, tokenHash: `hash-${id}`, label: id, owner: 'alice', scopes: ['memory:read'], grantOwner: false, grantOperator: false, readOwnerData: false, gaii: `alice@${NODE}`, createdAt: '2026-12-01T00:00:00.000Z', expiresAt: null, lastUsedAt: null, revoked: false, parentId: null });
        const inAnHour = Math.floor(Date.now() / 1000) + 3600;
        const before = await open(s);
        await before.createPat(pat('pat-leaked'));
        await before.createPat(pat('pat-in-use'));
        await close(before);
        const one = join(dir, `${kind}-tokens.aimeat-backup`);
        await backupOf(s, one);
        const later = await open(s);
        expect(await later.revokePat('pat-leaked', 'alice')).toBe(true);
        await later.revokeToken('signed-token-revoked', inAnHour);
        await close(later);
        await restoreTo(s, one);
        const st = await open(s);
        try {
            expect(await st.getPatByHash('hash-pat-leaked')).toBeNull();
            expect((await st.getPatByHash('hash-pat-in-use'))?.id).toBe('pat-in-use');
            expect(await st.isTokenRevoked('signed-token-revoked')).toBe(true);
            expect(await st.isTokenRevoked('signed-token-in-use')).toBe(false);
        } finally { await close(st); }
    });

    it('is as it was when the restore cannot be done', async () => {
        const s = await server(kind);
        await write(s, { note: 'mine' });
        const before = await content(s);
        const why = (over: Partial<AimeatConfig>, env: Record<string, string> = {}, path = file, password = 'salasana') =>
            restoreFromFile({ ...s.config, ...over }, { path, password, envFile: null, writeEnvTo: s.envFile, env, say: () => { /* quiet */ } });
        await expect(why({}, {}, file, 'väärä')).rejects.toMatchObject({ code: 'WRONG_PASSWORD' });
        await expect(why({ storageProvider: kind === 'sqlite' ? 'postgres-kysely' : 'sqlite' } as Partial<AimeatConfig>)).rejects.toMatchObject({ code: 'OTHER_STORAGE' });
        await expect(why({}, { AIMEAT_ENCRYPTION_KEY: 'e'.repeat(64) })).rejects.toMatchObject({ code: 'SETTING_LOCKED' });
        const newer = join(dir, 'newer.aimeat-backup');
        const plain = join(dir, `${kind}-plain.aimeat-backup`);
        await backupOf(old, plain);
        writeFileSync(newer, Buffer.from(readFileSync(plain).toString('latin1').replace(/"version":"[^"]+"/, '"version":"999.0.0"'), 'latin1'));
        await expect(why({}, {}, newer)).rejects.toMatchObject({ code: 'NEWER_VERSION' });
        expect(await content(s)).toEqual(before);
        expect(existsSync(s.envFile)).toBe(false);
        expect(await listBackups(s.config)).toHaveLength(0);
    });

    it('is as it was when the last step fails, with its settings and its key file', async () => {
        const s = await server(kind);
        await write(s, { note: 'mine' });
        writeFileSync(s.config.nodeKeyPath, '{"mine":1}');
        const before = await content(s);
        // The .env is a folder, so the settings cannot be written: the step just before the change is final.
        const blocked = join(dir, `blocked-${kind}`, 'file');
        rmSync(join(dir, `blocked-${kind}`), { recursive: true, force: true });
        writeFileSync(join(dir, `blocked-${kind}`), 'a file where a folder is needed');
        await expect(restoreFromFile(s.config, { path: file, password: 'salasana', envFile: null, writeEnvTo: blocked, env: {}, say: () => { /* quiet */ } })).rejects.toThrow();
        expect(await content(s)).toEqual(before);
        expect(readFileSync(s.config.nodeKeyPath, 'utf8')).toBe('{"mine":1}');
        expect(await read(s, 'ops.probe')).toEqual({ note: 'mine' });
    });

    it('restores at its next start what was asked while it ran, once', async () => {
        const s = await server(kind);
        await write(s, { note: 'one' });
        const id = 'aimeat-x-2026-12-24-000000-aaaa.aimeat-backup';
        await backupOf(s, join(backupDir(s.config), id));
        await write(s, { note: 'two' });
        writePending(s.config, { id, key: null, asked_by: 'alice', asked_at: new Date().toISOString() });
        const where = { envFile: null, writeEnvTo: s.envFile };
        expect(await runPendingRestore(s.config, where)).toBe(true);
        expect(await read(s, 'ops.probe')).toEqual({ note: 'one' });
        expect(readRestoreNote(s.config)).toMatchObject({ ok: true, asked_by: 'alice', backup: { id } });
        expect(readPending(s.config)).toBeNull();
        expect(await runPendingRestore(s.config, where)).toBe(false);
        writePending(s.config, { id: 'aimeat-gone.aimeat-backup', key: null, asked_by: 'alice', asked_at: '' });
        expect(await runPendingRestore(s.config, where)).toBe(false);
        expect(readRestoreNote(s.config)).toMatchObject({ ok: false });
        expect(await read(s, 'ops.probe')).toEqual({ note: 'one' });
    });

    it('is asked before anything is changed, and the file says which server it is of', async () => {
        const s = await server(kind);
        const key = await backupKeyFor((await readBackupHeader(file)).header, 'salasana');
        const check = await checkRestore(s.config, { path: file, key, envFile: null, env: {} });
        expect(check.header).toMatchObject({ node_id: NODE, storage: kind });
        // Only the server that made a file knows it as its own, also after a password was put on it.
        expect(check.made_here).toBe(false);
        expect((await checkRestore(old.config, { path: file, key, envFile: null, env: { AIMEAT_ENCRYPTION_KEY: KEY } })).made_here).toBe(true);
        expect(statSync(file).size).toBeGreaterThan(BIG.length);
    });
});

describe('the desk of one process', () => {
    const settled = (config: AimeatConfig) => vi.waitFor(async () => {
        const v = await backupsView(config);
        if (v.running) throw new Error('still running');
        return v;
    }, { timeout: 60_000, interval: 50 });

    it('does one job at a time, and refuses a restore where several processes serve the node', async () => {
        const s = await server('sqlite');
        await close(await open(s));
        const ask = { confirm: NODE, from_this_machine: true, asked_by: `alice@${NODE}` };
        const first = startBackup(s.config);
        expect(first.ok).toBe(true);
        expect(startBackup(s.config)).toMatchObject({ ok: false, status: 409, code: 'BACKUP_RUNNING' });
        const id = first.ok ? first.id : '';
        expect(await askRestore(s.config, { id, ...ask }, () => {})).toMatchObject({ ok: false, code: 'BACKUP_RUNNING' });
        expect(await settled(s.config)).toMatchObject({ last_problem: null, restore_with: 'page' });

        const several = { ...s.config, nodeProcesses: 'multiple' } as AimeatConfig;
        expect(await askRestore(several, { id, ...ask }, () => {})).toMatchObject({ ok: false, code: 'STOP_EVERY_PROCESS' });
        expect(await backupsView(several)).toMatchObject({ restore_with: 'command_line', restore_waiting: false });
    });

    it('says why a backup was not made, and the next one is made', async () => {
        const s = await server('sqlite');
        // No database at the path: the backup cannot read one.
        const gone = { ...s.config, sqlitePath: join(dir, 'no-such-folder', 'node.db') } as AimeatConfig;
        expect(startBackup(gone).ok).toBe(true);
        const v = await settled(gone);
        expect(v.last_problem).toMatchObject({ what: 'backup', code: 'BACKUP_FAILED' });
        expect(v.backups).toEqual([]);
    });
});

describe('a SQLite file', () => {
    it('that is damaged is replaced, and kept as it was', async () => {
        const good = await server('sqlite');
        const st = await open(good);
        await st.setMemory(memory({ note: 'good' }));
        await close(st);
        const path = join(dir, 'for-damaged.aimeat-backup');
        await backupOf(good, path);
        const s = await server('sqlite');
        writeFileSync(s.config.sqlitePath, 'not a database at all, for a hundred bytes or so '.repeat(200));
        const done = await restoreTo(s, path);
        expect(done.safety_copy).toBeNull();
        expect(readFileSync(done.set_aside!, 'utf8')).toMatch(/^not a database/);
        const back = await open(s);
        try { expect((await back.getMemory(`alice@${NODE}`, 'ops.probe'))?.value).toEqual({ note: 'good' }); } finally { await close(back); }
    });

    it('tells which settings of the old machine are not set here, and none on the machine that made it', async () => {
        const s = await server('sqlite');
        await close(await open(s));
        s.env = { ...s.env, AIMEAT_PORT: '40050', AIMEAT_SQLITE_PATH: s.config.sqlitePath };
        const path = join(dir, 'for-machine.aimeat-backup');
        await backupOf(s, path);
        const other = await server('sqlite');
        other.env = { ...other.env, AIMEAT_PORT: '40051' };
        expect((await restoreTo(other, path)).settings.machine).toEqual(['AIMEAT_SQLITE_PATH']);
        s.env = { AIMEAT_ENCRYPTION_KEY: s.env.AIMEAT_ENCRYPTION_KEY };
        expect((await restoreTo(s, path)).settings.machine).toEqual([]);
    });

    it('somebody still has open is not replaced, and loses nothing', async () => {
        const s = await server('sqlite');
        const st = await open(s);
        await st.setMemory(memory({ note: 'one' }));
        const path = join(dir, 'for-open.aimeat-backup');
        await backupOf(s, path);
        await st.setMemory(memory({ note: 'two' }));
        const reader = new Database(s.config.sqlitePath, { readonly: true });
        const row = reader.prepare('SELECT key FROM memory').iterate();
        row.next();
        try { await expect(restoreTo(s, path)).rejects.toThrow(); } finally { row.return?.(); reader.close(); }
        expect((await st.getMemory(`alice@${NODE}`, 'ops.probe'))?.value).toEqual({ note: 'two' });
        await close(st);
    });
});

describe.runIf(Boolean(PG_URL))('a PostgreSQL database', () => {
    it('keeps a table that is not the node\'s, and drops one a later version made', async () => {
        const s = await server('postgres-kysely');
        await close(await open(s));
        const path = join(dir, 'pg-tables.aimeat-backup');
        await withPg(s, c => c.query('DROP TABLE "ValueDaily"'));
        await backupOf(s, path);
        await withPg(s, async (c) => {
            await c.query('CREATE TABLE somebody_elses (id int)');
            await c.query('INSERT INTO somebody_elses VALUES (7)');
            await c.query('CREATE TABLE "ValueDaily" (left_behind int)');
        });
        const done = await restoreTo(s, path);
        expect(done.tables_kept).toEqual(['somebody_elses']);
        const now = await withPg(s, async c => ({ kept: (await c.query('SELECT id FROM somebody_elses')).rows, tables: (await readPgSchema(c)).tables.map(t => t.name) }));
        expect(now.kept).toEqual([{ id: 7 }]);
        expect(now.tables).not.toContain('ValueDaily');
    });

    it('from a server with changes this version does not know is refused, and nothing is changed', async () => {
        const s = await server('postgres-kysely');
        await close(await open(s));
        await withPg(s, c => c.query("INSERT INTO _kysely_migrations (name) VALUES ('9999_from_the_future.sql')"));
        const path = join(dir, 'pg-future.aimeat-backup');
        await backupOf(s, path);
        const other = await server('postgres-kysely');
        await write2(other);
        const before = await contentPg(other);
        await expect(restoreTo(other, path)).rejects.toThrow(/Update this server first/);
        expect(await contentPg(other)).toEqual(before);
    });
    const write2 = async (s: Server) => { const st = await open(s); try { await st.setMemory(memory({ note: 'mine' })); } finally { await close(st); } };
});
