/**
 * @file test/unit/workspace-read-space-windows.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace read that names spaces reads each in a window of its own, and the manifest, which a
 *   member writes, does not decide how much the node reads at once: how many windows one read opens, how many of
 *   them run together, and that no row is read twice when one space's namespace lies under another's. A space the
 *   caller names is still whole, also past the rows of one window (security review, item M-1).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-read-space-windows.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { loadWorkspaceContent, WORKSPACE_READ_ROWS, type WorkspaceContentArgs } from '../../src/services/workspace-read/content.js';

requirePostgresWhenAsked('workspace-read-space-windows');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
beforeAll(() => { setThisNodeId(NODE); });

interface World { p: People; org: string; root: string; put: (key: string, value: unknown) => Promise<unknown> }
type Type = { name: string; namespace: string; mode?: string };

/** alice's organism with one workspace whose manifest declares `types`. */
async function world(s: TestStorage, types: Type[]): Promise<World> {
  const p = await people(s);
  const org = randomUUID();
  const at = now();
  await s.createOrganism({
    id: org, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii, owners: [p.aliceGhii],
    admins: [p.aliceGhii], members: [p.aliceGhii], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  await s.createMembership({ id: randomUUID(), organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: at, createdAt: at, updatedAt: at } as never);
  const put = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as MemoryRecord);
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: 'ws1', name: 'Board', createdAt: at, createdBy: p.alice }] });
  const root = `organism.${org}.w.ws1.`;
  await put(`${root}meta.manifest`, { manifestVersion: '1', name: 'Board', kind: 'project', objectTypes: types.map(t => ({ mode: 'records', ...t })) });
  return { p, org, root, put };
}

/** The read as alice, with every window it opened: how many, how many at once, and the content rows they gave. */
async function read(s: TestStorage, w: World, args: Partial<WorkspaceContentArgs>) {
  const seen = { calls: 0, atOnce: 0, rows: 0 };
  const content = (r: { key: string }) => r.key.startsWith(w.root) && !r.key.startsWith(`${w.root}meta.`);
  let open = 0;
  const target = s as unknown as Record<string, unknown>;
  const watched = ['listAllMemory', 'listAllMemoryMeta'] as const;
  for (const method of watched) {
    const real = (target[method] as (...a: unknown[]) => Promise<{ items: Array<{ key: string }> }>).bind(s);
    target[method] = async (...a: unknown[]) => {
      seen.calls++; open++;
      seen.atOnce = Math.max(seen.atOnce, open);
      // Every window that was started together is open here, whatever the provider's speed.
      await new Promise(r => setTimeout(r, 1));
      try { const out = await real(...a); seen.rows += out.items.filter(content).length; return out; } finally { open--; }
    };
  }
  try {
    const got = await loadWorkspaceContent({ storage: s, config }, readerFor({ storage: s, config }, { sub: w.p.alice, owner: w.p.alice, roles: ['owner'] }),
      { sub: w.p.alice, ownerName: w.p.alice, accessorGaii: w.p.aliceGhii }, { organismId: w.org, ws: 'ws1', ...args });
    if (!got.ok) throw new Error(got.message);
    const keys = got.items.map(r => r.key.slice(w.root.length)).filter(k => !k.startsWith('meta.'));
    return { got, keys, seen };
  } finally {
    for (const method of watched) delete target[method];
  }
}

describe.each(names)('a read of named spaces (%s)', (which) => {
  it('opens few windows, a few at a time, whatever number of types the manifest gives one name', async () => {
    const s = storageOf(which);
    const w = await world(s, Array.from({ length: 5000 }, (_, i) => ({ name: 'x', namespace: `a${i}` })));
    await w.put(`${w.root}a7.one.latest`, { id: 'one' });
    await w.put(`${w.root}a4999.two.latest`, { id: 'two' });
    await w.put(`${w.root}other.three.latest`, { id: 'three' });
    const { keys, seen, got } = await read(s, w, { spaces: ['x'] });
    expect(seen.calls).toBeLessThanOrEqual(60);
    expect(seen.atOnce).toBeLessThanOrEqual(5);
    // Kept: the records of every picked space are in the answer, and of no other.
    expect(keys).toEqual(['a4999.two.latest', 'a7.one.latest']);
    expect(got.truncated).toBe(false);
  });

  it('reads a few windows at a time for as many spaces as get one each', async () => {
    const s = storageOf(which);
    const w = await world(s, Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, namespace: `a${i}` })));
    for (let i = 0; i < 40; i++) await w.put(`${w.root}a${i}.r.latest`, { id: 'r' });
    const { keys, seen } = await read(s, w, { spaces: Array.from({ length: 40 }, (_, i) => `n${i}`) });
    expect(keys).toHaveLength(40);
    expect(seen.atOnce).toBeLessThanOrEqual(5);
  });

  it.each([false, true])('reads a record once when 50 namespaces lie one under the other (values on demand: %s)', async (valuesOnDemand) => {
    const s = storageOf(which);
    const nested = Array.from({ length: 50 }, (_, i) => ({ name: 'x', namespace: Array(i + 1).fill('a').join('.') }));
    const w = await world(s, nested);
    await w.put(`${w.root}${nested[49]!.namespace}.deep.latest`, { text: 'y'.repeat(10_000) });
    const { keys, seen } = await read(s, w, { spaces: ['x'], valuesOnDemand });
    expect(keys).toEqual([`${nested[49]!.namespace}.deep.latest`]);
    expect(seen.rows).toBe(1);
  });

  it('a space past the rows of one window: what lies under it is whole, no row is read twice, and the answer says it was cut', async () => {
    const s = storageOf(which);
    const w = await world(s, [{ name: 'log', namespace: 'log' }, { name: 'zone', namespace: 'log.zone' }, { name: 'early', namespace: 'log.early' }]);
    const over = WORKSPACE_READ_ROWS + 20;
    await s.transaction(async () => {
      for (let i = 0; i < over; i++) await w.put(`${w.root}log.m${String(i).padStart(5, '0')}.latest`, { i });
      await w.put(`${w.root}log.early.e1.latest`, { id: 'e1' });
      await w.put(`${w.root}log.zone.z1.latest`, { id: 'z1' });
    });
    const both = await read(s, w, { spaces: ['log', 'zone', 'early'] });
    expect(both.keys).toContain('log.early.e1.latest');
    expect(both.keys).toContain('log.zone.z1.latest');
    expect(both.got.truncated).toBe(true);
    expect(new Set(both.keys).size).toBe(both.keys.length);
    expect(both.seen.rows).toBe(both.keys.length);
    // Kept: the small space alone is whole and nothing was cut.
    const one = await read(s, w, { spaces: ['zone'] });
    expect(one.keys).toEqual(['log.zone.z1.latest']);
    expect(one.got.truncated).toBe(false);
  }, 120_000);

  it('USE KEPT: two spaces whose namespaces only begin alike, by name or by namespace, with an archived read', async () => {
    const s = storageOf(which);
    const w = await world(s, [{ name: 'visit', namespace: 'visits' }, { name: 'visitnote', namespace: 'visits2' }, { name: 'other', namespace: 'other' }]);
    for (const k of ['visits.v1.latest', 'visits.v2.draft', 'visits2.n1.latest', 'other.o1.latest']) await w.put(`${w.root}${k}`, { k });
    expect((await read(s, w, { spaces: ['visit', 'visitnote'] })).keys).toEqual(['visits.v1.latest', 'visits.v2.draft', 'visits2.n1.latest']);
    expect((await read(s, w, { spaces: ['visits'] })).keys).toEqual(['visits.v1.latest', 'visits.v2.draft']);
    expect((await read(s, w, { spaces: ['nothing', 'meta.share'] })).keys).toEqual([]);
    expect(await s.archiveMemoryByKey(`${w.root}visits.v1.latest`, { archivedRoot: 'r', archivedBy: w.p.aliceGhii, archivedAt: now(), match: 'exact' })).toBe(1);
    expect((await read(s, w, { spaces: ['visit'] })).keys).toEqual(['visits.v2.draft']);
    expect((await read(s, w, { spaces: ['visit'], archived: 'only' })).keys).toEqual(['visits.v1.latest']);
    expect((await read(s, w, { spaces: ['visit'], archived: 'include' })).keys).toEqual(['visits.v1.latest', 'visits.v2.draft']);
  });
});
