/**
 * @file test/unit/owner-export-storage-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The storage reads the account data export added on 2026-12-13 (decision 4 of the M4
 *   security review), on SQLite and, when DATABASE_URL is set, on PostgreSQL: each returns the account's
 *   own rows and not another account's, and its pages, read to the end, give every row once.
 *   listJoinRequestsOfAccount, listExtensionInstancesByOwner, listLinksOfIdentities,
 *   listReviewsByOperator, listAppRowsByAuthor, listOwnerUsageCalls, listOwnerUsageEvents,
 *   listMemoryHistoryOfOwner, listOAuthApprovalsByOwner, and the keyset pages of
 *   listClassificationAudit (`before`), listMemoryWriteTally (`after`) and listValueKeys (`afterKey`).
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-export-storage-reads.test.ts
 *   (with DATABASE_URL from .env.test.postgres-kysely for the PostgreSQL arm)
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision 4 of the M4 security review).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';

requirePostgresWhenAsked('owner-export-storage-reads');

const SQLITE_PATH = `./test/.owner-export-storage-reads-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const NODE = 'export-reads';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(SQLITE_PATH + suffix)) rmSync(SQLITE_PATH + suffix, { force: true });
});

/** Every row of an offset-paged read, two at a time. */
async function offsetPages<T>(read: (p: { limit: number; offset: number }) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (;;) {
    const rows = await read({ limit: 2, offset: out.length });
    out.push(...rows);
    if (rows.length < 2) return out;
  }
}

/** A minute later than `base` by `n` minutes, as ISO. */
const at = (n: number) => new Date(Date.UTC(2026, 11, 13, 10, n)).toISOString();

describe.each([['sqlite'], ['postgres-kysely']])('the export\'s storage reads on %s', (name) => {
  const s = () => provs.find(p => p.name === name)?.storage;
  const run = randomUUID().slice(0, 8);
  const alice = `alice${run}`, bob = `bob${run}`;
  const aliceGhii = `${alice}@${NODE}`, bobGhii = `${bob}@${NODE}`;

  it('join requests, extension instances, links and reviews: the account\'s own, every page', async () => {
    const st = s(); if (!st) return;
    for (let i = 0; i < 3; i++) await st.createJoinRequest({ id: `jr-${run}-${i}`, organismId: `org-${run}`, ghii: alice, status: 'pending', createdAt: at(i) });
    await st.createJoinRequest({ id: `jr-${run}-b`, organismId: `org-${run}`, ghii: bob, status: 'pending', createdAt: at(9) });
    const joins = await offsetPages(p => st.listJoinRequestsOfAccount([alice, aliceGhii], p));
    expect(joins.map(j => j.id)).toEqual([0, 1, 2].map(i => `jr-${run}-${i}`));

    for (let i = 0; i < 3; i++) {
      await st.createExtensionInstance({ id: `i-${run}-${i}`, extensionName: `ext-${run}`, config: { n: i }, status: 'active', createdBy: aliceGhii, createdAt: at(i), updatedAt: at(i) });
    }
    await st.createExtensionInstance({ id: `i-${run}-b`, extensionName: `ext-${run}`, config: {}, status: 'active', createdBy: bobGhii, createdAt: at(9), updatedAt: at(9) });
    const inst = await offsetPages(p => st.listExtensionInstancesByOwner(aliceGhii, p));
    expect(inst.map(i => i.id).sort()).toEqual([0, 1, 2].map(i => `i-${run}-${i}`));

    await st.createLink({ source: `packages/a-${run}/manifest`, target: 'n1', relation: 'references', description: 'alice own', linked_at: at(1), linked_by: aliceGhii } as never, aliceGhii);
    await st.createLink({ source: `packages/b-${run}/manifest`, target: 'n2', relation: 'references', description: 'alice in bob', linked_at: at(2), linked_by: aliceGhii } as never, bobGhii);
    await st.createLink({ source: `packages/b-${run}/manifest`, target: 'n3', relation: 'references', description: 'bob own', linked_at: at(3), linked_by: bobGhii } as never, bobGhii);
    const links = await offsetPages(p => st.listLinksOfIdentities([aliceGhii], p));
    expect(links.map(l => l.description)).toEqual(['alice own', 'alice in bob']);

    for (let i = 0; i < 3; i++) {
      await st.createReview({ id: `rv-${run}-${i}`, packageId: `packages/p-${run}/manifest`, operatorGaii: aliceGhii, reason: 'routine_review', action: 'approved', timestamp: at(i) } as never);
    }
    await st.createReview({ id: `rv-${run}-b`, packageId: `packages/p-${run}/manifest`, operatorGaii: bobGhii, reason: 'routine_review', action: 'approved', timestamp: at(9) } as never);
    const reviews = await offsetPages(p => st.listReviewsByOperator(aliceGhii, p));
    expect(reviews.map(r => r.id)).toEqual([0, 1, 2].map(i => `rv-${run}-${i}`));
  });

  it('app rows by author and usage rows by owner: keyset pages give every row once', async () => {
    const st = s(); if (!st) return;
    const row = (id: string, author: string) => ({
      id, appId: `app_${run}`, side: 'live' as const, space: 'scores', rowId: id, author, writtenBy: author, k1: '', k2: '', k3: '',
      rank: null, occurredAt: at(1), createdAt: at(1), updatedAt: at(1), body: { id }, bytes: 10,
    });
    await st.appendAppRows([row(`${run}-r1`, aliceGhii), row(`${run}-r2`, aliceGhii), row(`${run}-r3`, aliceGhii), row(`${run}-rb`, bobGhii)]);
    const rows: string[] = [];
    for (let after: string | undefined; ;) {
      const page = await st.listAppRowsByAuthor(aliceGhii, { limit: 2, ...(after ? { after } : {}) });
      rows.push(...page.map(r => r.rowId));
      if (page.length < 2) break;
      after = page[page.length - 1].id;
    }
    expect(rows.sort()).toEqual([`${run}-r1`, `${run}-r2`, `${run}-r3`]);

    const call = (id: string, owner: string, ts: string) => ({ id, ts, ownerGhii: owner, actorGaii: '', actorKind: 'owner', surface: 'mcp', coordinate: 'c', appId: '', counterpartyGhii: '', outcome: 'ok', reason: '', durationMs: 1, chargedUnits: 0, unit: '', currency: '', entitlementId: '', runId: '', meta: {}, answerChars: 0 });
    // Two calls at the same moment: the (ts, id) cursor must not lose either.
    await st.appendUsageCall([call(`u-${run}-1`, aliceGhii, at(1)), call(`u-${run}-2`, aliceGhii, at(1)), call(`u-${run}-3`, aliceGhii, at(2)), call(`u-${run}-b`, bobGhii, at(1))] as never);
    const calls: string[] = [];
    for (let after: { ts: string; id: string } | undefined; ;) {
      const page = await st.listOwnerUsageCalls({ ownerGhii: aliceGhii, archive: false, limit: 2, ...(after ? { after } : {}) });
      calls.push(...page.map(c => c.id));
      if (page.length < 2) break;
      after = { ts: page[page.length - 1].ts, id: page[page.length - 1].id };
    }
    expect(calls).toEqual([`u-${run}-1`, `u-${run}-2`, `u-${run}-3`]);
    expect(await st.listOwnerUsageCalls({ ownerGhii: aliceGhii, archive: true, limit: 10 })).toEqual([]);

    await st.appendUsageEvent({ id: `ue-${run}`, ts: at(1), agentGaii: `a#${aliceGhii}`, ownerGhii: aliceGhii, model: 'm', provider: 'p', promptTokens: 1, completionTokens: 1, costUsd: null, priceRef: null, source: 'chat', apiKeyScope: 'own' } as never);
    expect((await st.listOwnerUsageEvents({ ownerGhii: aliceGhii, archive: false, limit: 10 })).map(e => e.id)).toEqual([`ue-${run}`]);
    expect(await st.listOwnerUsageEvents({ ownerGhii: bobGhii, archive: false, limit: 10 })).toEqual([]);
  });

  it('memory history, OAuth approvals, the classification audit, the write tally and the value signals', async () => {
    const st = s(); if (!st) return;
    for (let v = 1; v <= 3; v++) {
      for (const key of ['h.a', 'h.b']) {
        await st.setMemory({ key, ownerGaii: aliceGhii, value: { v }, visibility: 'private', tags: [], ttlHours: null, version: v, trackable: true, createdAt: at(0), updatedAt: at(v) } as never);
      }
    }
    const hist: string[] = [];
    for (let after: { key: string; version: number } | undefined; ;) {
      const page = await st.listMemoryHistoryOfOwner(aliceGhii, { limit: 3, ...(after ? { after } : {}) });
      hist.push(...page.map(h => `${h.key}@${h.version}`));
      if (page.length < 3) break;
      after = { key: page[page.length - 1].key, version: page[page.length - 1].version };
    }
    expect(hist).toEqual(['h.a@1', 'h.a@2', 'h.b@1', 'h.b@2']);
    expect(await st.listMemoryHistoryOfOwner(bobGhii, { limit: 10 })).toEqual([]);

    for (let i = 0; i < 3; i++) await st.createOAuthApproval({ clientId: `cl-${run}-${i}`, gaii: `a#${aliceGhii}`, owner: alice, scope: 'aimeat:full', approvedAt: at(i) });
    await st.createOAuthApproval({ clientId: `cl-${run}-b`, gaii: `b#${bobGhii}`, owner: bob, scope: 'aimeat:full', approvedAt: at(1) });
    expect((await offsetPages(p => st.listOAuthApprovalsByOwner(alice, p))).map(a => a.clientId)).toEqual([0, 1, 2].map(i => `cl-${run}-${i}`));

    const audit = (id: string, owner: string, lastAt: string) => ({
      id, minute: lastAt.slice(0, 16), scope: owner, ownerGaii: owner, kind: 'memory', key: `k-${id}`, label: 'internal',
      reader: bobGhii, readerKind: 'human', action: 'read', purpose: null, count: 1, firstAt: lastAt, lastAt,
    });
    await st.addClassificationAudit([audit(`ca-${run}-1`, aliceGhii, at(3)), audit(`ca-${run}-2`, aliceGhii, at(3)), audit(`ca-${run}-3`, aliceGhii, at(1)), audit(`ca-${run}-b`, bobGhii, at(2))] as never);
    const seen: string[] = [];
    for (let before: { lastAt: string; id: string } | undefined; ;) {
      const page = await st.listClassificationAudit({ ownerGaiis: [aliceGhii], limit: 2, ...(before ? { before } : {}) });
      seen.push(...page.map(r => r.id));
      if (page.length < 2) break;
      before = { lastAt: page[page.length - 1].lastAt, id: page[page.length - 1].id };
    }
    expect(seen.sort()).toEqual([1, 2, 3].map(i => `ca-${run}-${i}`));

    await st.upsertMemoryWriteTally([
      { ownerGaii: aliceGhii, key: 'k1', writerPrincipal: 'w1', writeCount: 1, deleteCount: 0, at: at(1) },
      { ownerGaii: aliceGhii, key: 'k1', writerPrincipal: 'w2', writeCount: 1, deleteCount: 0, at: at(1) },
      { ownerGaii: aliceGhii, key: 'k2', writerPrincipal: 'w1', writeCount: 1, deleteCount: 0, at: at(1) },
      { ownerGaii: bobGhii, key: 'k1', writerPrincipal: 'w1', writeCount: 1, deleteCount: 0, at: at(1) },
    ]);
    const hands: string[] = [];
    for (let after = { key: '', writer: '' }; ;) {
      const page = await st.listMemoryWriteTally({ ownerGaii: aliceGhii, limit: 2, after });
      hands.push(...page.map(r => `${r.key}/${r.writerPrincipal}`));
      if (page.length < 2) break;
      after = { key: page[page.length - 1].key, writer: page[page.length - 1].writerPrincipal };
    }
    expect(hands).toEqual(['k1/w1', 'k1/w2', 'k2/w1']);

    const vk = (owner: string, key: string) => ({ ownerGaii: owner, key, producer: `a#${aliceGhii}`, producerLevel: null, producedAt: at(1), revisions: 0, corrections: 0, correctionBytes: 0, lastCorrectedAt: null, readsByOthers: 0, lastReadAt: null, lastBytes: null });
    await st.upsertValueKeys([vk(aliceGhii, 'v1'), vk(aliceGhii, 'v2'), vk(aliceGhii, 'v3'), vk(bobGhii, 'v1')] as never);
    const values: string[] = [];
    for (let afterKey = ''; ;) {
      const page = await st.listValueKeys({ ownerGaii: aliceGhii, limit: 2, afterKey });
      values.push(...page.map(r => r.key));
      if (page.length < 2) break;
      afterKey = page[page.length - 1].key;
    }
    expect(values).toEqual(['v1', 'v2', 'v3']);
  });
});
