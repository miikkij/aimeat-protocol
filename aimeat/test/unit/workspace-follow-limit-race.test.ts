/**
 * @file test/unit/workspace-follow-limit-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The bound on workspaces a person follows in holds when follows in several workspaces are set
 *   at the same moment (services/workspace-follow/store.ts addFollow).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-follow-limit-race.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { serviceNamespaceOf } from '../../src/utils/service-namespace.js';
import { addFollow, followKeyOf, followsUnder, MAX_FOLLOWED_WORKSPACES, type Follow } from '../../src/services/workspace-follow/store.js';

requirePostgresWhenAsked('workspace-follow-limit-race');

const SQLITE_PATH = `./test/.workspace-follow-race-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
    provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
    if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
    for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
    for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) { try { rmSync(SQLITE_PATH + suffix); } catch { /* scratch */ } }
});

const aFollow = (): Follow => ({ space: 'notes', namespace: 'shared.notes', id: 'a', document: true, followed_at: new Date().toISOString() });

describe('the bound on followed workspaces', () => {
    it('holds for follows set in several workspaces at the same moment', async () => {
        const over: string[] = [];
        for (const { name, storage: s } of provs) {
            const who = `carol${randomUUID().slice(0, 8)}@aimeat-unit-follow-001`;
            const keys = Array.from({ length: MAX_FOLLOWED_WORKSPACES + 9 }, (_, n) => followKeyOf('org-race', `ws-${n}`));
            const at = new Date().toISOString();
            for (const key of keys.slice(0, MAX_FOLLOWED_WORKSPACES - 1)) {
                await s.setMemory({ key, ownerGaii: serviceNamespaceOf(who), value: { items: { 'shared.notes.a': aFollow() } }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
            }
            // The connections of the pool are open, as on a node that serves requests: with one open connection the calls run one after another.
            await Promise.all(keys.map((key) => s.getMemory(serviceNamespaceOf(who), key)));
            const said = await Promise.all(keys.slice(MAX_FOLLOWED_WORKSPACES - 1).map((key) => addFollow(s, who, key, aFollow())));
            over.push(`${name}: ${(await followsUnder(s, who)).length} workspaces, ${said.filter((x) => x === 'stored').length} stored`);
        }
        expect(over).toEqual(provs.map(({ name }) => `${name}: ${MAX_FOLLOWED_WORKSPACES} workspaces, 1 stored`));
    }, 60_000);
});
