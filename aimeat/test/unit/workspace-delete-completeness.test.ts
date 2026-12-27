/**
 * @file workspace-delete-completeness.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workspace deletes on a real SQLite store: what each one removes, and what it may.
 *   - the batch delete outside a workspace asks the organism namespace rule per key (F-66d82399a6);
 *   - the single delete removes the whole instance however many sibling ids sort before it (F-73eae25fb9);
 *   - the batch delete takes a document's risk marks, shared fingerprint and section filing with it,
 *     as the single delete does (coherence review 2026-12-13, C7);
 *   - the batch delete refuses the workflow space reached through a dotted ws or id (F-ea534ebb98).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workspace-delete-completeness.test.ts
 * @version-history
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-13 — Initial (security audit 2026-12-13, portion 6): each refusal test was red before the fix.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { workspaceCallerOf, deleteRecordsBatchOp } from '../../src/services/workspace/tool-ops.js';
import { deleteWorkspaceInstance } from '../../src/services/workspace/write.js';
import { workspaceRiskKey } from '../../src/services/content-risk/risk-keys.js';
import { sharedProfileKeyOf } from '../../src/services/place/shared-profile-key.js';
import type { OrganismRecord, OrganismMembershipRecord, GHIIRecord, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'test-node';
const ORG = 'b47c0e2a-1111-4222-8333-944455556688';
const WS = 'ws-del';
const ROOT = `organism.${ORG}.w.${WS}`;
const DOCS = 'shared.docs';
const SYSTEM = `system@${NODE}`;
const config = { nodeId: NODE, baseUrl: 'http://node.test' } as AimeatConfig;
const now = () => new Date().toISOString();

function organism(): OrganismRecord {
  return {
    id: ORG, name: 'Delete', description: 'x', type: 'project', interests: [],
    creatorGhii: `alice@${NODE}`, createdBy: `alice@${NODE}`, owners: [`alice@${NODE}`], admins: [`alice@${NODE}`], members: [`alice@${NODE}`, `bob@${NODE}`], agentGaiis: [],
    boardId: 'board-del', joinPolicy: 'open', maxMembers: 100, visibility: 'public',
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

const row = (ownerGaii: string, key: string, value: unknown): MemoryRecord => ({
  key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now(),
});

async function put(storage: SqliteStorage, ownerGaii: string, key: string, value: unknown): Promise<void> {
  const prev = await storage.getMemory(ownerGaii, key);
  await storage.setMemory({ ...row(ownerGaii, key, value), version: (prev?.version ?? 0) + 1, createdAt: prev?.createdAt ?? now() });
}

async function world(): Promise<SqliteStorage> {
  const storage = new SqliteStorage(':memory:');
  await storage.createOrganism(organism());
  for (const [name, role] of [['alice', 'creator'], ['bob', 'member']] as const) {
    await storage.createGHII(ghii(name));
    await storage.createMembership({ id: `mem-${name}`, organismId: ORG, ghii: name, role, status: 'active', joinedAt: now() } as OrganismMembershipRecord);
  }
  await put(storage, `alice@${NODE}`, `organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Del', createdBy: 'alice' }] });
  await put(storage, `alice@${NODE}`, `${ROOT}.meta.manifest`, {
    manifestVersion: '1', id: WS, name: 'Del', kind: 'workspace', status: 'active',
    objectTypes: [
      { name: 'docs', namespace: DOCS, backing: 'memory', mode: 'document' },
      { name: 'shared', namespace: 'shared', backing: 'memory', mode: 'records' },
      { name: 'workflows', namespace: 'shared.workflows', backing: 'memory', mode: 'records' },
    ],
  });
  return storage;
}

const alice = workspaceCallerOf({ principal: `alice@${NODE}`, ownerName: 'alice', roles: ['owner'] }, config);
const bob = workspaceCallerOf({ principal: `bob@${NODE}`, ownerName: 'bob', roles: ['owner'] }, config);
const bobsAgent = workspaceCallerOf({ principal: `helper#bob@${NODE}`, ownerName: 'bob', roles: ['agent'], scopes: ['organism:write'] }, config);

describe('the batch delete outside a workspace asks the namespace rule (F-66d82399a6)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });
  const key = `organism.${ORG}.notes.n1`;

  it('refuses an agent the rule refuses (no contribution consent), and the row stays', async () => {
    await put(storage, `bob@${NODE}`, key, { text: 'bob' });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, bobsAgent, { organismId: ORG, namespace: 'notes', ids: ['n1'] });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe('CONSENT_REQUIRED');
    expect(await storage.getMemory(`bob@${NODE}`, key)).not.toBeNull();
  });

  it('keeps the use: the member in person removes their own organism record', async () => {
    await put(storage, `bob@${NODE}`, key, { text: 'bob' });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, bob, { organismId: ORG, namespace: 'notes', ids: ['n1'] });
    expect(r.ok && r.data.rows_removed).toBe(1);
    expect(await storage.getMemory(`bob@${NODE}`, key)).toBeNull();
  });
});

describe('the single delete removes the whole instance (F-73eae25fb9)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  it('removes .latest and .version.N although more than 5000 sibling ids sort before them', async () => {
    const base = `${ROOT}.shared.c0`;
    // Sibling ids `c0-N` sort before `c0.` ('-' is before '.'), and they are another member's.
    await storage.bulkSetMemory(Array.from({ length: 5001 }, (_, i) => row(`bob@${NODE}`, `${base}-${i}.latest`, { i })));
    await put(storage, `alice@${NODE}`, `${base}.latest`, { name: 'c0' });
    await put(storage, `alice@${NODE}`, `${base}.version.1`, { name: 'c0' });
    const removed = await deleteWorkspaceInstance(storage, { base, callerGhii: `alice@${NODE}` });
    expect(removed).toBe(2);
    expect(await storage.getMemory(`alice@${NODE}`, `${base}.latest`)).toBeNull();
    expect(await storage.getMemory(`alice@${NODE}`, `${base}.version.1`)).toBeNull();
    // Use kept: no sibling id was touched.
    expect((await storage.listMemoryKeysByPrefix(`${base}-`)).length).toBe(5001);
  }, 60_000);
});

describe('the batch delete takes a document\'s marks and filing with it (C7)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });

  async function documentWithMarks(id: string): Promise<{ latest: string; fingerprint: string }> {
    const latest = `${ROOT}.${DOCS}.${id}.latest`;
    await put(storage, `alice@${NODE}`, latest, { title: id, markdown: 'x' });
    const fingerprint = sharedProfileKeyOf(ORG, WS, DOCS, id);
    await put(storage, SYSTEM, fingerprint, { doc: { key: latest } });
    const risk = (await storage.getMemory(SYSTEM, workspaceRiskKey(ORG, WS)))?.value as { items?: Record<string, unknown> } | undefined;
    await put(storage, SYSTEM, workspaceRiskKey(ORG, WS), { v: 1, items: { ...(risk?.items ?? {}), [`memory:${latest}`]: { by: 'alice' } } });
    return { latest, fingerprint };
  }

  it('removes the risk entry, the fingerprint and the section filing of each deleted document', async () => {
    const d1 = await documentWithMarks('d1');
    const d2 = await documentWithMarks('d2');
    await put(storage, `alice@${NODE}`, `${ROOT}.meta.sections.docs`, { sections: [{ id: 's1', name: 'One', parentId: null, documents: ['d1', 'd2'] }] });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: WS, namespace: DOCS, ids: ['d1'] });
    expect(r.ok && r.data.rows_removed).toBe(1);
    const risk = (await storage.getMemory(SYSTEM, workspaceRiskKey(ORG, WS)))?.value as { items: Record<string, unknown> };
    expect(Object.keys(risk.items)).toEqual([`memory:${d2.latest}`]);
    expect(await storage.getMemory(SYSTEM, d1.fingerprint)).toBeNull();
    const sections = (await storage.getMemory(`alice@${NODE}`, `${ROOT}.meta.sections.docs`))?.value as { sections: Array<{ documents: string[] }> };
    expect(sections.sections[0].documents).toEqual(['d2']);
    // Use kept: the document that was not deleted keeps its fingerprint.
    expect(await storage.getMemory(SYSTEM, d2.fingerprint)).not.toBeNull();
  });
});

describe('the batch delete refuses the workflow space by key (F-ea534ebb98)', () => {
  let storage: SqliteStorage;
  beforeEach(async () => { storage = await world(); });
  const wfKey = `${ROOT}.shared.workflows.wf1.latest`;

  it('refuses an id with dots under the namespace above the workflow space', async () => {
    await put(storage, `alice@${NODE}`, wfKey, { steps: [] });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: WS, namespace: 'shared', ids: ['workflows.wf1'] });
    expect(!r.ok && r.code).toBe('WORKFLOW_SPACE');
    expect(await storage.getMemory(`alice@${NODE}`, wfKey)).not.toBeNull();
  });

  it('refuses a ws with dots that carries the first part of the workflow namespace', async () => {
    await put(storage, `alice@${NODE}`, wfKey, { steps: [] });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: `${WS}.shared`, namespace: 'workflows', ids: ['wf1'] });
    expect(!r.ok && r.code).toBe('WORKFLOW_SPACE');
    expect(await storage.getMemory(`alice@${NODE}`, wfKey)).not.toBeNull();
  });

  it('keeps the use: a record of the namespace above is deleted as before', async () => {
    await put(storage, `alice@${NODE}`, `${ROOT}.shared.note1.latest`, { text: 'x' });
    const r = await deleteRecordsBatchOp({ storage: storage as never, config }, alice, { organismId: ORG, ws: WS, namespace: 'shared', ids: ['note1'] });
    expect(r.ok && r.data.rows_removed).toBe(1);
  });
});
