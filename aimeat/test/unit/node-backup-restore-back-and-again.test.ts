/**
 * @file test/unit/node-backup-restore-back-and-again.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description More than one restore on the same server: which side is the newer one
 *   (services/node-backup/internal/history.ts, storage/backup/restore-left.ts, ended-rights-apply.ts), on SQLite,
 *   and on PostgreSQL when DATABASE_URL is set.
 *
 *   Attack: a role, a permission, a passkey or a running agent that somebody took away after a restore does
 *   not come back when the copy that restore made is put back, nor when the backup folder is a new one, nor
 *   when a move is tried twice.
 *   Usage: what only the restore changed comes back with the copy (an attached server that was on, two-step
 *   sign-in, a passkey made in between), also when a second restore came between. A secret opens after the
 *   restore whenever the present or the backup's value does. A person who came in with a code key keeps the
 *   password they chose.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-restore-back-and-again.test.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/node-backup-restore-back-and-again.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { credentialRevoked } from '../../src/auth/credential-revoked.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { connectForBackup } from '../../src/storage/backup/pg-backup.js';
import { createBackup } from '../../src/services/node-backup/create.js';
import { restoreFromFile } from '../../src/services/node-backup/restore.js';
import { backupDir } from '../../src/services/node-backup/folder.js';
import { parseEnvFile } from '../../src/services/node-backup/internal/settings.js';
import { decrypt, encrypt, getEncryptionKey } from '../../src/services/encryption.js';
import { issueFirstLoginKeyCredentials } from '../../src/services/owner/key-credentials.js';
import { logger } from '../../src/utils/logger.js';

requirePostgresWhenAsked('node-backup-restore-back-and-again');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-back-again-'));
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-backagain-unit-001';
const LONG_AGO = '2026-11-01T00:00:00.000Z';
const IN_A_YEAR = '2027-12-01T00:00:00.000Z';
type Kind = 'sqlite' | 'postgres-kysely';
const kinds: Kind[] = PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];
const databases: string[] = [];
const ghii = (name: string) => `${name}@${NODE}`;
const A = ghii('alice');
const HELPER = `helper#${A}`;
const NEWS = `eco:news#${A}`;
const newKey = () => randomBytes(32).toString('hex');
const tick = () => new Promise(done => setTimeout(done, 8));
const iso = () => new Date().toISOString();

interface Place { kind: Kind; home: string; dbUrl: string | null }
interface Server extends Place { envFile: string; config: AimeatConfig; env: Record<string, string | undefined> }
/** The server as it starts: with the keys of its .env, and those its process gets from elsewhere. */
function started(p: Place, processEnv: Record<string, string> = {}): Server {
    const envFile = join(p.home, '.env');
    const env: Record<string, string | undefined> = { ...parseEnvFile(readFileSync(envFile, 'utf8')), ...processEnv };
    const config = {
        nodeId: NODE, storageProvider: p.kind, sqlitePath: join(p.home, 'node.db'), dbUrl: p.dbUrl, backupDir: join(p.home, 'backups'), nodeKeyPath: join(p.home, 'node-key.json'), fileStore: 'database',
        encryptionKey: env.AIMEAT_ENCRYPTION_KEY ?? null, encryptionKey1: null, encryptionKeyCurrent: 0, totpSecretEncryptionKey: null, baseUrl: 'http://localhost',
    } as unknown as AimeatConfig;
    return { kind: p.kind, home: p.home, dbUrl: p.dbUrl, envFile, config, env };
}
/** The operator writes this data key into .env and starts the server again. */
function withKey(p: Place, key: string): Server {
    writeFileSync(join(p.home, '.env'), `AIMEAT_NODE_ID=${NODE}\nAIMEAT_ENCRYPTION_KEY=${key}\n`);
    return started(p);
}
let n = 0;
async function place(kind: Kind): Promise<Place> {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, '.env'), `AIMEAT_NODE_ID=${NODE}\n`);
    if (kind === 'sqlite') return { kind, home, dbUrl: null };
    const name = `bkp_backagain_${process.pid}_${n}`;
    const admin = await connectForBackup(PG_URL);
    try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
    databases.push(name);
    const u = new URL(PG_URL);
    u.pathname = `/${name}`;
    return { kind, home, dbUrl: u.toString() };
}
const server = async (kind: Kind, key = 'a'.repeat(64)) => withKey(await place(kind), key);
async function on<T>(s: Server, fn: (st: Storage) => Promise<T>): Promise<T> {
    const st = await createStorage({ provider: s.kind, sqlitePath: s.config.sqlitePath, dbUrl: s.config.dbUrl ?? undefined });
    try { return await fn(st); } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
}
/** The row itself, which no method of the storage takes away. */
async function removeSession(s: Server, id: string): Promise<void> {
    if (s.kind === 'sqlite') {
        const db = new Database(s.config.sqlitePath);
        try { db.prepare('DELETE FROM sessions WHERE sessionId = ?').run(id); } finally { db.close(); }
        return;
    }
    const c = await connectForBackup(s.config.dbUrl!);
    try { await c.query('DELETE FROM "Session" WHERE "sessionId" = $1', [id]); } finally { await c.end(); }
}
let files = 0;
const backup = async (s: Server) => { const path = join(dir, `b${files++}.aimeat-backup`); await createBackup(s.config, { path, envFile: s.envFile, env: s.env }); await tick(); return path; };
/** Restore, and answer the path of the copy it made of what it replaced. */
async function restore(s: Server, path: string): Promise<string> {
    const done = await restoreFromFile(s.config, { path, envFile: s.envFile, writeEnvTo: s.envFile, env: { ...s.env }, say: () => { /* quiet */ } });
    await tick();
    return join(backupDir(s.config), done.safety_copy ?? 'none');
}

const key = { publicKey: '', privateKey: '' };
async function person(st: Storage, name: string, over: Record<string, unknown> = {}, roles = ['owner']): Promise<void> {
    await st.createOwner({ name, publicKey: key.publicKey, roles, createdAt: LONG_AGO });
    await st.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, passwordHash: `${name}-first`, verificationLevel: 0, ownerName: name, createdAt: LONG_AGO, updatedAt: LONG_AGO, totpEnabled: false, ...over } as never);
}
const change = (st: Storage, name: string, values: Record<string, unknown>) => st.updateGHII(ghii(name), { ...values, updatedAt: iso() } as never);
const helper = (st: Storage, scopes = ['memory:read', 'memory:write']) =>
    st.createAgent({ name: 'helper', owner: 'alice', gaii: HELPER, displayName: 'h', capabilities: [], publicKey: 'k', trustScore: 0, morselBalance: 0, createdAt: LONG_AGO, lastSeen: LONG_AGO, defaultScopes: scopes } as never);
const stopHelper = (st: Storage) => st.updateAgent(HELPER, { defaultScopes: ['memory:read'], stoppedAt: iso(), stoppedBy: 'alice' } as never);
const passkey = (id: string, createdAt = LONG_AGO) => ({ id, ghii: A, owner: 'alice', publicKey: 'p', counter: 1, transports: ['usb'], label: 'l', aaguid: '', backedUp: false, createdAt, lastUsedAt: null });
const mcpServer = (st: Storage, enabled: boolean) => st.createMcpServer({
    id: 'm', slug: 'notes', title: 'Notes', description: '', ownership: 'owner', ownerGhii: A, organismId: null, ws: null, createdBy: A, transport: { kind: 'http', url: 'https://mcp.example/mcp' },
    auth: 'none', credential: null, credentialShape: null, expiresAt: null, providerClientId: null, callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: 'h', lastListedAt: null, availability: null,
    allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] }, enabled, status: 'active', lastOkAt: null, lastError: null, createdAt: LONG_AGO, updatedAt: LONG_AGO,
} as never);
const newsApp = (st: Storage, status: string) => st.createEcosystemApp({ app: 'news', owner: 'alice', geai: NEWS, displayName: 'news', publicKey: 'e', scopes: [], status, morselBalance: 0, createdAt: LONG_AGO, lastSeen: LONG_AGO } as never);
const invitation = (id: string, over: Record<string, unknown>) => ({
    id, tokenHash: `h-${id}`, organismId: null, orgRole: 'member', type: 'link', workspaces: [], email: 'bob@example.org', emailHash: 'e', invitedBy: 'alice', provisionedOwner: null, message: null, status: 'pending',
    createdAt: LONG_AGO, expiresAt: IN_A_YEAR, acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null, ...over,
}) as never;
const works = (s: Server, token: string) => on(s, async st => {
    registerSessionAuth(st, s.config);
    try { const v = await verifyJWT(token); return v !== null && !(await credentialRevoked(token, v)); } finally { registerSessionAuth(null, null); }
});
const sessionToken = (id: string) => issueJWT({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: [] } as never, 3600, id);
const opens = async (s: Server, name: string, plain: string) => {
    const g = await on(s, st => st.getGHII(ghii(name)));
    expect(g?.totpEnabled, `two-step sign-in of ${name}`).toBe(true);
    expect(decrypt(g!.totpSecret!, getEncryptionKey(s.config)!)).toBe(plain);
};

beforeAll(async () => { const pair = await generateKeyPair(); await initNodeKeys(pair.publicKey, pair.privateKey); Object.assign(key, pair); });
afterAll(async () => {
    if (databases.length) {
        const admin = await connectForBackup(PG_URL);
        try { for (const d of databases) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } finally { await admin.end(); }
    }
    rmSync(dir, { recursive: true, force: true });
});

describe.each(kinds)('a move that was tried before, on %s', (kind) => {
    it('a passkey, an AI program and sessions that ended on the old server before the second backup do not work on the new one', async () => {
        const [old, fresh] = [await server(kind), await server(kind)];
        await on(old, async st => {
            await person(st, 'alice');
            await helper(st);
            for (const id of ['stolen', 'mine']) await st.createPasskey(passkey(id));
            for (const h of ['r-ended', 'r-kept']) await st.createOAuthRefreshToken({ tokenHash: h, clientId: 'c', gaii: h === 'r-ended' ? HELPER : `other#${A}`, owner: 'alice', roles: ['agent'], createdAt: LONG_AGO });
            for (const id of ['s-out', 's-gone', 's-live']) await st.createSession({ sessionId: id, gaii: id === 's-gone' ? HELPER : A, owner: 'alice', issuedAt: LONG_AGO, expiresAt: IN_A_YEAR });
        });
        await restore(fresh, await backup(old));
        // Meanwhile the old server is in use, and alice takes her stolen passkey away there.
        await on(old, async st => {
            expect(await st.deletePasskey('stolen', 'alice')).toBe(true);
            expect(await st.deleteOAuthRefreshToken('r-ended')).toBe(true);
            await st.revokeSession('s-out');
        });
        await removeSession(old, 's-gone');
        // And the new one has been signed in to.
        await on(fresh, async st => { await st.createPasskey(passkey('fresh', iso())); await st.createSession({ sessionId: 's-fresh', gaii: A, owner: 'alice', issuedAt: iso(), expiresAt: IN_A_YEAR }); });
        await restore(fresh, await backup(old));
        await on(fresh, async st => {
            for (const id of ['mine', 'fresh']) expect(await st.getPasskey(id), id).toMatchObject({ owner: 'alice' });
            expect.soft(await st.getPasskey('stolen'), 'the passkey alice removed').toBeNull();
            expect.soft(await st.getOAuthRefreshToken('r-ended'), 'the AI program that was disconnected').toBeNull();
            expect(await st.getOAuthRefreshToken('r-kept')).toMatchObject({ owner: 'alice' });
        });
        for (const [id, ok] of [['s-out', false], ['s-gone', false], ['s-live', true], ['s-fresh', true]] as const) expect.soft(await works(fresh, await sessionToken(id)), id).toBe(ok);
    });
});

describe.each(kinds)('going back to the copy a restore made, on %s', (kind) => {
    /** Between the backup and the restore, and between the restore and going back, on one server. */
    async function backAgain(before: (st: Storage) => Promise<unknown>, since: (st: Storage) => Promise<unknown>, after: (st: Storage) => Promise<unknown>, between = async (_: Server) => { /* nothing */ }): Promise<Server> {
        const s = await server(kind);
        await on(s, before);
        const file = await backup(s);
        await on(s, since);
        await tick();
        const copy = await restore(s, file);
        await on(s, after);
        await tick();
        await between(s);
        await restore(s, copy);
        return s;
    }

    it('an operator role, a permission and an agent that were taken away or stopped after the restore stay so', async () => {
        const s = await backAgain(
            async st => { await person(st, 'alice', {}, ['owner', 'operator']); await person(st, 'bob', {}, ['owner', 'operator']); await helper(st); },
            async () => { /* nothing */ },
            async st => { await st.updateOwner('bob', { roles: ['owner'] }); await stopHelper(st); },
        );
        await on(s, async st => {
            expect.soft((await st.getOwner('bob'))?.roles, 'bob').toEqual(['owner']);
            expect((await st.getOwner('alice'))?.roles).toContain('operator');
            const a = await st.getAgent(HELPER);
            expect.soft(a?.defaultScopes, 'the permission alice took away').toEqual(['memory:read']);
            expect.soft(a?.stoppedAt ?? null, 'the agent alice stopped').not.toBeNull();
        });
    });

    it('what was switched on again between the backup and the restore is on in the copy', async () => {
        const s = await backAgain(
            async st => { await person(st, 'alice'); await mcpServer(st, false); await newsApp(st, 'revoked'); },
            async st => { await st.updateMcpServer('m', { enabled: true }); await st.updateEcosystemApp(NEWS, { status: 'active' }); },
            async () => { /* nothing */ },
        );
        await on(s, async st => {
            expect.soft((await st.getMcpServer('m'))?.enabled, 'mcp server').toBe(true);
            expect.soft((await st.getEcosystemApp(NEWS))?.status, 'eco app').toBe('active');
        });
    });

    it('a passkey made in between is there again, and one removed after the restore is not', async () => {
        const s = await backAgain(
            st => person(st, 'alice'),
            async st => { for (const id of ['since', 'lost']) await st.createPasskey(passkey(id, iso())); await st.createAgent({ name: 'since', owner: 'alice', gaii: `since#${A}`, displayName: 's', capabilities: [], publicKey: 'since-key', trustScore: 0, morselBalance: 0, createdAt: iso(), lastSeen: iso() } as never); },
            async st => { expect(await st.deletePasskey('lost', 'alice')).toBe(true); },
        );
        await on(s, async st => {
            expect(await st.getPasskey('since')).toMatchObject({ owner: 'alice' });
            expect(await st.getPasskey('lost')).toBeNull();
            expect(await st.getAgent(`since#${A}`)).toMatchObject({ publicKey: 'since-key' });
        });
    });

    it('with another restore in between, the first copy is whole, and what somebody took away stays away', async () => {
        const s = await backAgain(
            async st => { await person(st, 'alice', {}, ['owner', 'operator']); await person(st, 'bob', {}, ['owner', 'operator']); await mcpServer(st, false); },
            async st => { await st.updateMcpServer('m', { enabled: true }); await st.createAgent({ name: 'since', owner: 'alice', gaii: `since#${A}`, displayName: 's', capabilities: [], publicKey: 'since-key', trustScore: 0, morselBalance: 0, createdAt: iso(), lastSeen: iso() } as never); },
            st => st.updateOwner('bob', { roles: ['owner'] }),
            async s2 => { await restore(s2, await backup(s2)); },
        );
        await on(s, async st => {
            expect((await st.getMcpServer('m'))?.enabled).toBe(true);
            expect(await st.getAgent(`since#${A}`)).toMatchObject({ publicKey: 'since-key' });
            expect((await st.getOwner('bob'))?.roles).toEqual(['owner']);
        });
    });

    it('a backup somebody made before the restore counts as the copy does', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice', {}, ['owner', 'operator']); await person(st, 'bob', {}, ['owner', 'operator']); await helper(st); await mcpServer(st, false); });
        const first = await backup(s);
        await on(s, st => st.updateMcpServer('m', { enabled: true }));
        const byHand = await backup(s);
        await restore(s, first);
        await on(s, async st => { await st.updateOwner('bob', { roles: ['owner'] }); await stopHelper(st); });
        await tick();
        await restore(s, byHand);
        await on(s, async st => {
            expect((await st.getOwner('bob'))?.roles).toEqual(['owner']);
            expect((await st.getAgent(HELPER))?.stoppedAt ?? null).not.toBeNull();
            expect((await st.getMcpServer('m'))?.enabled).toBe(true);
        });
    });

    it('two-step sign-in set up before the restore is on, when the restore wrote the data key over', async () => {
        const [k1, k2] = [newKey(), newKey()];
        let s = await server(kind, k1);
        await on(s, st => person(st, 'bob'));
        const file = await backup(s);
        s = withKey(s, k2);
        await on(s, st => change(st, 'bob', { totpEnabled: true, totpSecret: encrypt('SECRET', getEncryptionKey(s.config)!) }));
        await tick();
        const copy = await restore(s, file);
        s = started(s);
        expect(s.env.AIMEAT_ENCRYPTION_KEY).toBe(k1);
        expect((await on(s, st => st.getGHII(ghii('bob'))))?.totpEnabled).toBe(false);
        // Bob changes his password on the restored server.
        await on(s, st => change(st, 'bob', { passwordHash: 'bob-newest' }));
        await tick();
        await restore(s, copy);
        s = started(s);
        expect(s.env.AIMEAT_ENCRYPTION_KEY).toBe(k2);
        await opens(s, 'bob', 'SECRET');
        expect((await on(s, st => st.getGHII(ghii('bob'))))?.passwordHash).toBe('bob-newest');
    });

    it('the server notes what a restore left different, without the values, for its own user only', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice'); await mcpServer(st, false); });
        const file = await backup(s);
        await on(s, async st => { await st.updateMcpServer('m', { enabled: true }); await st.createPasskey(passkey('since', iso())); });
        const copy = await restore(s, file);
        const note = join(backupDir(s.config), 'restore-left.json');
        const said = readFileSync(note, 'utf8');
        for (const word of ['alice', 'since', 'mcp.example']) expect(said).not.toContain(word);
        expect(Object.keys(JSON.parse(said).left.cells)).toEqual(['McpServer']);
        // Without the note nobody can say which side is newer: the narrower right, and one line in the log.
        rmSync(note);
        await on(s, async st => { await st.updateOwner('alice', { roles: ['owner'] }); await st.updateMcpServer('m', { enabled: true }); });
        await restore(s, copy);
        expect(existsSync(note)).toBe(true);
        expect((await on(s, st => st.getMcpServer('m')))?.enabled).toBe(true);
    });
});

describe.each(kinds)('a restore on a running server, on %s', (kind) => {
    it('whose backup folder is a new one: a role, a permission and a running agent that were taken away stay away, and the log says it', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice', {}, ['owner', 'operator']); await person(st, 'bob', {}, ['owner', 'operator']); await helper(st, ['memory:*', 'tasks:read']); });
        await restore(s, await backup(s));
        const later = await backup(s);
        rmSync(backupDir(s.config), { recursive: true, force: true });
        await on(s, async st => { await st.updateOwner('bob', { roles: ['owner'] }); await st.updateAgent(HELPER, { defaultScopes: ['memory:read', 'files:read'], stoppedAt: iso(), stoppedBy: 'alice' } as never); });
        await tick();
        const warned = vi.spyOn(logger, 'warn');
        try {
            await restore(s, later);
            expect(warned.mock.calls.filter(([line]) => /narrower/.test(String(line)))).toHaveLength(1);
        } finally { warned.mockRestore(); }
        await on(s, async st => {
            expect((await st.getOwner('bob'))?.roles).toEqual(['owner']);
            expect((await st.getOwner('alice'))?.roles).toEqual(['owner', 'operator']);
            const a = await st.getAgent(HELPER);
            // What both sides allow: the wide word covers the narrow one, and neither side's own word is added.
            expect(a?.defaultScopes).toEqual(['memory:read']);
            expect(a).toMatchObject({ stoppedBy: 'alice' });
        });
    });

    it('cut off after it wrote the .env file, and run again: two-step sign-in opens', async () => {
        const [k1, k2] = [newKey(), newKey()];
        let s = await server(kind, k1);
        await on(s, st => person(st, 'alice', { totpEnabled: true, totpSecret: encrypt('FIRST', getEncryptionKey(s.config)!) }));
        const file = await backup(s);
        s = withKey(s, k2);
        await on(s, st => change(st, 'alice', { totpSecret: encrypt('FIRST', getEncryptionKey(s.config)!) }));
        // The keys are written before the database takes its place; the machine stopped between the two.
        s = withKey(s, k1);
        await restore(s, file);
        await opens(s, 'alice', 'FIRST');
    });

    it('with a data key that comes from the environment, set back as the refusal says: two-step sign-in opens', async () => {
        const [k1, k2] = [newKey(), newKey()];
        const at = await place(kind);
        let s = started(at, { AIMEAT_ENCRYPTION_KEY: k1 });
        await on(s, st => person(st, 'alice', { totpEnabled: true, totpSecret: encrypt('FIRST', getEncryptionKey(s.config)!) }));
        const file = await backup(s);
        s = started(at, { AIMEAT_ENCRYPTION_KEY: k2 });
        await on(s, st => change(st, 'alice', { totpSecret: encrypt('FIRST', getEncryptionKey(s.config)!) }));
        await expect(restore(s, file)).rejects.toThrow(/set the value the old server had, then restore/);
        s = started(at, { AIMEAT_ENCRYPTION_KEY: k1 });
        await restore(s, file);
        await opens(s, 'alice', 'FIRST');
    });

    it('a person who came in with a code key keeps the password they chose', async () => {
        const s = await server(kind);
        const vip = ghii('vip');
        await on(s, async st => { await person(st, 'alice'); await person(st, 'vip', { passwordHash: 'the-code' }); await st.createInvitation(invitation('code', { type: 'code', provisionedOwner: 'vip' })); });
        const file = await backup(s);
        const issue = () => on(s, async st => issueFirstLoginKeyCredentials(st, s.config, (await st.getGHII(vip))!));
        expect((await issue())?.password).toBeTruthy();
        await on(s, st => change(st, 'vip', { passwordHash: 'their-own' }));
        expect(await issue()).toBeNull();
        await restore(s, file);
        expect((await on(s, st => st.getGHII(vip)))?.passwordHash).toBe('their-own');
        // The sign-in with it, as every way of signing in runs it (services/owner/session.ts).
        expect.soft(await issue(), 'credentials issued again').toBeNull();
        expect((await on(s, st => st.getGHII(vip)))?.passwordHash).toBe('their-own');
    });

    it('an invitation that was used stays used, and one whose account the restore took away can be used again', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice'); await person(st, 'bob'); for (const id of ['by-bob', 'by-carol', 'open']) await st.createInvitation(invitation(id, {})); });
        const file = await backup(s);
        await on(s, async st => {
            await person(st, 'carol');
            for (const who of ['bob', 'carol']) await st.updateInvitationIf(`by-${who}`, { status: 'pending' }, { status: 'accepted', acceptedAt: iso(), acceptedBy: who });
        });
        await restore(s, file);
        await on(s, async st => {
            expect(await st.getInvitation('by-bob')).toMatchObject({ status: 'accepted', acceptedBy: 'bob' });
            expect(await st.getInvitation('by-carol')).toMatchObject({ status: 'pending', acceptedBy: null });
            expect(await st.getInvitation('open')).toMatchObject({ status: 'pending', acceptedBy: null });
        });
    });
});
