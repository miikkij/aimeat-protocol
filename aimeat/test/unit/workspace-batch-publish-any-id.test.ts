/**
 * @file test/unit/workspace-batch-publish-any-id.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The batch publish stores the value it was given under every id, also an id that every
 *   JavaScript object has a property of (`constructor`, `toString`, `__proto__`). The batch looked the value
 *   up by its id in a plain object, found the built-in property, and lost the value: SQLite answered 500, and
 *   PostgreSQL stored null and answered that the record was published.
 *
 *   Beside it stands the ordinary use: a repeated id keeps the first value and refuses the second.
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-batch-publish-any-id.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { now, NODE, people, twoProviders, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { publishRecordsBatchOp, workspaceCallerOf } from '../../src/services/workspace/tool-ops.js';

requirePostgresWhenAsked('workspace-batch-publish-any-id');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', contentClassMode: 'off', classificationMode: 'off' } as AimeatConfig;
const WS = 'ws-notes';
const IDS = ['constructor', 'toString', '__proto__', 'n1'];

describe.each(names)('a batch publish under any id: %s', which => {
  let s: TestStorage;
  let p: People;
  let org: string;
  const put = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'members' as MemoryRecord['visibility'], tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
  });
  const published = async (space: string, id: string) => {
    const key = `organism.${org}.w.${WS}.${space}.${id}.latest`;
    return (await s.listAllMemory({ prefix: key, limit: 10 })).items.filter(r => r.key === key).map(r => r.value);
  };
  const publish = (space: string, args: { records?: unknown[]; instances?: unknown[]; expectedVersions?: Record<string, number | null> }) =>
    publishRecordsBatchOp({ storage: s, config }, workspaceCallerOf({ principal: p.aliceGhii, ownerName: p.alice, roles: ['owner'] }, config),
      { organismId: org, ws: WS, namespace: space, ...args });

  beforeEach(async () => {
    setThisNodeId(NODE);
    s = storageOf(which);
    p = await people(s);
    org = randomUUID();
    await s.createOrganism({
      id: org, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.alice, createdBy: p.alice, owners: [p.alice], admins: [],
      members: [p.alice], agentGaiis: [], boardId: `b-${org}`, joinPolicy: 'open', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${org}`, createdAt: now(), updatedAt: now(),
    } as OrganismRecord);
    await s.createMembership({ id: `m-${randomUUID()}`, organismId: org, ghii: p.alice, role: 'creator', status: 'active', joinedAt: now() });
    await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Notes', createdAt: now(), createdBy: p.alice }] });
    await put(`organism.${org}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Notes', kind: 'project', objectTypes: [
      { name: 'notes', namespace: 'notes' }, { name: 'strict', namespace: 'strict', requires_expected_version: true },
    ] });
  });

  it.each(IDS)('stores the value it was given (%s)', async (id) => {
    const r = await publish('notes', { records: [{ id, value: { text: `words of ${id}` } }] });
    expect(r).toMatchObject({ ok: true, data: { published: 1, failed: 0 } });
    expect(await published('notes', id)).toEqual([{ text: `words of ${id}` }]);
  });

  it.each(IDS)('a new record needs no version where the space asks for one (%s)', async (id) => {
    const r = await publish('strict', { records: [{ id, value: { text: 'new' } }], expectedVersions: {} });
    expect(r).toMatchObject({ ok: true, data: { published: 1, failed: 0 } });
    expect(await published('strict', id)).toEqual([{ text: 'new' }]);
  });

  it.each(IDS)('a repeated id keeps the first value, and the second is refused (%s)', async (id) => {
    const r = await publish('notes', { records: [{ id, value: { text: 'first' } }, { id, value: { text: 'second' } }] });
    expect(r).toMatchObject({ ok: true, data: { published: 1, failed: 1, results: [{ ok: true }, { ok: false, code: 'DUPLICATE_ID' }] } });
    expect(await published('notes', id)).toEqual([{ text: 'first' }]);
  });
});
