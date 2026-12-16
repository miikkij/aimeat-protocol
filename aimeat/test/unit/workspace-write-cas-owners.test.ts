/**
 * @file workspace-write-cas-owners.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace record written over a copy another member holds, on a real SQLite store.
 *   - writeWorkspaceRecord's compare-and-swap is decided on the copy the read found, whoever holds
 *     it (F-750542a4c1);
 *   - an in-place document edit is measured against the memory ceilings of the identity the draft is
 *     stored under, not the editor's (F-4b1d9dd599);
 *   - the edit meets the agent policy with the act read from the key, as the draft write does, so a
 *     document under `meta.` waits where that write waits (coherence review 2026-12-13, C8).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-write-cas-owners.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (security audit 2026-12-13, portion 6): each refusal test was red before the fix.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { writeWorkspaceRecord } from '../../src/services/workspace/write.js';
import { appendToDocument, WorkspaceDocError } from '../../src/services/workspace/doc-edit.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'b47c0e2a-1111-4222-8333-944455556699';
const WS = 'ws-cas';
const ROOT = `organism.${ORG}.w.${WS}`;
const now = () => new Date().toISOString();
const base = { nodeId: NODE, baseUrl: 'http://node.test' };

function organism(): OrganismRecord {
  return {
    id: ORG, name: 'Cas', description: 'x', type: 'project', interests: [],
    creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`, owners: [`alice@${NODE}`], admins: [`alice@${NODE}`], members: [`alice@${NODE}`, `bob@${NODE}`], agentGaiis: [],
    boardId: 'board-cas', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord;
}

function ghii(name: string, morselBalance = 0): GHIIRecord {
  return {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name,
    verificationLevel: 0, totpEnabled: false, morselBalance, createdAt: now(), updatedAt: now(),
  } as GHIIRecord;
}

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  const prev = await storage.getMemory(ownerGaii, key);
  await storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
    version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now(), updatedAt: now(),
  });
}

async function world(policy?: Record<string, unknown>): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  await storage.createOrganism(organism());
  await storage.createGHII(ghii('alice', 1000));
  await storage.createGHII(ghii('bob', 0));
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member']] as const) {
    await storage.createMembership({ id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Cas', createdBy: 'alice' }] });
  await put(storage, `alice@${NODE}`, `${ROOT}.meta.manifest`, {
    manifestVersion: '1', id: WS, name: 'Cas', kind: 'workspace', status: 'active',
    ...(policy ? { policy } : {}),
    objectTypes: [
      { name: 'docs', namespace: 'shared.docs', backing: 'memory', mode: 'document' },
      { name: 'plans', namespace: 'meta.plans', backing: 'memory', mode: 'document' },
    ],
  });
  return storage;
}

describe('writeWorkspaceRecord: the compare-and-swap over another member\'s copy (F-750542a4c1)', () => {
  let storage: SqliteStorage;
  const config = base as AimeatConfig;
  const key = `${ROOT}.shared.docs.d1.draft`;
  beforeEach(async () => { storage = await world(); await put(storage, `bob@${NODE}`, key, { title: 'bob', markdown: 'bob' }); });

  it('"only if absent" is refused while another member holds the key, and their copy stays', async () => {
    const out = await writeWorkspaceRecord({ storage, config }, { key, value: { title: 'alice', markdown: 'alice' }, owner: `alice@${NODE}`, ifVersion: null });
    expect(out.written).toBe(false);
    expect((await storage.getMemory(`bob@${NODE}`, key))?.value).toEqual({ title: 'bob', markdown: 'bob' });
    expect(await storage.getMemory(`alice@${NODE}`, key)).toBeNull();
  });

  it('the version of the other member\'s copy is the one compared: a match lands, and the key moves to the writer', async () => {
    const out = await writeWorkspaceRecord({ storage, config }, { key, value: { title: 'alice', markdown: 'alice' }, owner: `alice@${NODE}`, ifVersion: 1 });
    expect(out.written).toBe(true);
    expect((await storage.getMemory(`alice@${NODE}`, key))?.value).toEqual({ title: 'alice', markdown: 'alice' });
    expect(await storage.getMemory(`bob@${NODE}`, key)).toBeNull();
  });

  it('keeps the refusal: a stale version against the other member\'s copy writes nothing', async () => {
    const out = await writeWorkspaceRecord({ storage, config }, { key, value: { title: 'alice', markdown: 'alice' }, owner: `alice@${NODE}`, ifVersion: 7 });
    expect(out.written).toBe(false);
    expect((await storage.getMemory(`bob@${NODE}`, key))?.version).toBe(1);
  });

  it('keeps the use: the same owner\'s swap and a first write of an absent key land as before', async () => {
    const own = await writeWorkspaceRecord({ storage, config }, { key, value: { title: 'b2', markdown: 'b2' }, owner: `bob@${NODE}`, ifVersion: 1 });
    expect(own.written).toBe(true);
    const fresh = await writeWorkspaceRecord({ storage, config }, { key: `${ROOT}.shared.docs.d2.draft`, value: { title: 'n', markdown: 'n' }, owner: `alice@${NODE}`, ifVersion: null });
    expect(fresh.written).toBe(true);
  });
});

describe('a document edit is measured for the draft\'s holder (F-4b1d9dd599)', () => {
  let storage: SqliteStorage;
  const alice = { principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'] };
  const target = { organismId: ORG, wsId: WS, space: 'docs', id: 'd1', pipeline: 'test' };
  beforeEach(async () => {
    storage = await world();
    await put(storage, `bob@${NODE}`, `${ROOT}.shared.docs.d1.draft`, { title: 'bob', markdown: 'bob '.repeat(200) });
  });

  it('refuses an edit that takes the holder past its byte budget, though the editor could pay for it', async () => {
    // Bob holds about 1 kB against a budget of about 1 kB and cannot pay overage; alice can.
    const config = { ...base, memoryQuotaMb: 0.0011, memoryOverageMorselsPerMbMonth: 1, memoryMaxValueSizeKb: 1024 } as unknown as AimeatConfig;
    await expect(appendToDocument({ storage: storage as never, config }, alice, { ...target, markdown: 'x'.repeat(600) }))
      .rejects.toMatchObject({ code: 'QUOTA_EXCEEDED' });
    expect(String(((await storage.getMemory(`bob@${NODE}`, `${ROOT}.shared.docs.d1.draft`))?.value as { markdown: string }).markdown)).not.toContain('x');
  });

  it('keeps the use: an editor at their own key ceiling still edits a draft another member holds', async () => {
    // Alice holds two keys and the ceiling is two: the edit adds no key of hers.
    const config = { ...base, memoryMaxKeysPerAgent: 2, memoryMaxValueSizeKb: 1024, memoryQuotaMb: 100 } as AimeatConfig;
    const r = await appendToDocument({ storage: storage as never, config }, alice, { ...target, markdown: 'added' });
    expect(r.version).toBe(2);
  });
});

describe('a document edit meets the agent policy with the act read from the key (C8)', () => {
  let storage: SqliteStorage;
  const config = base as AimeatConfig;
  const agent = { principal: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['organism:write'] };
  beforeEach(async () => {
    // L2 holds structure changes and publishing, not writes.
    storage = await world({ agentAutonomy: 'L2' });
    await put(storage, `alice@${NODE}`, `${ROOT}.meta.plans.p1.draft`, { title: 'plan', markdown: 'plan' });
    await put(storage, `alice@${NODE}`, `${ROOT}.shared.docs.d1.draft`, { title: 'doc', markdown: 'doc' });
  });

  it('an agent\'s edit of a document under meta. waits for approval, as its draft write does', async () => {
    const err = await appendToDocument({ storage: storage as never, config }, agent,
      { organismId: ORG, wsId: WS, space: 'plans', id: 'p1', markdown: 'more', pipeline: 'test' }).catch(e => e);
    expect(err).toBeInstanceOf(WorkspaceDocError);
    expect((err as WorkspaceDocError).code).toBe('AGENT_APPROVAL_REQUIRED');
    expect(((await storage.getMemory(`alice@${NODE}`, `${ROOT}.meta.plans.p1.draft`))?.value as { markdown: string }).markdown).toBe('plan');
  });

  it('keeps the use: the same agent edits a document of an ordinary space at once', async () => {
    const r = await appendToDocument({ storage: storage as never, config }, agent,
      { organismId: ORG, wsId: WS, space: 'docs', id: 'd1', markdown: 'more', pipeline: 'test' });
    expect(r.version).toBe(2);
  });
});
