/**
 * @file test/unit/workspace-rows-revision-order.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row's kept contents name when each was replaced, and are listed newest replacement
 *   first (openapi listWorkspaceRowRevisions), also when a write waited while another landed. On
 *   SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-rows-revision-order.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, now, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { appendRows, listRowRevisions, restoreRowRevision, type RowCaller } from '../../src/services/workspace-rows/row-service.js';
import { systemReader } from '../../src/services/classification/reader.js';

requirePostgresWhenAsked('workspace-rows-revision-order');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const WS = 'ws1';
const NS = 'books.notes';
const pause = () => new Promise(r => setTimeout(r, 15));

async function seed(s: TestStorage) {
  const p = await people(s);
  const org = randomUUID();
  const at = now();
  await s.createBoard({ id: `org-${org}`, name: 'Talk', visibility: `organism:${org}`, ownerGaii: p.aliceGhii, allowedGaiis: [], createdAt: at });
  await s.createOrganism({
    id: org, name: 'Books', description: 'x', type: 'project', interests: [], creatorGhii: p.aliceGhii, createdBy: p.aliceGhii, owners: [p.aliceGhii],
    admins: [p.aliceGhii], members: [p.aliceGhii, p.bobGhii], agentGaiis: [], boardId: `org-${org}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${org}`, createdAt: at, updatedAt: at,
  } as never);
  for (const [name, role] of [[p.alice, 'creator'], [p.bob, 'admin']]) {
    await s.createMembership({ id: randomUUID(), organismId: org, ghii: name, role, status: 'active', joinedAt: at } as never);
  }
  const put = (key: string, value: unknown) => s.setMemory({
    key, ownerGaii: p.aliceGhii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
  await put(`organism.${org}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Books', createdAt: at, createdBy: p.alice }] });
  await put(`organism.${org}.w.${WS}.meta.manifest`, {
    manifestVersion: '1', id: org, name: 'Books', kind: 'project', status: 'active',
    objectTypes: [{ name: 'notes', namespace: NS, backing: 'rows', writeRole: 'member' }],
  });
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE, contentRiskMode: 'off', classificationMode: 'off' };
  const deps = { storage: s, config };
  const inPerson = (name: string): RowCaller => ({ principal: name, identity: `${name}@${NODE}`, owner: name, roles: ['owner'], scopes: [] });
  const alice = inPerson(p.alice);
  const reader = systemReader(deps, p.aliceGhii);
  return {
    alice, bob: inPerson(p.bob),
    append: (who: RowCaller, text: string) => appendRows(deps, who, { organismId: org, wsId: WS, space: 'notes', rows: [{ rowId: 'r1', body: { text } }] }),
    kept: async () => (await listRowRevisions(deps, alice, org, WS, 'notes', 'r1', reader)).revisions,
    restore: (who: RowCaller, revisionId: string) => restoreRowRevision(deps, who, org, WS, 'notes', 'r1', revisionId, reader),
  };
}

describe.each(names)('when a write waited while another landed: %s', which => {
  it('a kept content is not replaced before it was written', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const late = t.append(t.bob, 'from bob');
    await held.began;
    await pause();
    await t.append(t.alice, 'from alice');
    held.release();
    await late;
    held.restore();
    const [rev] = await t.kept();
    expect(rev.body).toEqual({ text: 'from alice' });
    expect(rev.replacedAt >= rev.updatedAt, `replacedAt ${rev.replacedAt} is before updatedAt ${rev.updatedAt}`).toBe(true);
  });

  it('an append: the content replaced last is listed first', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    await t.append(t.alice, 'one, alice');
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const late = t.append(t.alice, 'three, alice');
    await held.began;
    await pause();
    await t.append(t.bob, 'two, bob');
    await pause(); // two replacements in one millisecond have no order
    held.release();
    await late;
    held.restore();
    expect((await t.kept()).map(v => v.body.text)).toEqual(['two, bob', 'one, alice']);
  });

  it('a restore: the content it replaced is listed first', async () => {
    const s = storageOf(which);
    const t = await seed(s);
    await t.append(t.alice, 'one, alice');
    await t.append(t.bob, 'two, bob');
    const [first] = await t.kept();
    await pause();
    const held = holdFirst(s, 'appendWorkspaceRowsWithinQuota');
    const late = t.restore(t.alice, first.revisionId);
    await held.began;
    await pause();
    await t.append(t.alice, 'three, alice');
    await pause();
    held.release();
    await late;
    held.restore();
    expect((await t.kept()).map(v => v.body.text)).toEqual(['three, alice', 'two, bob', 'one, alice']);
  });

  it('control: the same writes one after the other list newest first', async () => {
    const t = await seed(storageOf(which));
    await t.append(t.alice, 'one, alice');
    await pause();
    await t.append(t.bob, 'two, bob');
    await pause();
    await t.append(t.alice, 'three, alice');
    expect((await t.kept()).map(v => v.body.text)).toEqual(['two, bob', 'one, alice']);
  });
});
