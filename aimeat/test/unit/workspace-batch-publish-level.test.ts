/**
 * @file workspace-batch-publish-level.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The batch publish of direct values (publishRecordsBatchOp, services/workspace/operations/records-publish-op.ts)
 *   on a real SQLite store, against the rules every other memory write applies:
 *   - the node's publish gate: an agent without publish:public stores the record at the level it had
 *     and the owner gets a request; the owner in person, an agent with the permission, and any caller
 *     on a node whose gate is off publish as before (F-755a6afc2b);
 *   - a node that shows content to signed-in accounts only stores public as members;
 *   - the memory ceilings of whoever holds the keys (coherence review 2026-12-13, C2);
 *   - the workflow space, reached through an id with dots (F-ea534ebb98).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-batch-publish-level.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (security audit 2026-12-13, portion 6): each refusal test was red before the fix.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { workspaceCallerOf, publishRecordsBatchOp } from '../../src/services/workspace/tool-ops.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'b47c0e2a-1111-4222-8333-944455556677';
const WS = 'ws-pub';
const ROOT = `organism.${ORG}.w.${WS}`;
const CONTACT = 'shared.contact';
const now = () => new Date().toISOString();

function organism(): OrganismRecord {
  return {
    id: ORG, name: 'Level', description: 'x', type: 'project', interests: [],
    creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`, owners: [`alice@${NODE}`], admins: [`alice@${NODE}`], members: [`alice@${NODE}`], agentGaiis: [],
    boardId: 'board-level', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${ORG}`, createdAt: now(), updatedAt: now(),
  } as OrganismRecord;
}

function ghii(name: string): GHIIRecord {
  return {
    username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, ownerName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now(),
  } as GHIIRecord;
}

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  const prev = await storage.getMemory(ownerGaii, key);
  await storage.setMemory({
    key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null,
    version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now(), updatedAt: now(),
  });
}

async function world(): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  await storage.createOrganism(organism());
  await storage.createGHII(ghii('alice'));
  await storage.createMembership({ id: 'mem-alice', organismId: ORG, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Pub', createdBy: 'alice' }] });
  await put(storage, `alice@${NODE}`, `${ROOT}.meta.manifest`, {
    manifestVersion: '1', id: WS, name: 'Pub', kind: 'workspace', status: 'active',
    objectTypes: [
      { name: 'contact', namespace: CONTACT, backing: 'memory', mode: 'records' },
      { name: 'shared', namespace: 'shared', backing: 'memory', mode: 'records' },
      { name: 'workflows', namespace: 'shared.workflows', backing: 'memory', mode: 'records' },
    ],
  });
  return storage;
}

const base = { nodeId: NODE, baseUrl: 'http://node.test' };
const gated = { ...base, publishGate: 'agents' } as AimeatConfig;
const alice = (config: AimeatConfig) => workspaceCallerOf({ principal: `alice@${NODE}`, ownerName: 'alice', roles: ['owner'] }, config);
const agent = (config: AimeatConfig, scopes: string[] = ['organism:write']) =>
  workspaceCallerOf({ principal: `helper#alice@${NODE}`, ownerName: 'alice', roles: ['agent'], scopes }, config);

async function latestOf(storage: SqliteStorage, id: string) {
  const { items } = await storage.listAllMemory({ prefix: `${ROOT}.${CONTACT}.${id}.latest`, limit: 10 });
  return items.find(r => r.key === `${ROOT}.${CONTACT}.${id}.latest`) ?? null;
}

describe('batch publish of direct values: the publish gate (F-755a6afc2b)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  it('an agent without publish:public, where the node asks the owner, does not make the record public', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config: gated }, agent(gated),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }] });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.data.published).toBe(1);
    expect((await latestOf(storage, 'c0'))?.visibility).toBe('private');
    const item = r.data.results[0];
    expect(item.stored_visibility).toBe('private');
    // The owner's one-press request, filed after the write.
    expect(item.publish_request).toBeTruthy();
  });

  it('a dry run says what a real run would store, and files nothing', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config: gated }, agent(gated),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }], dryRun: true });
    expect(r.ok && r.data.results[0].stored_visibility).toBe('private');
    expect(r.ok && r.data.results[0].publish_request).toBeUndefined();
    expect(await latestOf(storage, 'c0')).toBeNull();
  });

  it('keeps the use: the owner in person publishes public with the gate on', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config: gated }, alice(gated),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }] });
    expect(r.ok && r.data.published).toBe(1);
    expect((await latestOf(storage, 'c0'))?.visibility).toBe('public');
  });

  it('keeps the use: an agent holding publish:public publishes public with the gate on', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config: gated }, agent(gated, ['organism:write', 'publish:public']),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }] });
    expect(r.ok && r.data.published).toBe(1);
    expect((await latestOf(storage, 'c0'))?.visibility).toBe('public');
  });

  it('keeps the use: on a node whose gate is off (the default) an agent publishes public as before', async () => {
    const config = base as AimeatConfig;
    const r = await publishRecordsBatchOp({ storage: storage as never, config }, agent(config),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }, { id: 'c1', value: { name: 'B' }, visibility: 'members' }] });
    expect(r.ok && r.data.published).toBe(2);
    expect((await latestOf(storage, 'c0'))?.visibility).toBe('public');
    expect((await latestOf(storage, 'c1'))?.visibility).toBe('members');
    expect(r.ok && r.data.results.every(x => x.stored_visibility === undefined)).toBe(true);
  });

  it('a node that shows content to signed-in accounts only stores public as members, and says so', async () => {
    const config = { ...base, contentAccess: 'signed-in' } as unknown as AimeatConfig;
    const r = await publishRecordsBatchOp({ storage: storage as never, config }, alice(config),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'c0', value: { name: 'A' }, visibility: 'public' }] });
    expect(r.ok && r.data.published).toBe(1);
    expect((await latestOf(storage, 'c0'))?.visibility).toBe('members');
    expect(r.ok && r.data.results[0].warning?.code).toBe('PUBLIC_IS_SIGNED_IN_HERE');
  });
});

describe('batch publish of direct values: the memory ceilings (C2)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });
  const limited = { ...base, memoryMaxKeysPerAgent: 9, memoryMaxValueSizeKb: 1, memoryQuotaMb: 100 } as AimeatConfig;
  const records = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, value: { name: `C${i}` } }));

  it('refuses a batch whose keys would take the holder past the key ceiling, and writes nothing', async () => {
    // Three keys already held (registry, manifest, one more), and four records add eight keys.
    await put(storage, `alice@${NODE}`, 'notes.one', { x: 1 });
    const r = await publishRecordsBatchOp({ storage: storage as never, config: limited }, alice(limited),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: records(4) });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.status).toBe(413);
    expect(r.code).toBe('QUOTA_EXCEEDED');
    expect(await latestOf(storage, 'c0')).toBeNull();
  });

  it('refuses a value over the value size limit, naming the record', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config: limited }, alice(limited),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: [{ id: 'big', value: { text: 'x'.repeat(2000) } }] });
    expect(!r.ok && r.code).toBe('QUOTA_EXCEEDED');
    expect(!r.ok && r.message).toContain('"big"');
    expect(await latestOf(storage, 'big')).toBeNull();
  });

  it('keeps the use: a batch inside the ceilings publishes, and an unchanged re-publish counts nothing', async () => {
    const first = await publishRecordsBatchOp({ storage: storage as never, config: limited }, alice(limited),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: records(3) });
    expect(first.ok && first.data.published).toBe(3);
    // Eight keys held now; the same three values again write nothing and are not refused.
    const again = await publishRecordsBatchOp({ storage: storage as never, config: limited }, alice(limited),
      { organismId: ORG, ws: WS, namespace: CONTACT, records: records(3) });
    expect(again.ok && again.data.skipped).toBe(3);
  });
});

describe('batch publish: the workflow space by key (F-ea534ebb98)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });
  const config = base as AimeatConfig;

  it('refuses an id with dots that lands in the workflow space under the namespace above it', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config }, alice(config),
      { organismId: ORG, ws: WS, namespace: 'shared', records: [{ id: 'workflows.wf1', value: { steps: [] } }] });
    expect(!r.ok && r.code).toBe('WORKFLOW_SPACE');
    const { items } = await storage.listAllMemory({ prefix: `${ROOT}.shared.workflows.`, limit: 10 });
    expect(items).toHaveLength(0);
  });

  it('keeps the use: a record of the namespace above publishes as before', async () => {
    const r = await publishRecordsBatchOp({ storage: storage as never, config }, alice(config),
      { organismId: ORG, ws: WS, namespace: 'shared', records: [{ id: 'note1', value: { text: 'hi' } }] });
    expect(r.ok && r.data.published).toBe(1);
  });
});
