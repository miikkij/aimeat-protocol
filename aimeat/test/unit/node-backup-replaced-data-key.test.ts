/**
 * @file test/unit/node-backup-replaced-data-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A restore that writes the backup's data key over the present one: a secret sealed with the
 *   present key opens with nothing afterwards, so the backup's stands in its place
 *   (services/node-backup/restore.ts secretOpens, storage/backup/ended-rights-apply.ts), on SQLite,
 *   and on PostgreSQL when DATABASE_URL is set.
 *
 *   Attack on the use: the data key was replaced after the backup; a person with two-step sign-in signs in
 *   after the restore, and a connected account, an attached MCP server, a personal MCP sign-in, an agent's
 *   webhook and its delivery target open. A secret is never moved to an address it was not made for.
 *   Usage: everything else that changed since stays in force, and with a key that stays (the same key, the
 *   second key, the older key of `aimeat init`) or with a value stored in clear the present one is kept.
 * @usage cd aimeat && pnpm exec vitest run test/unit/node-backup-replaced-data-key.test.ts
 *   cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely node_modules/vitest/vitest.mjs run test/unit/node-backup-replaced-data-key.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A present secret that opens with no key gives way to the backup's also when this restore writes no key.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Secret, TOTP } from 'otpauth';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { GHIIRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { connectForBackup } from '../../src/storage/backup/pg-backup.js';
import { createBackup } from '../../src/services/node-backup/create.js';
import { restoreFromFile } from '../../src/services/node-backup/restore.js';
import { parseEnvFile } from '../../src/services/node-backup/internal/settings.js';
import { decrypt, encrypt, getEncryptionKey } from '../../src/services/encryption.js';
import { openPushSecret, openWebhookSecret, sealPushSecret, sealWebhookSecret } from '../../src/services/agent-messages/outbound-secrets.js';
import { totpConfigOf, validateTotpCode } from '../../src/services/sign-in/totp.js';
import { logger } from '../../src/utils/logger.js';

requirePostgresWhenAsked('node-backup-replaced-data-key');

const dir = mkdtempSync(join(tmpdir(), 'aimeat-data-key-'));
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-datakey-unit-001';
const LONG_AGO = '2026-11-01T00:00:00.000Z';
type Kind = 'sqlite' | 'postgres-kysely';
const kinds: Kind[] = PG_URL ? ['sqlite', 'postgres-kysely'] : ['sqlite'];
const databases: string[] = [];
const ghii = (name: string) => `${name}@${NODE}`;
const A = ghii('alice');
const STAR = `star#${A}`;
const newKey = () => randomBytes(32).toString('hex');

/** The data keys as the operator sets them. */
interface Keys { key?: string; second?: string; current?: '0' | '1'; totp?: string }
interface Server { kind: Kind; home: string; dbUrl: string | null; config: AimeatConfig; envFile: string; env: Record<string, string | undefined> }

/** Set the keys in .env and start the server again with them. */
function setKeys(s: Omit<Server, 'config' | 'env'>, k: Keys): Server {
    const names: Array<[string, string | undefined]> = [['AIMEAT_NODE_ID', NODE], ['AIMEAT_ENCRYPTION_KEY', k.key], ['AIMEAT_ENCRYPTION_KEY_1', k.second], ['AIMEAT_ENCRYPTION_KEY_CURRENT', k.current], ['AIMEAT_TOTP_ENCRYPTION_KEY', k.totp]];
    writeFileSync(s.envFile, names.filter(([, v]) => v).map(([n, v]) => `${n}=${v}\n`).join(''));
    return started(s);
}
function started(s: Omit<Server, 'config' | 'env'>): Server {
    const env = parseEnvFile(readFileSync(s.envFile, 'utf8'));
    const config = {
        nodeId: NODE, storageProvider: s.kind, sqlitePath: join(s.home, 'node.db'), dbUrl: s.dbUrl, backupDir: join(s.home, 'backups'), nodeKeyPath: join(s.home, 'node-key.json'), fileStore: 'database',
        encryptionKey: env.AIMEAT_ENCRYPTION_KEY ?? null, encryptionKey1: env.AIMEAT_ENCRYPTION_KEY_1 ?? null, encryptionKeyCurrent: Number(env.AIMEAT_ENCRYPTION_KEY_CURRENT ?? 0), totpSecretEncryptionKey: env.AIMEAT_TOTP_ENCRYPTION_KEY ?? null,
        totpIssuer: 'AIMEAT', totpPeriod: 30, totpWindow: 1, totpBackupCodeCount: 10,
    } as unknown as AimeatConfig;
    return { ...s, env, config };
}
let n = 0;
async function server(kind: Kind, keys: Keys): Promise<Server> {
    const home = join(dir, `server-${n++}`);
    mkdirSync(home, { recursive: true });
    let dbUrl: string | null = null;
    if (kind === 'postgres-kysely') {
        const name = `bkp_datakey_${process.pid}_${n}`;
        const admin = await connectForBackup(PG_URL);
        try { await admin.query(`CREATE DATABASE ${name}`); } finally { await admin.end(); }
        databases.push(name);
        const u = new URL(PG_URL);
        u.pathname = `/${name}`;
        dbUrl = u.toString();
    }
    return setKeys({ kind, home, dbUrl, envFile: join(home, '.env') }, keys);
}
async function on<T>(s: Server, fn: (st: Storage) => Promise<T>): Promise<T> {
    const st = await createStorage({ provider: s.kind, sqlitePath: s.config.sqlitePath, dbUrl: s.config.dbUrl ?? undefined });
    try { return await fn(st); } finally { await (st as unknown as { close?: () => unknown }).close?.(); }
}
let files = 0;
const backup = async (s: Server) => { const path = join(dir, `b${files++}.aimeat-backup`); await createBackup(s.config, { path, envFile: s.envFile, env: s.env }); return path; };
/** Restore, and answer the server as it starts afterwards: with the keys its .env has then. */
async function restore(s: Server, path: string): Promise<Server> {
    await restoreFromFile(s.config, { path, envFile: s.envFile, writeEnvTo: s.envFile, env: { ...s.env }, say: () => { /* quiet */ } });
    return started(s);
}

const seal = (s: Server, plain: string) => encrypt(plain, getEncryptionKey(s.config)!);
const opened = (s: Server, stored: string) => decrypt(stored, getEncryptionKey(s.config)!);
const newSecret = () => new Secret({ size: 20 }).base32;
/** Does a code from the authenticator app that holds `secret` pass the server's own check. */
const signsIn = (s: Server, g: GHIIRecord | null, secret: string) =>
    validateTotpCode(g!.totpSecret!, new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate(), totpConfigOf(s.config)).valid;
const code = (word: string) => createHash('sha256').update(word).digest('hex');

async function person(st: Storage, name: string, totpSecret?: string): Promise<void> {
    await st.createOwner({ name, publicKey: 'pk', roles: ['owner'], createdAt: LONG_AGO });
    await st.createGHII({
        username: name, nodeId: NODE, ghii: ghii(name), displayName: name, passwordHash: `${name}-first`, verificationLevel: 0, ownerName: name, createdAt: LONG_AGO, updatedAt: LONG_AGO,
        totpEnabled: totpSecret !== undefined, totpSecret, totpBackupCodes: totpSecret ? [code('one'), code('two')] : undefined,
    } as never);
}
const change = (st: Storage, name: string, values: Record<string, unknown>) => st.updateGHII(ghii(name), { ...values, updatedAt: new Date().toISOString() } as never);
const target = (s: Server, id: string, url: string, token: string, credentials: string) => ({
    id, principal: STAR, taskId: null, owner: 'alice', url, token: sealPushSecret(s.config, id, 'token', token), authSchemes: ['Bearer'], authCredentials: sealPushSecret(s.config, id, 'credentials', credentials),
    createdAt: LONG_AGO, updatedAt: new Date().toISOString(), lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
});

afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
    if (databases.length) {
        const admin = await connectForBackup(PG_URL);
        try { for (const d of databases) await admin.query(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`); } finally { await admin.end(); }
    }
    rmSync(dir, { recursive: true, force: true });
});

describe.each(kinds)('a restore that writes the data key over on %s', (kind) => {
    it('a person with two-step sign-in signs in, with the present password', async () => {
        const [first, second, third] = [newKey(), newKey(), newKey()];
        const secrets = { alice: newSecret(), bob: newSecret(), carol: newSecret() };
        let s = await server(kind, { key: first });
        await on(s, async st => {
            await person(st, 'alice', seal(s, secrets.alice));
            for (const name of ['bob', 'carol', 'dave', 'erin', 'frank']) await person(st, name, seal(s, newSecret()));
        });
        const file = await backup(s);
        // Replaced twice: the second key, and then slot 0 again with a new value.
        s = setKeys(s, { key: third, second, current: '1' });
        const underSecond = seal(s, secrets.bob);
        expect(underSecond).toMatch(/^v3u:1:/);
        s = setKeys(s, { key: third, second, current: '0' });
        await on(s, async st => {
            await change(st, 'alice', { passwordHash: 'alice-changed', totpSecret: seal(s, secrets.alice), totpBackupCodes: [code('two')], totpFailedAttempts: 2 });
            await change(st, 'bob', { totpSecret: underSecond });
            await change(st, 'carol', { totpSecret: secrets.carol });
            await change(st, 'dave', { totpEnabled: false, totpSecret: null, totpBackupCodes: null });
            await change(st, 'erin', { totpEnabled: false, totpSecret: seal(s, newSecret()) });
        });
        const warned = vi.spyOn(logger, 'warn');
        s = await restore(s, file);
        expect(s.env).toMatchObject({ AIMEAT_ENCRYPTION_KEY: first, AIMEAT_ENCRYPTION_KEY_1: second });
        await on(s, async st => {
            const alice = await st.getGHII(A);
            expect(alice).toMatchObject({ passwordHash: 'alice-changed', totpEnabled: true, totpFailedAttempts: 2, totpBackupCodes: [code('one'), code('two')] });
            expect(signsIn(s, alice, secrets.alice)).toBe(true);
            // Sealed under the second key, which stays, and stored in clear: the present ones are in force.
            expect(signsIn(s, await st.getGHII(ghii('bob')), secrets.bob)).toBe(true);
            expect(signsIn(s, await st.getGHII(ghii('carol')), secrets.carol)).toBe(true);
            // Taken off since, and taken off with a new setup begun: neither is on again.
            expect((await st.getGHII(ghii('dave')))?.totpEnabled).toBe(false);
            expect((await st.getGHII(ghii('dave')))?.totpSecret ?? null).toBeNull();
            expect((await st.getGHII(ghii('erin')))?.totpEnabled).toBe(false);
        });
        const said = warned.mock.calls.filter(([line]) => /data key/.test(String(line)));
        expect(said).toHaveLength(1);
        expect((said[0] as unknown[])[1]).toEqual({ rows: 1, kinds: { Ghii: 1 } });
    });

    it('connected accounts, MCP servers and what is sent to an agent\'s receivers open', async () => {
        let s = await server(kind, { key: newKey() });
        await on(s, async st => {
            await person(st, 'alice');
            await st.createConnection({
                id: 'c', principal: A, mode: 'user', provider: 'mail', instance: null, accountLabel: 'alice', externalId: 'x', credential: seal(s, 'mail-first'), credentialShape: 'oauth2',
                scopes: ['read', 'send'], expiresAt: '2026-11-02T00:00:00.000Z', status: 'active', lastOkAt: null, lastError: null, createdAt: LONG_AGO, updatedAt: LONG_AGO,
            } as never);
            await st.createMcpServer({
                id: 'm', slug: 'notes', title: 'Notes', description: '', ownership: 'owner', ownerGhii: A, organismId: null, ws: null, createdBy: A, transport: { kind: 'http', url: 'https://mcp.example/mcp' },
                auth: 'oauth', credential: seal(s, 'mcp-first'), credentialShape: 'oauth2', expiresAt: null, providerClientId: null, callerIdentity: 'node-credential', exposure: 'gateway', toolCache: [], toolCacheHash: 'h',
                lastListedAt: null, availability: null, allowlist: [], price: null, directory: { listed: false, visibility: 'private', tags: [] }, enabled: true, status: 'active', lastOkAt: null, lastError: null, createdAt: LONG_AGO, updatedAt: LONG_AGO,
            } as never);
            await st.putMcpUserCredential('m', A, seal(s, 'mine-first'), null);
            await st.createAgent({ name: 'star', owner: 'alice', gaii: STAR, displayName: 'star', capabilities: [], publicKey: 'k1', trustScore: 0, morselBalance: 0, createdAt: LONG_AGO, lastSeen: LONG_AGO, webhookUrl: 'https://alice.example/hook', webhookSecret: sealWebhookSecret(s.config, STAR, 'hook-first'), webhookEnabled: true } as never);
            for (const id of ['p-same', 'p-moved']) await st.upsertAgentV2PushConfig(target(s, id, `https://alice.example/${id}`, 'token-first', 'credentials-first') as never);
        });
        const file = await backup(s);
        s = setKeys(s, { key: newKey() });
        await on(s, async st => {
            await st.updateConnectionCredential('c', seal(s, 'mail-now'), '2026-12-02T00:00:00.000Z', ['read']);
            await st.updateMcpServerCredential('m', seal(s, 'mcp-now'), '2026-12-02T00:00:00.000Z');
            await st.putMcpUserCredential('m', A, seal(s, 'mine-now'), '2026-12-02T00:00:00.000Z');
            await st.setMcpUserCredentialStatus('m', A, 'needs_reauth', 'sign in again');
            await st.updateAgent(STAR, { publicKey: 'k2', webhookSecret: sealWebhookSecret(s.config, STAR, 'hook-now') } as never);
            await st.upsertAgentV2PushConfig(target(s, 'p-same', 'https://alice.example/p-same', 'token-now', 'credentials-now') as never);
            await st.upsertAgentV2PushConfig(target(s, 'p-moved', 'https://elsewhere.example/', 'token-now', 'credentials-now') as never);
        });
        s = await restore(s, file);
        await on(s, async st => {
            const c = (await st.getConnection('c'))!;
            expect(opened(s, c.credential)).toBe('mail-first');
            // The credential goes with its expiry; a permission taken away since stays away.
            expect(c).toMatchObject({ status: 'active', scopes: ['read'] });
            expect(Date.parse(c.expiresAt!)).toBe(Date.parse('2026-11-02T00:00:00.000Z'));
            const m = (await st.getMcpServer('m'))!;
            expect([opened(s, m.credential!), m.expiresAt]).toEqual(['mcp-first', null]);
            const mine = (await st.getMcpUserCredential('m', A))!;
            expect([opened(s, mine.credential), mine.expiresAt, mine.status]).toEqual(['mine-first', null, 'active']);
            const star = (await st.getAgent(STAR))!;
            expect(star.publicKey).toBe('k2');
            expect(openWebhookSecret(s.config, STAR, star.webhookSecret!)).toBe('hook-first');
            const same = (await st.getAgentV2PushConfig('alice', 'p-same'))!;
            expect(openPushSecret(s.config, 'p-same', 'token', same.token)).toEqual({ ok: true, value: 'token-first' });
            expect(openPushSecret(s.config, 'p-same', 'credentials', same.authCredentials)).toEqual({ ok: true, value: 'credentials-first' });
            // Another address now: the old address's credentials are not for it. Nothing is sent until its owner sets them again.
            const moved = (await st.getAgentV2PushConfig('alice', 'p-moved'))!;
            expect(moved.url).toBe('https://elsewhere.example/');
            expect(openPushSecret(s.config, 'p-moved', 'credentials', moved.authCredentials).ok).toBe(false);
        });
    });

    it('no key is written over: a secret that opens is the present one, and one that opens with nothing gives way to a backup\'s that opens', async () => {
        const [key, totp] = [newKey(), newKey()];
        const [secret, secretOfBob] = [newSecret(), newSecret()];
        // The same key, then the data key of today added to a server that ran on the older one.
        for (const [before, after] of [[{ key }, { key }], [{ totp }, { key, totp }]] as Array<[Keys, Keys]>) {
            let s = await server(kind, before);
            const lost = `v2:${'0'.repeat(24)}:${'0'.repeat(32)}:00`;
            await on(s, async st => { await person(st, 'alice', seal(s, newSecret())); await person(st, 'bob', seal(s, secretOfBob)); await person(st, 'carol', `${lost}11`); });
            const file = await backup(s);
            s = setKeys(s, after);
            await on(s, async st => { await change(st, 'alice', { totpSecret: seal(s, secret), totpBackupCodes: [code('new')] }); for (const name of ['bob', 'carol']) await change(st, name, { totpSecret: lost }); });
            s = await restore(s, file);
            await on(s, async st => {
                const alice = await st.getGHII(A);
                expect(signsIn(s, alice, secret)).toBe(true);
                expect(alice?.totpBackupCodes).toEqual([code('new')]);
                expect(signsIn(s, await st.getGHII(ghii('bob')), secretOfBob)).toBe(true);
                // Neither side's opens, so there is nothing to win: the present one stays.
                expect((await st.getGHII(ghii('carol')))?.totpSecret).toBe(lost);
            });
        }
    });

    it('a server with the older key only: that key written over, and that key kept beside a new data key', async () => {
        const [totp, secrets] = [newKey(), { alice: newSecret(), bob: newSecret() }];
        let s = await server(kind, { totp });
        await on(s, st => person(st, 'alice', seal(s, secrets.alice)));
        const only = await backup(s);
        s = setKeys(s, { totp: newKey() });
        await on(s, st => change(st, 'alice', { totpSecret: seal(s, newSecret()), passwordHash: 'alice-changed' }));
        s = await restore(s, only);
        expect(s.env.AIMEAT_TOTP_ENCRYPTION_KEY).toBe(totp);
        await on(s, async st => {
            expect(signsIn(s, await st.getGHII(A), secrets.alice)).toBe(true);
            expect((await st.getGHII(A))?.passwordHash).toBe('alice-changed');
        });

        // The data key is written over here, and the older key that sealed bob's stays the same.
        const older = seal(s, secrets.bob);
        s = setKeys(s, { key: newKey(), totp });
        await on(s, async st => { await change(st, 'alice', { totpSecret: seal(s, secrets.alice) }); await person(st, 'bob', seal(s, newSecret())); });
        const both = await backup(s);
        s = setKeys(s, { key: newKey(), totp });
        await on(s, async st => { await change(st, 'alice', { totpSecret: seal(s, newSecret()) }); await change(st, 'bob', { totpSecret: older }); });
        s = await restore(s, both);
        await on(s, async st => {
            expect(signsIn(s, await st.getGHII(A), secrets.alice)).toBe(true);
            expect(signsIn(s, await st.getGHII(ghii('bob')), secrets.bob)).toBe(true);
        });
    });
});
