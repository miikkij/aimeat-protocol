/**
 * @file test/unit/quota-room-edges.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The edges of the bin's bound (services/quota/bin-room.ts) and of the room of a write
 *   (services/quota/room.ts): what the bin gives up, for whom, and for which writes.
 * @structure many removed checkouts · a batch that adds nothing · a write that stores nothing · the owner in person
 * @usage cd aimeat && pnpm exec vitest run test/unit/quota-room-edges.test.ts   (DATABASE_URL adds PostgreSQL)
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (change-prover, third run on security review portion 34).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Storage } from '../../src/storage/interface.js';
import type { CheckoutSessionRecord } from '../../src/commerce/types.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { writeMemoryBatch } from '../../src/services/memory/batch-write.js';
import { deleteMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { createMemoryDbService } from '../../src/services/db/index.js';
import { sessionRecordKey, writeSessionWithinCeilings } from '../../src/commerce/session-record.js';
import { removeSession } from '../../src/commerce/session-service.js';
import { putRecord } from '../../src/commerce/platform-fee.js';
import { workspaceCallerOf, writeWorkspaceDraftsOp } from '../../src/services/workspace/tool-ops.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('quota-room-edges');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NODE = 'aimeat-local-001-dev';
const KB = 1024, MB = 1024 * KB;
const config = { ...loadConfig().config, nodeId: NODE, memoryQuotaMb: 1, memoryMaxValueSizeKb: 100 } as AimeatConfig;

describe.each(names)('on %s', (backend) => {
  let storage: Storage, alice = '', ALICE = '';
  beforeEach(async () => {
    storage = storageOf(backend);
    alice = `alice${randomUUID().slice(0, 8)}`;
    ALICE = `${alice}@${NODE}`;
    const at = new Date().toISOString();
    await storage.createOwner({ name: alice, displayName: alice, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ username: alice, nodeId: NODE, ghii: ALICE, displayName: alice, verificationLevel: 0, ownerName: alice, createdAt: at, updatedAt: at } as never);
  });
  const deps = () => ({ storage, config });
  const write = async (key: string, kb: number): Promise<string> => {
    const r = await writeMemoryRecord(deps(), { principal: ALICE, targetGaii: ALICE, scopes: [], roles: ['owner'] },
      { key, value: 'x'.repeat(kb * KB - 2), visibility: 'private', pipeline: 'test' } as never);
    return r.ok ? 'ok' : `${r.code}: ${r.message}`;
  };
  const remove = (key: string) => deleteMemoryRecord(deps() as never, { caller: ALICE, ownerName: alice, roles: ['owner'], scopes: [], key } as never);
  const inBin = async (): Promise<string[]> => (await storage.listBinnedMemory(ALICE, { limit: 5000 })).map(r => r.key);
  const checkout = (inputKb: number): CheckoutSessionRecord => {
    const now = new Date().toISOString();
    return { id: `cs_${randomUUID()}`, status: 'open', buyerOwner: alice, buyerGhii: ALICE, items: [{ input: 'x'.repeat(inputKb * KB) }], total: 0, createdAt: now, updatedAt: now, expiresAt: new Date(Date.now() + 3_600_000).toISOString() } as unknown as CheckoutSessionRecord;
  };
  const open = async (s: CheckoutSessionRecord): Promise<string> => writeSessionWithinCeilings(storage, config, s, () => putRecord(storage, ALICE, sessionRecordKey(s.id), s, 25)).then(() => 'ok', (e: Error) => e.message);
  /** Fill the live records and the bin to just under two quotas: ten in the bin, ten live, 100 kB each. */
  const fillBoth = async (): Promise<void> => {
    for (const round of ['bin', 'live']) {
      for (let i = 0; i < 10; i++) expect(await write(`${round}.${i}`, 100)).toBe('ok');
      if (round === 'bin') for (let i = 0; i < 10; i++) expect((await remove(`bin.${i}`)).ok).toBe(true);
    }
  };

  it('many small checkouts opened and removed today do not lift the bound of the bin', async () => {
    for (let i = 0; i < 500; i++) {
      const s = checkout(0);
      expect(await open(s)).toBe('ok');
      await removeSession(storage, ALICE, s.id);
    }
    for (let i = 0; i < 30; i++) { await write(`turn.${i}`, 100); await remove(`turn.${i}`); }
    expect(Math.round(await storage.sumMemoryBytes(ALICE) / MB), 'megabytes kept under a quota of 1 MB').toBeLessThanOrEqual(2);
  }, 90_000);   // 500 checkouts opened and removed one after another: 16 seconds on PostgreSQL

  it('a batch that adds nothing gives up nothing of the bin, as a single write that adds nothing', async () => {
    await fillBoth();
    // A record a service of the node writes, such as an order: it never waits for room.
    await putRecord(storage, ALICE, 'commerce.order.x', { text: 'x'.repeat(60 * KB) });
    const before = await inBin();
    expect(await write('live.0', 100)).toBe('ok');
    expect(await inBin(), 'a single write of the same size').toEqual(before);
    await writeMemoryBatch({ ...deps(), memoryDb: createMemoryDbService(storage, { nodeId: NODE }) }, { principal: ALICE, targetGaii: ALICE, session: { roles: ['owner'] } },
      [{ key: 'live.0', value: 'y'.repeat(100 * KB - 2) }] as never, { quota: { maxKeysPerOwner: 1000, maxValueSizeBytes: MB, totalQuotaBytes: MB } } as never, 'bulk');
    expect(await inBin(), 'a batch of the same size').toEqual(before);
  });

  it('a free checkout the account holder opens in person has room when their live records have it', async () => {
    await fillBoth();
    for (let i = 0; i < 3; i++) await remove(`live.${i}`);
    expect(await open(checkout(60))).toBe('ok');
  });

  /** A workspace of alice's with one record space. */
  const workspace = async (): Promise<{ organismId: string; ws: string }> => {
    const organismId = randomUUID(), ws = 'ws-crm', at = new Date().toISOString();
    await storage.createOrganism({
      id: organismId, name: 'Shop', description: 'x', type: 'project', interests: [], creatorGhii: ALICE, admins: [ALICE], members: [ALICE], agentGaiis: [],
      boardId: `board-${organismId}`, joinPolicy: 'open', maxMembers: 100, visibility: 'public', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${organismId}`, createdAt: at, updatedAt: at,
    } as never);
    await storage.createMembership({ id: `mem-${organismId}`, organismId, ghii: alice, role: 'creator', status: 'active', joinedAt: at } as never);
    await putRecord(storage, ALICE, `organism.${organismId}.meta.workspaces`, { workspaces: [{ id: ws, name: 'CRM', createdBy: alice }] });
    await putRecord(storage, ALICE, `organism.${organismId}.w.${ws}.meta.manifest`, {
      manifestVersion: '1', id: ws, name: 'CRM', kind: 'workspace', status: 'active', objectTypes: [{ name: 'contact', namespace: 'shared.contact', backing: 'memory', mode: 'records' }],
    });
    return { organismId, ws };
  };
  const person = () => workspaceCallerOf({ principal: ALICE, ownerName: alice, roles: ['owner'] }, config);

  it('a workspace write that is refused and stores nothing gives up nothing of the bin', async () => {
    const at = await workspace();
    await fillBoth();
    for (let i = 0; i < 2; i++) await remove(`live.${i}`);
    const before = await inBin();
    const r = await writeWorkspaceDraftsOp(deps(), person(), { ...at, space: 'contact', id: 'c1', value: { name: 'x'.repeat(90 * KB) }, ifVersion: 7, pipeline: 'test' } as never);
    expect(r).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    expect(await inBin(), 'deleted records after a write that stored nothing').toEqual(before);
  });
});
