/**
 * @file test/unit/workspace-first-draft-together.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two people who create the same new workspace record at the same moment, each on the
 *   condition that it does not exist (services/workspace/write.ts, `ifVersion: null`; an in-place document
 *   edit writes its first draft so). One is stored and the other is told that it lost, also when the two
 *   copies would lie under two holders. The uses beside it: the same person twice, a first write alone,
 *   two different records at once, an edit that reads again and lands, and an access request, whose key
 *   may be held once per holder.
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-first-draft-together.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { now, NODE, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';
import { appendToDocument } from '../../src/services/workspace/operations/doc-edit.js';

requirePostgresWhenAsked('workspace-first-draft-together');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', contentClassMode: 'off', classificationMode: 'off' } as AimeatConfig;
const WS = 'ws-notes';

/** The storage of one request, whose first read of the key waits until the other request has read it too. */
function together(real: Storage, key: string): [Storage, Storage] {
  let arrived = 0;
  let open!: () => void;
  const both = new Promise<void>(r => { open = r; });
  const one = (): Storage => {
    let fired = false;
    return new Proxy(real, {
      get(target, prop) {
        const v = Reflect.get(target, prop, target) as unknown;
        if (typeof v !== 'function') return v;
        const fn = v as (...a: unknown[]) => unknown;
        if (prop !== 'listAllMemory') return fn.bind(target);
        return async (...args: unknown[]) => {
          const out = await fn.apply(target, args);
          if (!fired && (args[0] as { prefix?: string })?.prefix === key) {
            fired = true;
            if (++arrived === 2) open();
            await both;
          }
          return out;
        };
      },
    }) as Storage;
  };
  return [one(), one()];
}

describe.each(names)('the first write of a workspace record by two people at once: %s', which => {
  let s: TestStorage;
  let p: People;
  let org: string;
  let key: string;
  const copies = async (k = key) => (await s.listAllMemory({ prefix: k, limit: 20 })).items.filter(r => r.key === k);
  const create = (storage: Storage, owner: string, words: string, k = key) =>
    writeWorkspaceRecord({ storage, config }, { key: k, value: { title: 'Notes', markdown: words }, owner, ifVersion: null });
  const put = (ownerGaii: string, k: string, value: unknown) => s.setMemory({
    key: k, ownerGaii, value, visibility: 'members' as MemoryRecord['visibility'], tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  });

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    org = randomUUID();
    key = `organism.${org}.w.${WS}.shared.docs.d1.draft`;
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice], admins: [p.bob],
      members: [p.alice, p.bob], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'admin']] as const) {
      await s.createMembership({ id: `m-${randomUUID()}`, organismId: org, ghii: name, role, status: 'active', joinedAt: now() });
    }
    await put(p.aliceGhii, `organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdAt: now(), createdBy: p.alice }] });
    await put(p.aliceGhii, `organism.${org}.w.${WS}.meta.manifest`, { manifestVersion: '1', id: WS, name: 'Notes', kind: 'workspace', status: 'active',
      objectTypes: [{ name: 'docs', namespace: 'shared.docs', backing: 'memory', mode: 'document' }] });
  });

  it('one is stored, the other is told that it lost, and one copy stands', async () => {
    const [a, b] = together(s, key);
    const out = await Promise.all([create(a, p.aliceGhii, 'by alice'), create(b, p.bobGhii, 'by bob')]);
    expect(out.map(o => o.written).sort()).toEqual([false, true]);
    // The one that lost is told the version that stands.
    expect(out.find(o => !o.written)?.version).toBe(1);
    const stored = await copies();
    expect(stored).toHaveLength(1);
    expect((stored[0].value as { markdown: string }).markdown).toBe(out[0].written ? 'by alice' : 'by bob');
  });

  it('two people who add to a published document with no draft at once: both texts are in the draft', async () => {
    await put(p.aliceGhii, key.replace(/\.draft$/, '.latest'), { id: 'd1', title: 'Notes', markdown: 'Published.' });
    const [a, b] = together(s, key);
    const add = (storage: Storage, name: string, ghii: string, text: string) => appendToDocument({ storage, config },
      { principal: ghii, owner: name, roles: ['owner'] }, { organismId: org, wsId: WS, space: 'docs', id: 'd1', pipeline: 'test', markdown: text });
    await Promise.all([add(a, p.alice, p.aliceGhii, 'Written by alice.'), add(b, p.bob, p.bobGhii, 'Written by bob.')]);
    const stored = await copies();
    expect(stored).toHaveLength(1);
    const text = (stored[0].value as { markdown: string }).markdown;
    expect(text).toContain('Written by alice.');
    expect(text).toContain('Written by bob.');
  });

  it('usage: the same person twice at once keeps one, a write alone lands, and two records do not meet', async () => {
    const [a, b] = together(s, key);
    const twice = await Promise.all([create(a, p.aliceGhii, 'one'), create(b, p.aliceGhii, 'two')]);
    expect(twice.filter(o => o.written)).toHaveLength(1);
    const other = `organism.${org}.w.${WS}.shared.docs.d2.draft`;
    const third = `organism.${org}.w.${WS}.shared.docs.d3.draft`;
    const apart = await Promise.all([create(s, p.aliceGhii, 'a', other), create(s, p.bobGhii, 'b', third)]);
    expect(apart).toEqual([{ written: true, version: 1 }, { written: true, version: 1 }]);
  });

  it('usage: a key that may be held once per holder counts the writer\'s own row only', async () => {
    const ask = `organism.${org}.w.${WS}.access.request.${p.alice}`;
    await put(p.star, ask, { status: 'denied' });
    const own = { key: ask, value: { status: 'pending' }, owner: p.aliceGhii, prev: null, ifVersion: null, perHolder: true };
    expect(await writeWorkspaceRecord({ storage: s, config }, own)).toEqual({ written: true, version: 1 });
    expect((await writeWorkspaceRecord({ storage: s, config }, own)).written).toBe(false);
  });
});
