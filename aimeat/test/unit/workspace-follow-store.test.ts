/**
 * @file test/unit/workspace-follow-store.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a person's follows are stored and how they end (services/workspace-follow/store.ts):
 *   two follows set at the same moment both stay, a record that empties keeps its version, one person's
 *   follows are bounded per workspace and in workspaces, a workspace takes only its own, and the bin sweep
 *   takes the follows of a document once no copy of it is left.
 *
 *   A plain local run without DATABASE_URL checks SQLite only, as storage-conformance.test.ts does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-follow-store.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-30 — A member who leaves on a node whose id is one word.
 *   v1.0.0 — 2026-12-29 — Initial (following a workspace document on the server).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import type pg from 'pg';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { sweepMemoryBin } from '../../src/services/memory-bin/sweep.js';
import { organismNamespace } from '../../src/services/place/own-namespace.js';
import { runAsNode } from '../../src/utils/gaii.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import {
    addFollow, dropFollowsOfMember, dropFollowsUnder, followItemsOf, followKeyOf, followsOf, MAX_FOLLOWED_WORKSPACES, MAX_FOLLOWS_PER_WORKSPACE,
    removeFollow, type Follow,
} from '../../src/services/workspace-follow/store.js';

requirePostgresWhenAsked('workspace-follow-store');

const SQLITE_PATH = `./test/.workspace-follow-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'aimeat-unit-follow-001';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const DAY = 86_400_000;

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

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

const id = (kind: string): string => `${kind}-${randomUUID().slice(0, 8)}`;
const aFollow = (docId: string): Follow => ({ space: 'notes', namespace: 'shared.notes', id: docId, document: true, followed_at: new Date().toISOString() });
const itemsOf = async (s: Storage, who: string, key: string): Promise<string[]> => Object.keys(await followsOf(s, who, key)).sort();
const recordOf = (s: Storage, who: string, key: string) => s.getMemory(serviceNamespaceOf(who), key);

async function put(s: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
    const at = new Date().toISOString();
    await s.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
}

/** Into the bin, with its tombstone moved to `at`. */
async function binAt(p: Provider, ownerGaii: string, key: string, at: Date): Promise<void> {
    expect(await p.storage.deleteMemory(ownerGaii, key)).toBeTruthy();
    if (p.name === 'sqlite') {
        (p.storage as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db
            .prepare('UPDATE memory SET deletedAt = ? WHERE ownerGaii = ? AND key = ?').run(at.toISOString(), ownerGaii, key);
    } else {
        await (p.storage as unknown as { pool: pg.Pool }).pool.query('UPDATE "Memory" SET "deletedAt" = $1 WHERE "ownerGaii" = $2 AND key = $3', [at, ownerGaii, key]);
    }
}

describe('the stored follows of a person', () => {
    it('keeps every follow set at the same moment, and an emptied record keeps its version', async () => {
        for (const { name, storage: s } of provs) {
            const key = followKeyOf(id('org'), id('ws'));
            const said = await Promise.all(['a', 'b', 'c', 'd'].map((d) => addFollow(s, ALICE, key, aFollow(d))));
            expect(said, name).toEqual(['stored', 'stored', 'stored', 'stored']);
            expect(await itemsOf(s, ALICE, key), name).toEqual(['a', 'b', 'c', 'd'].map((d) => `shared.notes.${d}`));
            expect(await addFollow(s, ALICE, key, aFollow('a')), name).toBe('already');
            for (const d of ['a', 'b', 'c']) expect(await removeFollow(s, ALICE, key, `shared.notes.${d}`), name).toBe(true);
            expect(await itemsOf(s, ALICE, key), name).toEqual(['shared.notes.d']);
            expect(await removeFollow(s, ALICE, key, 'shared.notes.zz'), name).toBe(false);
            const before = (await recordOf(s, ALICE, key))!.version;
            await removeFollow(s, ALICE, key, 'shared.notes.d');
            // A writer that read an earlier version finds a newer one, so it never puts the old follows back.
            expect((await recordOf(s, ALICE, key))!.version, name).toBeGreaterThan(before);
            expect(await itemsOf(s, ALICE, key), name).toEqual([]);
            expect(await s.getMemory(ALICE, key), `${name}: nothing in the person's own memory`).toBeNull();
        }
    });

    it('takes no more workspaces than the limit, and one more when a workspace has no follow left', async () => {
        for (const { name, storage: s } of provs) {
            const who = `carol${randomUUID().slice(0, 8)}@${NODE}`;
            const keys = Array.from({ length: MAX_FOLLOWED_WORKSPACES + 1 }, (_, n) => followKeyOf('org-many', `ws-${n}`));
            for (const key of keys.slice(0, -1)) await put(s, serviceNamespaceOf(who), key, { items: { 'shared.notes.a': aFollow('a') } });
            expect(await addFollow(s, who, keys.at(-1)!, aFollow('a')), name).toBe('places');
            expect(await addFollow(s, who, keys[0]!, aFollow('b')), name).toBe('stored');
            await removeFollow(s, who, keys[1]!, 'shared.notes.a');
            expect(await addFollow(s, who, keys.at(-1)!, aFollow('a')), name).toBe('stored');
        }
    }, 60_000);

    it('takes no more than the limit in one workspace', async () => {
        for (const { name, storage: s } of provs) {
            const key = followKeyOf(id('org'), id('ws'));
            const items = Object.fromEntries(Array.from({ length: MAX_FOLLOWS_PER_WORKSPACE }, (_, n) => [`shared.notes.n${n}`, aFollow(`n${n}`)]));
            await put(s, serviceNamespaceOf(ALICE), key, { items });
            expect(await addFollow(s, ALICE, key, aFollow('one-more')), name).toBe('full');
            expect((await itemsOf(s, ALICE, key)).length, name).toBe(MAX_FOLLOWS_PER_WORKSPACE);
        }
    });

    it('leaves out an entry of another shape', () => {
        const ok = aFollow('ok'); // one value: two calls can carry two times
        expect(followItemsOf({ items: { x: null, y: 'text', z: { id: 'z' }, ok } })).toEqual({ 'shared.notes.ok': ok });
        expect(followItemsOf('text')).toEqual({});
        expect(followItemsOf(null)).toEqual({});
    });
});

describe('the end of a follow', () => {
    it('a workspace takes its own follows and no other workspace\'s, whose id begins the same', async () => {
        for (const { name, storage: s } of provs) {
            const org = id('org');
            const [one, longer] = ['ws-1', 'ws-10'].map((ws) => followKeyOf(org, ws)) as [string, string];
            for (const who of [ALICE, BOB]) for (const key of [one, longer]) await addFollow(s, who, key, aFollow('a'));
            await dropFollowsUnder(s, org, 'ws-1');
            for (const who of [ALICE, BOB]) {
                expect(await recordOf(s, who, one), name).toBeNull();
                expect(await itemsOf(s, who, longer), name).toEqual(['shared.notes.a']);
            }
        }
    });

    it('a member who leaves loses their own follows in that organism only', async () => {
        for (const { name, storage: s } of provs) {
            const [org, other] = [id('org'), id('org')];
            for (const who of [ALICE, BOB]) for (const o of [org, other]) await addFollow(s, who, followKeyOf(o, 'ws-1'), aFollow('a'));
            await dropFollowsOfMember(s, NODE, org, 'alice');
            expect(await recordOf(s, ALICE, followKeyOf(org, 'ws-1')), name).toBeNull();
            expect(await itemsOf(s, ALICE, followKeyOf(other, 'ws-1')), name).toEqual(['shared.notes.a']);
            expect(await itemsOf(s, BOB, followKeyOf(org, 'ws-1')), name).toEqual(['shared.notes.a']);
        }
    });

    it('a member who leaves loses their follows on a node whose id is one word, and an identity of another node touches none', async () => {
        for (const { name, storage: s } of provs) {
            const org = id('org');
            const key = followKeyOf(org, 'ws-1');
            await runAsNode('localhost', async () => {
                await addFollow(s, 'alice@localhost', key, aFollow('a'));
                await dropFollowsOfMember(s, 'localhost', org, 'alice@other-node');
                expect(await itemsOf(s, 'alice@localhost', key), name).toEqual(['shared.notes.a']);
                await dropFollowsOfMember(s, 'localhost', org, 'alice');
                expect(await recordOf(s, 'alice@localhost', key), name).toBeNull();
            });
        }
    });

    it('a document the bin sweep ended takes its follows, and one with a copy left keeps them', async () => {
        for (const p of provs) {
            const s = p.storage;
            const [org, ws] = [id('org'), id('ws')];
            const root = `organism.${org}.w.${ws}`;
            const key = followKeyOf(org, ws);
            await put(s, organismNamespace(org), `${root}.meta.manifest`, { name: 'Notes', objectTypes: [{ name: 'notes', namespace: 'shared.notes', kind: 'document' }] });
            for (const d of ['gone', 'kept']) {
                await put(s, BOB, `${root}.shared.notes.${d}.latest`, { title: d });
                await addFollow(s, ALICE, key, aFollow(d));
            }
            await put(s, BOB, `${root}.shared.notes.kept.draft`, { title: 'kept' });
            for (const d of ['gone', 'kept']) await binAt(p, BOB, `${root}.shared.notes.${d}.latest`, new Date(Date.now() - 10 * DAY));
            await sweepMemoryBin(s, { memoryDeleteGraceDays: 7, nodeId: NODE } as AimeatConfig);
            expect(await itemsOf(s, ALICE, key), p.name).toEqual(['shared.notes.kept']);
        }
    }, 60_000);
});
