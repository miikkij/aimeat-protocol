/**
 * @file test/unit/share-reads-each-space-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many listings one read of an open workspace share makes
 *   (services/workspace/operations/public-collectors.ts). A member writes the manifest and anyone may read
 *   the share, so the number of object types does not decide it: a namespace is listed once, and past 50
 *   namespaces the workspace is listed once. What the share hands out stays the same: each page in the
 *   space of its longest declared namespace, spaces in the manifest's order, and one page by its id.
 * @usage cd aimeat && pnpm exec vitest run test/unit/share-reads-each-space-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, M-1).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { createPublicCollectors } from '../../src/services/workspace/operations/public-collectors.js';
import { readShareMetaOf } from '../../src/services/workspace/share.js';
import { readerFor } from '../../src/services/classification/reader.js';

const NODE = 'test-node';
const GHII = `alice@${NODE}`;
const CONFIG = { nodeId: NODE, aiLabelPublic: 'light', classificationMode: 'off' } as unknown as AimeatConfig;
const AT = new Date().toISOString();
const ROOT = 'organism.org.w.ws';
type Type = { name: string; namespace: string; mode: 'document' | 'records' };

let real: SqliteStorage;
let listings = 0;
let pointReads = 0;
let collectors: ReturnType<typeof createPublicCollectors>;
let storage: Storage;

const put = (key: string, value: unknown) => real.setMemory({
  key, ownerGaii: GHII, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
} as MemoryRecord);

/** A workspace open to anyone, with these object types and these published rows (`namespace.id`). */
async function open(objectTypes: Type[], rows: string[]): Promise<void> {
  await real.createOrganism({
    id: 'org', name: 'org', description: '', type: 'team', interests: [], creatorGhii: GHII, createdBy: GHII, owners: [GHII],
    admins: [], members: [GHII], agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false }, memoryNamespace: 'organism.org', createdAt: AT, updatedAt: AT,
  } as never);
  await real.createMembership({ id: 'm', organismId: 'org', ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT } as never);
  await put('organism.org.meta.workspaces', { workspaces: [{ id: 'ws', name: 'WS', createdBy: 'alice' }] });
  await put(`${ROOT}.meta.manifest`, { manifestVersion: '1.0', id: 'org', name: 'WS', kind: 'project', status: 'active', objectTypes: objectTypes.map(t => ({ backing: 'memory', ...t })) });
  await put(`${ROOT}.meta.share`, { public: true, spaces: {}, docs: {}, access: 'open' });
  for (const row of rows) await put(`${ROOT}.${row}.latest`, { title: row, markdown: 'text' });
  listings = 0;
  pointReads = 0;
}
const docs = async (filter?: { type: string; id?: string }, keys?: string[]): Promise<string[]> => {
  const found = await collectors.collectPublicDocs('org', 'ws', await readShareMetaOf(storage, CONFIG, 'org', 'ws'), filter, keys);
  return (await found.release(readerFor({ storage, config: CONFIG }, undefined))).map(d => `${d.type}/${d.id}`);
};
const records = async (filter?: { space?: string }): Promise<string[]> => {
  const found = await collectors.collectPublicRecords('org', 'ws', await readShareMetaOf(storage, CONFIG, 'org', 'ws'), filter);
  return (await found.release(readerFor({ storage, config: CONFIG }, undefined))).map(r => `${r.type}/${r.id}`);
};

beforeEach(() => {
  real = new SqliteStorage(':memory:');
  storage = new Proxy(real as unknown as Storage, {
    get(target, prop) {
      const v = (target as unknown as Record<string | symbol, unknown>)[prop];
      if (typeof v !== 'function') return v;
      return (...args: unknown[]) => {
        if (prop === 'listAllMemoryByKeyShape' && String(args[0]).startsWith(`${ROOT}.`) && !String(args[0]).startsWith(`${ROOT}.meta.`)) listings++;
        if (typeof args[0] === 'string' && args[0].endsWith('.page.latest')) pointReads++;
        if ((args[0] as { prefix?: string } | undefined)?.prefix?.endsWith('.page.latest')) pointReads++;
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  collectors = createPublicCollectors(storage, CONFIG);
});
afterEach(() => { real.close(); });

describe('one read of an open share', () => {
  it.each(['document', 'records'] as const)('ATTACK: 3 000 object types on one namespace make one listing (%s)', async (mode) => {
    await open(Array.from({ length: 3000 }, (_, i) => ({ name: `t${i}`, namespace: 'same', mode })), ['same.p1', 'same.p2']);
    const found = await (mode === 'document' ? docs() : records());
    expect(listings).toBe(1);
    expect(found).toHaveLength(6000);
  });

  it('ATTACK: 3 000 object types on 30 rows hand out at most 50 000 entries', async () => {
    await open(Array.from({ length: 3000 }, (_, i) => ({ name: `t${i}`, namespace: 'same', mode: 'document' })), Array.from({ length: 30 }, (_, i) => `same.p${i}`));
    expect(await docs()).toHaveLength(50_000);
  });

  it('ATTACK: 3 000 namespaces make one listing, and each page is in its own space', async () => {
    await open(Array.from({ length: 3000 }, (_, i) => ({ name: `t${i}`, namespace: `n${i}`, mode: 'document' })), ['n7.a', 'n2999.b']);
    expect(await docs()).toEqual(['t7/a', 't2999/b']);
    expect(listings).toBe(1);
  });

  it('ATTACK: a page asked for by a name that 3 000 object types share is looked for in few of them', async () => {
    await open(Array.from({ length: 3000 }, (_, i) => ({ name: 'same', namespace: `n${i}`, mode: 'document' })), ['n3.page']);
    expect(await docs({ type: 'same', id: 'page' })).toEqual(['same/page']);
    expect(pointReads).toBeLessThanOrEqual(100);
  });

  it('USE: every space of a workspace is handed out in the manifest\'s order, a nested one and dotted ids too', async () => {
    const types: Type[] = [
      { name: 'Notes', namespace: 'notes', mode: 'document' }, { name: 'Old', namespace: 'notes.old', mode: 'document' },
      { name: 'Items', namespace: 'items', mode: 'records' }, { name: 'Guides', namespace: 'guides', mode: 'document' },
    ];
    await open(types, ['guides.g1', 'notes.a', 'notes.b.2', 'notes.old.c', 'items.r1', 'items.r.2', 'other.x']);
    await put(`${ROOT}.notes.d.draft`, { title: 'd', markdown: 'draft' });
    expect(await docs()).toEqual(['Notes/a', 'Notes/b.2', 'Old/c', 'Guides/g1']);
    expect(await records()).toEqual(['Items/r.2', 'Items/r1']);
    expect(await docs({ type: 'Old' })).toEqual(['Old/c']);
    expect(await docs({ type: 'Notes', id: 'b.2' })).toEqual(['Notes/b.2']);
    expect(await docs({ type: 'Notes', id: 'old.c' }), 'a page of the nested space').toEqual([]);
    expect(await docs(undefined, [`${ROOT}.notes.old.c.latest`, `${ROOT}.guides.g1.latest`, `${ROOT}.items.r1.latest`])).toEqual(['Old/c', 'Guides/g1']);
  });

  it('USE: a workspace of 60 spaces hands out every page of each', async () => {
    const types: Type[] = Array.from({ length: 60 }, (_, i) => ({ name: `s${i}`, namespace: `n${i}`, mode: 'document' }));
    await open(types, types.flatMap(t => [`${t.namespace}.p1`, `${t.namespace}.p2`]));
    expect(await docs()).toEqual(types.flatMap(t => [`${t.name}/p1`, `${t.name}/p2`]));
  });
});
