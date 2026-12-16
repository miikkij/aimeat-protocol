/**
 * @file memory-import-history-rows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A memory import (POST /v1/memory/import composes writeMemoryBatch with validateMemoryWrite
 *   per row, before any row is stored) puts a workspace record's history rows back (.version.1, .2, .3)
 *   in one batch, while a single direct write that skips ahead is still refused.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-import-history-rows.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial: written by the change-prover run on 54e907588, red before the import passed
 *     WriteGuardCtx.restoring.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord, GHIIRecord, MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { validateMemoryWrite } from '../../src/services/schema-validator.js';

requirePostgresWhenAsked('prover-import-history-rows');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])] as const;
const providers = new Map<string, TestStorage>();
const config = loadConfig().config;
const NODE = config.nodeId;
const quota = { maxKeysPerOwner: 2000, maxValueSizeBytes: 1_000_000, totalQuotaBytes: 50_000_000 };
const now = () => new Date().toISOString();

beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely',
    sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const storage of providers.values()) await storage.close(); });

async function put(storage: Storage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  await storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
    version: 1, createdAt: now(), updatedAt: now(),
  } as MemoryRecord);
}

describe.each(names)('%s: a memory import puts a workspace record history back', name => {
  it('stores .version.1, .version.2 and .version.3 of one record in one import', async () => {
    const storage = providers.get(name)!;
    const ORG = randomUUID();
    const WS = `ws-${randomUUID().slice(0, 8)}`;
    const ROOT = `organism.${ORG}.w.${WS}`;
    const user = `al${randomUUID().slice(0, 8)}`;
    const ghii = `${user}@${NODE}`;
    await storage.createGHII({ username: user, nodeId: NODE, ghii, displayName: user, ownerName: user, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as GHIIRecord);
    await storage.createOrganism({
      id: ORG, name: 'Import', description: 'x', type: 'project', interests: [], creatorGhii: ghii, createdBy: ghii, owners: [ghii], admins: [ghii], members: [ghii], agentGaiis: [],
      boardId: `board-${ORG}`, joinPolicy: 'open', maxMembers: 100, visibility: 'public',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    await storage.createMembership({ id: `mem-${ORG}`, organismId: ORG, ghii: user, role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
    await put(storage, ghii, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Import', createdBy: user }] });
    await put(storage, ghii, `${ROOT}.meta.manifest`, { manifestVersion: '1', id: WS, name: 'Import', kind: 'workspace', status: 'active',
      objectTypes: [{ name: 'notes', namespace: 'shared.notes', backing: 'memory', mode: 'records' }] });

    const items = [1, 2, 3].map(n => ({ key: `${ROOT}.shared.notes.c0.version.${n}`, value: { n } }));
    const auth = { sub: user, owner: user, roles: ['owner'], scopes: [] };
    // A single direct write of row 2 before anything is stored is still refused: it skips ahead.
    const single = await validateMemoryWrite(items[1].key, items[1].value, storage, undefined, auth as never);
    expect(single.valid).toBe(false);

    // The import passes { restoring: true }, as POST /v1/memory/import does (routes/memory/bulk.ts).
    const memoryDb = createMemoryDbService(storage, config);
    const result = await writeMemoryBatch({ storage, memoryDb, config }, { principal: ghii, targetGaii: ghii }, items, {
      mode: 'overwrite', quota,
      validate: (key, value) => validateMemoryWrite(key, value, storage, { restoring: true }, auth as never),
    }, 'import');
    expect(result.items).toEqual(items.map(i => ({ key: i.key, status: 'created' })));
  }, 30_000);
});
