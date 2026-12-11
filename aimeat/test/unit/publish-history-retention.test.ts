/**
 * @file publish-history-retention.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The publish history of outbound connections does not outlive what it belongs to.
 *   1. An account erasure deletes the publish attempts and metric samples of the person's own
 *      connections (a calendar event's row held its title and time after the connection was gone),
 *      while an attempt the person made on somebody else's shared connection stays for that owner.
 *   2. The retention sweep deletes finished attempts older than the window with their samples, and
 *      keeps a recent one and one still held.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/publish-history-retention.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-11 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type pg from 'pg';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { PublishStatus } from '../../src/models/connection-schemas.js';
import { runPublishHistoryPrune } from '../../src/services/connections/publish-prune.js';
import type { AimeatConfig } from '../../src/config.js';

requirePostgresWhenAsked('publish-history-retention');

const SQLITE_PATH = `./test/.publish-history-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-pubhistory-001';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

interface SqliteHandle { prepare(sql: string): { run(...a: unknown[]): unknown } }
const sqliteDb = (s: Storage): SqliteHandle => (s as unknown as { db: SqliteHandle }).db;
const pgPool = (s: Storage): pg.Pool => (s as unknown as { pool: pg.Pool }).pool;

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) {
        const p = SQLITE_PATH + suffix;
        if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
    }
});

async function connection(s: Storage, principal: string, mode: 'personal' | 'shared' = 'personal'): Promise<string> {
    const id = `conn-${randomUUID()}`;
    const at = new Date().toISOString();
    await s.createConnection({
        id, principal, mode, provider: 'google-calendar-write', instance: null, accountLabel: 'cal',
        externalId: `ext-${randomUUID()}`, credential: 'ciphertext', credentialShape: 'oauth2', scopes: [],
        expiresAt: null, status: 'active', lastOkAt: null, lastError: null, createdAt: at, updatedAt: at,
        providerClientId: null,
    });
    return id;
}

/** An attempt with one metric sample, its status set, and its updatedAt moved to `updatedAt`. */
async function attempt(p: Provider, connectionId: string, publisher: string, status: PublishStatus, updatedAt?: string): Promise<string> {
    const id = `att-${randomUUID()}`;
    await p.storage.openPublishAttempt({
        id, idempotencyKey: `idem-${randomUUID()}`, publisher, connectionId, delegationId: null,
        storageKey: 'calendar-event:Doctor, Tue 14:00', status,
    });
    await p.storage.addPublishMetric({
        id: `m-${randomUUID()}`, attemptId: id, fetchedAt: new Date().toISOString(),
        impressions: null, likes: 1, comments: null, shares: null, raw: {},
    });
    if (updatedAt) {
        if (p.name === 'sqlite') sqliteDb(p.storage).prepare('UPDATE publish_attempts SET updatedAt = ? WHERE id = ?').run(updatedAt, id);
        else await pgPool(p.storage).query('UPDATE "PublishAttempt" SET "updatedAt" = $1 WHERE id = $2', [updatedAt, id]);
    }
    return id;
}

const exists = async (s: Storage, id: string): Promise<boolean> => (await s.getPublishAttempt(id)) !== undefined;
const samples = async (s: Storage, id: string): Promise<number> => (await s.listPublishMetrics(id)).length;

describe('publish history', () => {
    it('an account erasure deletes the history of the person\'s own connections and keeps another owner\'s', async () => {
        for (const p of provs) {
            const s = p.storage;
            const owner = `pub${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
            const ghii = `${owner}@${NODE}`;
            const other = `carol${Date.now().toString(36)}@${NODE}`;
            const at = new Date().toISOString();
            await s.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
            await s.createGHII({
                username: owner, nodeId: NODE, ghii, displayName: owner, verificationLevel: 0,
                ownerName: owner, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
            } as never);

            const own = await attempt(p, await connection(s, ghii), ghii, 'done');
            const onShared = await attempt(p, await connection(s, other, 'shared'), ghii, 'done');
            const othersOwn = await attempt(p, await connection(s, other), other, 'done');

            await s.deleteOwner(owner);

            expect(await exists(s, own), `${p.name}: the attempt on the person's own connection survived`).toBe(false);
            expect(await samples(s, own), `${p.name}: its metric samples survived`).toBe(0);
            const kept = await s.getPublishAttempt(onShared);
            expect(kept, `${p.name}: the attempt on another owner's shared connection went`).toBeDefined();
            expect(kept!.publisher, `${p.name}: it still names the erased person`).toMatch(/^erased:/);
            expect(await exists(s, othersOwn), `${p.name}: another person's own history changed`).toBe(true);
            expect(await samples(s, othersOwn)).toBe(1);
        }
    }, 120_000);

    it('the retention sweep deletes finished attempts past the window and keeps recent and waiting ones', async () => {
        for (const p of provs) {
            const s = p.storage;
            const principal = `dave${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}@${NODE}`;
            const conn = await connection(s, principal);
            const old = new Date(Date.now() - 400 * 86_400_000).toISOString();
            const oldDone = await attempt(p, conn, principal, 'done', old);
            const oldFailed = await attempt(p, conn, principal, 'failed', old);
            const oldHeld = await attempt(p, conn, principal, 'held', old);
            const recentDone = await attempt(p, conn, principal, 'done');

            const removed = await runPublishHistoryPrune({ connectPublishHistoryRetentionDays: 365 } as AimeatConfig, s);

            expect(removed, `${p.name}: removed count`).toBeGreaterThanOrEqual(2);
            expect(await exists(s, oldDone), `${p.name}: an old finished attempt stayed`).toBe(false);
            expect(await samples(s, oldDone), `${p.name}: its samples stayed`).toBe(0);
            expect(await exists(s, oldFailed)).toBe(false);
            expect(await exists(s, oldHeld), `${p.name}: a held attempt was deleted`).toBe(true);
            expect(await exists(s, recentDone), `${p.name}: a recent attempt was deleted`).toBe(true);
            expect(await samples(s, recentDone)).toBe(1);
        }
    }, 120_000);
});
