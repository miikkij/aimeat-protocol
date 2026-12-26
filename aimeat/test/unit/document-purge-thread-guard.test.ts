/**
 * @file test/unit/document-purge-thread-guard.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bin sweep removes a workspace document's comment thread only when no copy of that
 *   document is left, live or in the bin (services/workspace/operations/document-purge.ts).
 *   1. A copy still in the bin keeps the thread, also when more than 100 newer bin rows share the
 *      document's key prefix.
 *   2. A purged key that names another document's id before a dot does not take the thread of the
 *      document whose `.latest` is live.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/document-purge-thread-guard.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (change-prover run).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type pg from 'pg';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { sweepMemoryBin } from '../../src/services/memory-bin-sweep.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';

requirePostgresWhenAsked('document-purge-thread-guard');

const SQLITE_PATH = `./test/.document-purge-guard-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-docpurge-001';
const BOB = `bob@${NODE}`;
const ALICE = `alice@${NODE}`;
const CAROL = `carol@${NODE}`;
const DAY = 86_400_000;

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

async function put(s: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    const at = new Date().toISOString();
    await s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}

/** Into the bin, with its tombstone moved to `at`. */
async function binAt(p: Provider, ownerGaii: string, key: string, at: Date): Promise<void> {
    expect(await p.storage.deleteMemory(ownerGaii, key)).toBeTruthy();
    if (p.name === 'sqlite') sqliteDb(p.storage).prepare('UPDATE memory SET deletedAt = ? WHERE ownerGaii = ? AND key = ?').run(at.toISOString(), ownerGaii, key);
    else await pgPool(p.storage).query('UPDATE "Memory" SET "deletedAt" = $1 WHERE "ownerGaii" = $2 AND key = $3', [at, ownerGaii, key]);
}

/** A workspace whose manifest declares one document space `notes` (namespace `notes`). */
async function workspace(s: Storage): Promise<{ org: string; ws: string; root: string }> {
    const org = `org-${randomUUID().slice(0, 8)}`;
    const ws = `ws-${randomUUID().slice(0, 8)}`;
    const root = `organism.${org}.w.${ws}`;
    await put(s, organismNamespace(org), `${root}.meta.manifest`, { name: 'Notes', objectTypes: [{ name: 'notes', namespace: 'notes', kind: 'document' }] });
    return { org, ws, root };
}

const sweep = (s: Storage) => sweepMemoryBin(s, { memoryDeleteGraceDays: 7, nodeId: NODE } as AimeatConfig);

describe('the comment thread of a purged document', () => {
    it('stays while a copy of the document is still in the bin, also behind 100 newer bin rows under the same prefix', async () => {
        for (const p of provs) {
            const s = p.storage;
            const { root } = await workspace(s);
            const now = Date.now();
            // doc-1: alice's draft went to the bin long ago, bob's published copy two days ago (restorable).
            await put(s, ALICE, `${root}.notes.doc-1.draft`, { title: 'one' });
            await put(s, BOB, `${root}.notes.doc-1.latest`, { title: 'one' });
            const comment = `${root}.meta.comments.notes~doc-1.c-${randomUUID().slice(0, 6)}`;
            await put(s, CAROL, comment, { body: 'About one', space: 'notes', instanceId: 'doc-1' });
            await binAt(p, ALICE, `${root}.notes.doc-1.draft`, new Date(now - 10 * DAY));
            await binAt(p, BOB, `${root}.notes.doc-1.latest`, new Date(now - 2 * DAY));
            // doc-10, a sibling whose key starts with doc-1: its history went to the bin yesterday.
            for (let n = 1; n <= 100; n++) {
                await put(s, BOB, `${root}.notes.doc-10.version.${n}`, { title: 'ten', n });
                await binAt(p, BOB, `${root}.notes.doc-10.version.${n}`, new Date(now - DAY + n * 1000));
            }
            await sweep(s);
            const binned = await s.listAllDeletedMemory({ prefix: `${root}.notes.doc-1.latest`, limit: 10 });
            expect(binned.items.map(r => r.key), `${p.name}: doc-1.latest is still restorable`).toContain(`${root}.notes.doc-1.latest`);
            expect(await s.getMemory(CAROL, comment), `${p.name}: the thread of doc-1, whose published copy is still in the bin`).not.toBeNull();
        }
    }, 120_000);

    it('stays for a document whose published copy is live when a dotted key under its id is purged', async () => {
        for (const p of provs) {
            const s = p.storage;
            const { root } = await workspace(s);
            await put(s, BOB, `${root}.notes.a.latest`, { title: 'a' });
            await put(s, BOB, `${root}.notes.a.b`, { title: 'a.b' });
            const comment = `${root}.meta.comments.notes~a.c-${randomUUID().slice(0, 6)}`;
            await put(s, CAROL, comment, { body: 'About a', space: 'notes', instanceId: 'a' });
            await binAt(p, BOB, `${root}.notes.a.b`, new Date(Date.now() - 10 * DAY));
            await sweep(s);
            expect(await s.getMemory(BOB, `${root}.notes.a.latest`), `${p.name}: a.latest is live`).not.toBeNull();
            expect(await s.getMemory(CAROL, comment), `${p.name}: the thread of a, whose published copy is live`).not.toBeNull();
        }
    }, 120_000);
});
