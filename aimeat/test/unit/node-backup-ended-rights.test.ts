/**
 * @file test/unit/node-backup-ended-rights.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A restore on a running server keeps every ended right ended (storage/backup/ended-rights.ts,
 *   ended-rights-apply.ts, revocations.ts; services/node-backup/internal/history.ts), on SQLite, and on PostgreSQL
 *   when DATABASE_URL is set. F-0b9e9fca4a and F-9c3f5784a5.
 *
 *   Attack: after the backup a password is changed, a session signed out, an agent removed, a grant, a
 *   consent, a share, a passkey and a dozen more are ended; the backup is put back; none of them works,
 *   by the server's own credential check with real tokens. A name that is another account now: a token of
 *   its present holder opens nothing of the earlier one.
 *   Usage: the data comes back (the removed agent's record and its notes included), what was not ended
 *   works, a person who signed in after the backup stays signed in, and somebody who goes back to the copy
 *   the restore made loses nothing that was made in between.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-ended-rights.test.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/node-backup-ended-rights.test.ts
 * @version-history
 *   2026-12-27 — The newer read-only state holds after a restore (consumer accounts phase 7).
 *   v1.1.0 — 2026-12-26 — A move to a new machine that already has an account of the same name.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { recordIssuedAt } from '../../src/auth/credential-age.js';
import { credentialRevoked } from '../../src/auth/credential-revoked.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, issueJWT, verifyJWT } from '../../src/auth/jwt.js';
import { registerSessionAuth } from '../../src/auth/node-auth.js';
import { connectForBackup } from '../../src/storage/backup/pg-backup.js';
import { createBackup } from '../../src/services/node-backup/create.js';
import { restoreFromFile } from '../../src/services/node-backup/restore.js';
import { backupDir } from '../../src/services/node-backup/folder.js';
import { grantCutRefusal } from '../../src/services/mcp/oauth-grant-cut.js';

requirePostgresWhenAsked('node-backup-ended-rights');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-ended-rights-'));
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-ended-unit-001';
const LONG_AGO = '2026-11-01T00:00:00.000Z';
const IN_A_YEAR = '2027-12-01T00:00:00.000Z';
type Kind = 'sqlite' | 'postgres-kysely';
const kinds: Kind[] = PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];
const databases: string[] = [];
const ghii = (name: string) => `${name}@${NODE}`;

interface Server { kind: Kind; config: AimeatConfig; envFile: string }
let n = 0;
async function server(kind: Kind): Promise<Server> {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    let dbUrl: string | null = null;
    if (kind === 'postgres-kysely') {
        const name = `bkp_ended_${process.pid}_${n}`;
        const admin = await connectForBackup(PG_URL);
        try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
        databases.push(name);
        const u = new URL(PG_URL);
        u.pathname = `/${name}`;
        dbUrl = u.toString();
    }
    const config = {
        nodeId: NODE, storageProvider: kind, sqlitePath: join(home, 'node.db'), dbUrl, backupDir: join(home, 'backups'),
        nodeKeyPath: join(home, 'node-key.json'), encryptionKey: 'a'.repeat(64), fileStore: 'database',
    } as unknown as AimeatConfig;
    return { kind, config, envFile: join(home, '.env') };
}

/** Do something on the running server's storage, and stop it. */
async function on<T>(s: Server, fn: (st: Storage) => Promise<T>): Promise<T> {
    const st = await createStorage({ provider: s.kind, sqlitePath: s.config.sqlitePath, dbUrl: s.config.dbUrl ?? undefined });
    try { return await fn(st); } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
}
/** One statement on the database itself. `{Session|sessions}` is a table's name on PostgreSQL and on SQLite. */
async function sql<T = Record<string, unknown>>(s: Server, text: string): Promise<T[]> {
    const q = text.replace(/\{(\w+)\|(\w+)\}/g, (_, pg: string, lite: string) => `"${s.kind === 'sqlite' ? lite : pg}"`);
    if (s.kind === 'sqlite') {
        const db = new Database(s.config.sqlitePath);
        try { return (/^\s*SELECT/i.test(q) ? db.prepare(q).all() : (db.exec(q), [])) as T[]; } finally { db.close(); }
    }
    const c = await connectForBackup(s.config.dbUrl!);
    try { return (await c.query(q)).rows as T[]; } finally { await c.end(); }
}
let files = 0;
const backup = async (s: Server) => { const path = join(dir, `b${files++}.aimeat-backup`); await createBackup(s.config, { path, envFile: null, env: {} }); return path; };
const restore = (s: Server, path: string) => restoreFromFile(s.config, { path, envFile: existsSync(s.envFile) ? s.envFile : null, writeEnvTo: s.envFile, env: { AIMEAT_NODE_ID: NODE }, say: () => { /* quiet */ } });

/** A row with the values the case is about; every other column that has to have one gets a plain value. */
async function put(s: Server, tables: [string, string], values: Record<string, string | number | boolean | null>): Promise<void> {
    interface Col { name: string; type: string; need: boolean }
    const cols: Col[] = s.kind === 'sqlite'
        ? (await sql<{ name: string; type: string; notnull: number; dflt_value: unknown; pk: number }>(s, `SELECT * FROM pragma_table_info('${tables[1]}')`)).map(c => ({ name: c.name, type: c.type, need: (c.notnull === 1 || c.pk > 0) && c.dflt_value === null }))
        : (await sql<{ name: string; type: string; need: boolean }>(s, `SELECT column_name AS name, data_type AS type, is_nullable = 'NO' AND column_default IS NULL AS need FROM information_schema.columns WHERE table_name = '${tables[0]}' AND table_schema = current_schema()`));
    const plain = (c: Col) => (/int|double|numeric/i.test(c.type) ? '0' : /bool/i.test(c.type) ? 'false' : /timestamp/i.test(c.type) ? `'${LONG_AGO}'` : /json/i.test(c.type) ? "'{}'" : /array/i.test(c.type) ? "'{}'" : `'${c.name}-${Math.random().toString(36).slice(2)}'`);
    const lit = (v: string | number | boolean | null) => (v === null ? 'NULL' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v));
    const named = cols.filter(c => c.need || c.name in values);
    await sql(s, `INSERT INTO {${tables[0]}|${tables[1]}} (${named.map(c => `"${c.name}"`).join(', ')}) VALUES (${named.map(c => (c.name in values ? lit(values[c.name]) : plain(c))).join(', ')})`);
}

const key = { publicKey: '', privateKey: '' };
async function person(st: Storage, name: string, over: { createdAt?: string; roles?: string[]; password?: string; emailHash?: string } = {}): Promise<void> {
    const createdAt = over.createdAt ?? LONG_AGO;
    await st.createOwner({ name, publicKey: key.publicKey, roles: over.roles ?? ['owner'], createdAt });
    await st.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, passwordHash: over.password ?? `${name}-first`, verificationLevel: 0, ownerName: name, createdAt, updatedAt: createdAt, totpEnabled: false, emailHash: over.emailHash } as never);
}
const agent = (st: Storage, name: string, owner: string, createdAt = LONG_AGO, publicKey = 'agent-key-1') =>
    st.createAgent({ name, owner, gaii: `${name}#${ghii(owner)}`, displayName: name, capabilities: [], publicKey, trustScore: 0, morselBalance: 0, createdAt, lastSeen: createdAt, defaultScopes: ['memory:read'] } as never);
const session = (st: Storage, sessionId: string, owner: string, gaii = ghii(owner)) => st.createSession({ sessionId, gaii, owner, issuedAt: LONG_AGO, expiresAt: IN_A_YEAR });
const tokenOf = (owner: string, sessionId?: string, agentGaii?: string) =>
    issueJWT({ sub: agentGaii ?? owner, owner, node: NODE, roles: [agentGaii ? 'agent' : 'owner'], scopes: ['memory:read'] } as never, 3600, sessionId);
/** What every authenticated request asks: does this token still work here. */
const works = (s: Server, token: string) => on(s, async st => {
    registerSessionAuth(st, s.config);
    try {
        const verified = await verifyJWT(token);
        return verified !== null && !(await credentialRevoked(token, verified));
    } finally { registerSessionAuth(null, null); }
});

/** A start reads the signing key from the database (auth/node-keys.ts). */
async function start(s: Server): Promise<void> {
    const held = await on(s, st => st.getNodeKey());
    await initNodeKeys(held!.publicKey, held!.privateKey);
}
/** The server gets a signing key of its own, as at its first start, and signs with it. */
async function firstStart(s: Server): Promise<void> {
    const pair = await generateKeyPair();
    await on(s, st => st.setNodeKey(pair.publicKey, pair.privateKey));
    await start(s);
}
/** The refresh token of an AI program connected as alice's helper, and an access token of alice's. Both are looked up by their hash. */
const refresh = (tokenHash: string, createdAt: string) => ({ tokenHash, clientId: 'client', gaii: `helper#${ghii('alice')}`, owner: 'alice', roles: ['agent'], createdAt });
const pat = (id: string, createdAt: string) => ({ id, tokenHash: id, label: 'l', owner: 'alice', scopes: [], grantOwner: false, grantOperator: false, readOwnerData: false, gaii: ghii('alice'), createdAt, expiresAt: null, lastUsedAt: null, revoked: false, parentId: null });

beforeAll(async () => {
    const pair = await generateKeyPair();
    await initNodeKeys(pair.publicKey, pair.privateKey);
    Object.assign(key, pair);
});
afterAll(async () => {
    if (databases.length) {
        const admin = await connectForBackup(PG_URL);
        try { for (const d of databases) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } finally { await admin.end(); }
    }
    rmSync(dir, { recursive: true, force: true });
});

describe.each(kinds)('after a restore on a running server on %s', (kind) => {
    it('a password, a two-step secret and an address changed since the backup are the ones in force', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice', { emailHash: 'mail-1' }); await person(st, 'bob', { emailHash: 'mail-2' }); await person(st, 'carol'); });
        const file = await backup(s);
        await on(s, async st => {
            await st.updateGHII(ghii('alice'), { passwordHash: 'alice-changed', totpSecret: 'totp-new', totpEnabled: true, emailHash: 'mail-new' } as never);
            // Bob took the address alice gave up.
            await st.updateGHII(ghii('bob'), { emailHash: 'mail-1' } as never);
            await st.updateGHII(ghii('carol'), { displayName: 'Carol, renamed after the backup' });
        });
        await restore(s, file);
        await on(s, async st => {
            expect(await st.getGHII(ghii('alice'))).toMatchObject({ passwordHash: 'alice-changed', totpSecret: 'totp-new', totpEnabled: true, emailHash: 'mail-new' });
            expect((await st.getGHII(ghii('bob')))?.emailHash).toBe('mail-1');
            // The data is the backup's, and a password nobody changed works.
            expect(await st.getGHII(ghii('carol'))).toMatchObject({ displayName: 'carol', passwordHash: 'carol-first' });
        });
    });

    it('a session that was signed out or removed stays ended, one that is live stays, and so does one made since', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice'); for (const id of ['s-out', 's-gone', 's-live']) await session(st, id, 'alice'); });
        const file = await backup(s);
        await on(s, async st => { await st.revokeSession('s-out'); await session(st, 's-new', 'alice'); await session(st, 's-new-out', 'alice'); await st.revokeSession('s-new-out'); });
        await sql(s, `DELETE FROM {Session|sessions} WHERE "sessionId" = 's-gone'`);
        const t = Object.fromEntries(await Promise.all(['s-out', 's-gone', 's-live', 's-new', 's-new-out'].map(async id => [id, await tokenOf('alice', id)] as const)));
        await restore(s, file);
        expect(await works(s, t['s-out'])).toBe(false);
        expect(await works(s, t['s-gone'])).toBe(false);
        expect(await works(s, t['s-live'])).toBe(true);
        expect(await works(s, t['s-new'])).toBe(true);
        expect(await works(s, t['s-new-out'])).toBe(false);
    });

    it('an agent that was removed comes back as a record, and its key and tokens open nothing', async () => {
        const s = await server(kind);
        const gaii = (name: string) => `${name}#${ghii('alice')}`;
        await on(s, async st => {
            await person(st, 'alice');
            for (const name of ['removed', 'rekeyed', 'kept', 'again']) {
                await agent(st, name, 'alice');
                await session(st, `s-${name}`, 'alice', gaii(name));
                await st.createOAuthRefreshToken({ tokenHash: `r-${name}`, clientId: 'client', gaii: gaii(name), owner: 'alice', roles: ['agent'], createdAt: LONG_AGO });
            }
            await st.setMemory({ key: 'notes.one', ownerGaii: gaii('removed'), value: { note: 'mine' }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: LONG_AGO, updatedAt: LONG_AGO } as never);
        });
        const token = Object.fromEntries(await Promise.all(['removed', 'rekeyed', 'kept', 'again'].map(async a => [a, await tokenOf('alice', `s-${a}`, gaii(a))] as const)));
        const file = await backup(s);
        await new Promise(done => setTimeout(done, 5));
        const cut = new Date().toISOString();
        await on(s, async st => {
            for (const a of ['removed', 'again']) {
                await st.deleteAgent(gaii(a));
                await st.deleteOAuthRefreshTokensByGaii(gaii(a));
            }
            await sql(s, `DELETE FROM {Session|sessions} WHERE "gaii" IN ('${gaii('removed')}', '${gaii('again')}')`);
            await agent(st, 'again', 'alice', cut, 'agent-key-of-the-new-one');
            await st.updateAgent(gaii('rekeyed'), { publicKey: 'agent-key-2', credentialsValidAfter: cut, defaultScopes: [] } as never);
            await st.deleteOAuthRefreshTokensByGaii(gaii('rekeyed'));
        });
        await restore(s, file);
        for (const [a, ok] of [['removed', false], ['rekeyed', false], ['again', false], ['kept', true]] as const) expect(await works(s, token[a]), a).toBe(ok);
        await on(s, async st => {
            const back = await st.getAgent(gaii('removed'));
            expect(back).toMatchObject({ displayName: 'removed', owner: 'alice' });
            expect(back?.publicKey).not.toBe('agent-key-1');
            expect((await st.getMemory(gaii('removed'), 'notes.one'))?.value).toEqual({ note: 'mine' });
            const rekeyed = await st.getAgent(gaii('rekeyed'));
            expect(rekeyed).toMatchObject({ publicKey: 'agent-key-2' });
            // The PostgreSQL provider reads an empty list as undefined; the backup held one permission.
            expect(rekeyed?.defaultScopes ?? []).toEqual([]);
            expect(await st.getAgent(gaii('again'))).toMatchObject({ publicKey: 'agent-key-of-the-new-one' });
            expect(await st.getAgent(gaii('kept'))).toMatchObject({ publicKey: 'agent-key-1', defaultScopes: ['memory:read'] });
            for (const a of ['removed', 'rekeyed', 'again']) expect(await st.getOAuthRefreshToken(`r-${a}`), a).toBeNull();
            expect(await st.getOAuthRefreshToken('r-kept')).toMatchObject({ gaii: gaii('kept') });
        });
        // Connected again, it works: a token made after the restore counts.
        await on(s, st => session(st, 's-after', 'alice', gaii('removed')));
        await new Promise(done => setTimeout(done, 5));
        expect(await works(s, await tokenOf('alice', 's-after', gaii('removed')))).toBe(true);
    });

    it('an account kept read only since the backup is read only after the restore, and one let write again writes', async () => {
        const s = await server(kind);
        await on(s, async st => {
            await person(st, 'alice'); await person(st, 'bob');
            await st.updateOwner('bob', { readOnlyAt: '2026-01-02T00:00:00.000Z', readOnlyBy: 'shop', readOnlyReason: 'The invoice is open.' });
        });
        const file = await backup(s);
        await on(s, async st => {
            await st.updateOwner('alice', { readOnlyAt: new Date().toISOString(), readOnlyBy: 'shop', readOnlyReason: 'The invoice is open.' });
            await st.updateOwner('bob', { readOnlyAt: null, readOnlyBy: null, readOnlyReason: null });
        });
        await restore(s, file);
        await on(s, async st => {
            expect(await st.getOwner('alice')).toMatchObject({ readOnlyBy: 'shop', readOnlyReason: 'The invoice is open.' });
            expect(await st.getOwner('bob')).toMatchObject({ readOnlyAt: null, readOnlyBy: null, readOnlyReason: null });
        });
    });

    it('an account the operator stopped stays stopped, a role taken away stays away, and one operator is left', async () => {
        const s = await server(kind);
        await on(s, async st => {
            await person(st, 'alice', { roles: ['owner', 'operator'] });
            await person(st, 'bob', { roles: ['owner', 'operator'] });
            await person(st, 'dave');
        });
        const file = await backup(s);
        await on(s, async st => { await st.updateOwner('bob', { roles: ['owner'] }); await st.updateOwner('dave', { disabledAt: new Date().toISOString(), disabledBy: 'alice' } as never); });
        await restore(s, file);
        await on(s, async st => {
            expect((await st.getOwner('alice'))?.roles).toContain('operator');
            expect((await st.getOwner('bob'))?.roles).toEqual(['owner']);
            expect(await st.getOwner('dave')).toMatchObject({ disabledBy: 'alice' });
            // The one who runs the server now came after the backup, so without alice nobody would.
            await person(st, 'erin', { roles: ['owner', 'operator'], createdAt: new Date().toISOString() });
            await st.updateOwner('alice', { roles: ['owner'] });
        });
        await restore(s, file);
        await on(s, async st => {
            expect(await st.getOwner('erin')).toBeNull();
            expect((await st.getOwner('alice'))?.roles).toContain('operator');
        });
    });

    /** Each kind of right: `[tables, the row, how it is ended, what the row is afterwards (null: it is not there)]`. */
    const A = ghii('alice');
    const rights: Array<{ what: string; t: [string, string]; row: Record<string, string | number | boolean | null>; end: string; after: Record<string, unknown> | null; at?: string }> = [
        { what: 'a personal access token that was deleted', t: ['PersonalAccessToken', 'personal_access_tokens'], row: { id: 'x', owner: 'alice', revoked: false }, end: 'DELETE', after: { revoked: true } },
        { what: 'an app that was disconnected', t: ['AppGrant', 'app_grants'], row: { grantId: 'x', owner: 'alice', app: 'alice/a.html', revoked: false, refreshTokenHash: 'h' }, end: '"revoked" = true, "refreshTokenHash" = NULL', after: { revoked: true, refreshTokenHash: null } },
        { what: 'an app grant that is gone', t: ['AppGrant', 'app_grants'], row: { grantId: 'x', owner: 'alice', app: 'alice/a.html', revoked: false, refreshTokenHash: 'h' }, end: 'DELETE', after: { revoked: true, refreshTokenHash: null } },
        { what: 'an ecosystem app that was revoked', t: ['EcosystemApp', 'ecosystem_apps'], row: { geai: `eco:x#${A}`, owner: 'alice', app: 'x', status: 'active' }, end: `"status" = 'revoked'`, after: { status: 'revoked' } },
        { what: 'an ecosystem app that was removed', t: ['EcosystemApp', 'ecosystem_apps'], row: { geai: `eco:x#${A}`, owner: 'alice', app: 'x', status: 'active' }, end: 'DELETE', after: { status: 'revoked' } },
        { what: 'a consent that was withdrawn', t: ['Consent', 'consents'], row: { id: 'x', ownerGaii: A, status: 'active' }, end: `"status" = 'revoked', "revokedAt" = '${LONG_AGO}'`, after: { status: 'revoked' } },
        { what: 'a secret share that was withdrawn', t: ['SecretShare', 'secret_shares'], row: { id: 'x', ownerGhii: A, status: 'ready', ciphertext: 'sealed' }, end: `"status" = 'revoked', "ciphertext" = NULL`, after: { status: 'revoked', ciphertext: null } },
        { what: 'a secret share that was removed after it closed', t: ['SecretShare', 'secret_shares'], row: { id: 'x', ownerGhii: A, status: 'ready', ciphertext: 'sealed' }, end: 'DELETE', after: { status: 'revoked', ciphertext: null } },
        { what: 'a passkey that was removed', t: ['Passkey', 'passkeys'], row: { id: 'x', owner: 'alice', ghii: A }, end: 'DELETE', after: null },
        { what: 'a vault device that was removed', t: ['VaultDeviceKey', 'vault_device_keys'], row: { ownerGhii: A, keyId: 'x' }, end: 'DELETE', after: null },
        { what: 'a connection to a service that was removed', t: ['Connection', 'connections'], row: { id: 'x', principal: A, status: 'active' }, end: 'DELETE', after: null },
        { what: 'a sign-in to an attached MCP server that was removed', t: ['McpUserCredential', 'mcp_user_credentials'], row: { serverId: 'x', ownerGhii: A }, end: 'DELETE', after: null },
        { what: 'an attached MCP server that was removed', t: ['McpServer', 'mcp_servers'], row: { id: 'x', ownerGhii: A, enabled: true }, end: 'DELETE', after: { enabled: false } },
        { what: 'a device that got notifications', t: ['PushSubscription', 'push_subscriptions'], row: { ownerName: 'alice', endpoint: 'https://push.example/x' }, end: 'DELETE', after: null },
        { what: 'an agent\'s event address that was removed', t: ['AgentV2PushConfig', 'agent_v2_push_configs'], row: { id: 'x', owner: 'alice' }, end: 'DELETE', after: null },
        { what: 'a permission to enrol agents that was withdrawn', t: ['AgentEnrolmentGrant', 'agent_enrolment_grants'], row: { id: 'x', owner: 'alice' }, end: 'DELETE', after: null },
        { what: 'an invitation that was cancelled', t: ['Invitation', 'invitations'], row: { id: 'x', invitedBy: A, status: 'pending' }, end: `"status" = 'cancelled'`, after: { status: 'cancelled' } },
        { what: 'a sender somebody blocked', t: ['ContactConsent', 'contact_consents'], row: { ownerGhii: A, contactId: 'x', state: 'accepted' }, end: `"state" = 'blocked'`, after: { state: 'blocked' } },
        { what: 'a contact who asked for no more mail', t: ['OutboundContact', 'outbound_contacts'], row: { id: 'x', ownerGhii: A, optedOut: false }, end: '"optedOut" = true', after: { optedOut: true } },
        { what: 'an app\'s outside party that signed out', t: ['AppParty', 'app_parties'], row: { uid: 'x', ownerGhii: A, status: 'active', epoch: 1, record: '{"keys":[1]}' }, end: `"epoch" = 2, "record" = '{"keys":[]}'`, after: { epoch: 2, record: '{"keys":[]}' } },
        { what: 'an app\'s outside party that was removed', t: ['AppParty', 'app_parties'], row: { uid: 'x', ownerGhii: A, status: 'active', epoch: 1, record: '{"keys":[1]}' }, end: 'DELETE', after: { status: 'stopped', epoch: 2 } },
        { what: 'a server that is no longer a peer', t: ['FederationPeer', 'federation_peers'], row: { nodeId: 'x', status: 'active' }, end: 'DELETE', after: null },
        { what: 'a single sign-on connection that was removed', t: ['SsoConnection', 'sso_connections'], row: { id: 'x' }, end: 'DELETE', after: null },
        { what: 'a computer that kept backups', t: ['Memory', 'memory'], row: { ownerGaii: `svc:${A}`, key: 'backup.computer.x', value: '{"token":"h"}' }, end: 'DELETE', after: { deleted: true } },
        { what: 'a receiver whose address was removed', t: ['Memory', 'memory'], row: { ownerGaii: `svc:${A}`, key: 'receivers.x', value: '{"token":"h"}' }, end: `"deletedAt" = '${LONG_AGO}'`, after: { deleted: true } },
    ];
    it('every other kind of right that ended stays ended, and one that did not is as in the backup', async () => {
        const s = await server(kind);
        await on(s, st => person(st, 'alice'));
        type Values = typeof rights[number]['row'];
        // Each right gets a name of its own for its row, and a second row that nobody ends.
        const cases = rights.map((one, i) => {
            const named = (id: string): Values => Object.fromEntries(Object.entries(one.row).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\bx\b/, id).replace('a.html', `${id}.html`) : v]));
            const [row, twin] = [named(`x${i}`), named(`y${i}`)];
            const table = `{${one.t[0]}|${one.t[1]}}`;
            const where = (r: Values) => Object.keys(r).filter(k => typeof r[k] === 'string' && /\b[xy]\d+\b/.test(r[k])).map(k => `"${k}" = '${String(r[k])}'`).join(' AND ');
            const read = async (r: Values) => {
                const [found] = await sql<Record<string, unknown>>(s, `SELECT * FROM ${table} WHERE ${where(r)}`);
                if (!found) return null;
                for (const k of Object.keys(r)) if (typeof r[k] === 'boolean') found[k] = found[k] === 1 || found[k] === true;
                return { ...found, deleted: found.deletedAt !== null && found.deletedAt !== undefined };
            };
            return { one, row, twin, table, where, read, untouched: null as unknown };
        });
        for (const c of cases) { await put(s, c.one.t, c.row); await put(s, c.one.t, c.twin); }
        const file = await backup(s);
        for (const c of cases) {
            c.untouched = await c.read(c.twin);
            await sql(s, c.one.end === 'DELETE' ? `DELETE FROM ${c.table} WHERE ${c.where(c.row)}` : `UPDATE ${c.table} SET ${c.one.end} WHERE ${c.where(c.row)}`);
        }
        await restore(s, file);
        const wrong: string[] = [];
        for (const c of cases) {
            const after = await c.read(c.row);
            const right = c.one.after === null ? after === null : after !== null && Object.entries(c.one.after).every(([k, v]) => (after as Record<string, unknown>)[k] === v);
            if (!right) wrong.push(c.one.what);
            expect(await c.read(c.twin), c.one.what).toEqual(c.untouched);
        }
        expect(wrong).toEqual([]);
    });

    it('permissions an owner took from an app stay away, and a passkey added since still signs in', async () => {
        const s = await server(kind);
        await on(s, async st => {
            await person(st, 'alice');
            await st.createAppGrant({ grantId: 'g', app: 'alice/a.html', appName: 'a', appOrigin: 'https://a.example', owner: 'alice', gaii: A, scopes: ['memory:read', 'memory:write'], refreshTokenHash: 'h1', createdAt: LONG_AGO, lastUsedAt: null, revoked: false });
        });
        const file = await backup(s);
        await sql(s, `UPDATE {AppGrant|app_grants} SET "scopes" = '${kind === 'sqlite' ? '["memory:read"]' : '{memory:read}'}', "refreshTokenHash" = 'h2'`);
        await on(s, st => st.createPasskey({ id: 'since', ghii: A, owner: 'alice', publicKey: 'p', counter: 3, transports: ['usb'], label: 'l', aaguid: '', backedUp: false, createdAt: new Date().toISOString(), lastUsedAt: null }));
        await restore(s, file);
        await on(s, async st => {
            expect(await st.getAppGrant('g')).toMatchObject({ scopes: ['memory:read'], refreshTokenHash: 'h2', revoked: false });
            expect(await st.getPasskey('since')).toMatchObject({ owner: 'alice', counter: 3, transports: ['usb'] });
        });
    });

    it('a name that is another account now: a token of its present holder opens nothing of the earlier one', async () => {
        const s = await server(kind);
        const gaii = `helper#${A}`;
        await on(s, async st => { await person(st, 'alice', { password: 'the-first-alice' }); await agent(st, 'helper', 'alice'); await session(st, 's-first', 'alice'); });
        const file = await backup(s);
        const first = await tokenOf('alice', 's-first');
        for (const t of ['Session|sessions', 'Agent|agents', 'Ghii|ghiis', 'Owner|owners']) await sql(s, `DELETE FROM {${t}}`);
        const second = new Date().toISOString();
        await on(s, async st => { await person(st, 'alice', { password: 'the-second-alice', createdAt: second }); await agent(st, 'helper', 'alice', second, 'agent-key-2'); await session(st, 's-second', 'alice'); await session(st, 's-helper', 'alice', gaii); });
        await new Promise(done => setTimeout(done, 5));
        const [mine, helper] = [await tokenOf('alice', 's-second'), await tokenOf('alice', 's-helper', gaii)];
        expect(await works(s, mine)).toBe(true);
        expect(await works(s, helper)).toBe(true);
        await new Promise(done => setTimeout(done, 5));
        await restore(s, file);
        expect(await works(s, mine)).toBe(false);
        expect(await works(s, helper)).toBe(false);
        // The first alice is back as the backup has her.
        expect(await works(s, first)).toBe(true);
        expect((await on(s, st => st.getGHII(A)))?.passwordHash).toBe('the-first-alice');
        expect((await on(s, st => st.getAgent(gaii)))?.publicKey).toBe('agent-key-1');
    });

    it('a new machine with an account of the same name: the agents of the old server stay connected', async () => {
        const [old, fresh] = [await server(kind), await server(kind)];
        const gaii = `helper#${A}`;
        try {
            await firstStart(old);
            await on(old, async st => {
                await person(st, 'alice', { password: 'the-old-server' });
                await agent(st, 'helper', 'alice');
                await session(st, 's-helper', 'alice', gaii);
                await st.createOAuthRefreshToken(refresh('r-old', LONG_AGO));
                await st.createPat(pat('pat-old', LONG_AGO));
            });
            // An agent's own token, and the access token of a connected AI program, which names no session.
            const mine = [await tokenOf('alice', 's-helper', gaii), await tokenOf('alice', undefined, gaii)];
            const file = await backup(old);
            await new Promise(done => setTimeout(done, 5));

            await firstStart(fresh);
            const now = new Date().toISOString();
            await on(fresh, async st => {
                await person(st, 'alice', { password: 'the-new-machine', roles: ['owner', 'operator'], createdAt: now });
                await agent(st, 'helper', 'alice', now, 'agent-key-2');
                await session(st, 's-setup', 'alice');
                await st.createOAuthRefreshToken(refresh('r-fresh', now));
            });
            const theirs = [await tokenOf('alice', 's-setup'), await tokenOf('alice', undefined, gaii)];
            for (const t of theirs) expect(await works(fresh, t)).toBe(true);
            await new Promise(done => setTimeout(done, 5));

            await restore(fresh, file);
            await start(fresh);
            for (const t of mine) expect(await works(fresh, t)).toBe(true);
            for (const t of theirs) expect(await works(fresh, t)).toBe(false);
            await on(fresh, async st => {
                const row = await st.getOAuthRefreshToken('r-old');
                expect(await grantCutRefusal(st, gaii, recordIssuedAt(row?.createdAt))).toMatchObject({ ok: true });
                expect(await st.getOAuthRefreshToken('r-fresh')).toBeNull();
                expect(await st.getPatByHash('pat-old')).toMatchObject({ id: 'pat-old', revoked: false });
                expect(await st.getAgent(gaii)).toMatchObject({ publicKey: 'agent-key-1' });
                expect((await st.getGHII(A))?.passwordHash).toBe('the-old-server');
            });
        } finally { await initNodeKeys(key.publicKey, key.privateKey); }
    });

    it.each([['with the same node key', false], ['whose node key was replaced since the backup', true]])('a name with a new holder on the same server, %s: the tokens of the new holder end', async (_, replaced) => {
        const s = await server(kind);
        const gaii = `helper#${A}`;
        try {
            await firstStart(s);
            await on(s, async st => { await person(st, 'bob'); await person(st, 'alice'); await agent(st, 'helper', 'alice'); });
            const file = await backup(s);
            for (const t of ['Agent|agents', 'Ghii|ghiis', 'Owner|owners']) await sql(s, `DELETE FROM {${t}} WHERE ${t.startsWith('Owner') ? '"name"' : t.startsWith('Ghii') ? '"ownerName"' : '"owner"'} = 'alice'`);
            const second = new Date().toISOString();
            await on(s, async st => {
                await person(st, 'alice', { createdAt: second });
                await agent(st, 'helper', 'alice', second, 'agent-key-2');
                // What is stored and looked up, not signed.
                await st.createOAuthRefreshToken(refresh('r-second', second));
                await st.createPat(pat('pat-second', second));
            });
            await new Promise(done => setTimeout(done, 5));
            const helper = await tokenOf('alice', undefined, gaii);
            expect(await works(s, helper)).toBe(true);
            await new Promise(done => setTimeout(done, 5));
            if (replaced) await firstStart(s);
            await restore(s, file);
            await start(s);
            expect(await works(s, helper)).toBe(false);
            await on(s, async st => {
                expect(await st.getOAuthRefreshToken('r-second')).toBeNull();
                expect(await st.getPatByHash('pat-second')).toBeNull();
            });
        } finally { await initNodeKeys(key.publicKey, key.privateKey); }
    });

    it('going back to the copy the restore made loses nothing that was made in between', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice'); await agent(st, 'early', 'alice'); });
        const file = await backup(s);
        await new Promise(done => setTimeout(done, 5));
        const since = new Date().toISOString();
        await on(s, async st => {
            await agent(st, 'since', 'alice', since, 'since-key');
            await st.createPat({ id: 'pat-since', tokenHash: 'pat-since', label: 'l', owner: 'alice', scopes: [], grantOwner: false, grantOperator: false, readOwnerData: false, gaii: A, createdAt: since, expiresAt: null, lastUsedAt: null, revoked: false, parentId: null });
            await st.deleteAgent(`early#${A}`);
        });
        const done = await restore(s, file);
        expect(await on(s, st => st.getAgent(`since#${A}`))).toBeNull();
        // Meanwhile the password is changed: that is newer than the copy.
        await new Promise(r => setTimeout(r, 5));
        await on(s, st => st.updateGHII(A, { passwordHash: 'after-the-restore', updatedAt: new Date().toISOString() } as never));
        await restore(s, join(backupDir(s.config), done.safety_copy!));
        await on(s, async st => {
            expect(await st.getAgent(`since#${A}`)).toMatchObject({ publicKey: 'since-key' });
            expect((await st.getAgent(`since#${A}`))?.credentialsValidAfter ?? null).toBeNull();
            expect((await st.getPatByHash('pat-since'))?.id).toBe('pat-since');
            expect(await st.getAgent(`early#${A}`)).toBeNull();
            expect((await st.getGHII(A))?.passwordHash).toBe('after-the-restore');
        });
    });

    it('a move that was tried before: the second backup of the old server comes whole', async () => {
        const old = await server(kind);
        const fresh = await server(kind);
        await on(old, async st => { await person(st, 'alice'); await agent(st, 'early', 'alice'); });
        await restore(fresh, await backup(old));
        await new Promise(done => setTimeout(done, 5));
        await on(old, async st => {
            await agent(st, 'since', 'alice', new Date().toISOString(), 'since-key');
            await st.updateGHII(A, { passwordHash: 'changed-on-the-old-one', updatedAt: new Date().toISOString() } as never);
            await st.updateAgent(`early#${A}`, { publicKey: 'early-key-2' } as never);
        });
        await restore(fresh, await backup(old));
        await on(fresh, async st => {
            expect((await st.getGHII(A))?.passwordHash).toBe('changed-on-the-old-one');
            expect(await st.getAgent(`since#${A}`)).toMatchObject({ publicKey: 'since-key' });
            expect(await st.getAgent(`early#${A}`)).toMatchObject({ publicKey: 'early-key-2' });
        });
    });

    it('works when one of the two databases lacks a table or a column the other has', async () => {
        const s = await server(kind);
        await on(s, async st => { await person(st, 'alice'); await session(st, 's-out', 'alice'); });
        const file = await backup(s);
        await on(s, async st => { await st.revokeSession('s-out'); await st.updateGHII(A, { passwordHash: 'alice-changed' } as never); });
        // The present database is of an older version: no passkeys, and no key for quantum computers.
        await sql(s, 'DROP TABLE {Passkey|passkeys}');
        await sql(s, 'ALTER TABLE {Agent|agents} DROP COLUMN "pqPublicKey"');
        await restore(s, file);
        expect(await works(s, await tokenOf('alice', 's-out'))).toBe(false);
        expect((await on(s, st => st.getGHII(A)))?.passwordHash).toBe('alice-changed');
        // The other way round: the backup is the older one.
        await sql(s, 'DROP TABLE {Passkey|passkeys}');
        const older = await backup(s);
        await on(s, st => st.updateGHII(A, { passwordHash: 'alice-again' } as never));
        await restore(s, older);
        expect((await on(s, st => st.getGHII(A)))?.passwordHash).toBe('alice-again');
    });
});
