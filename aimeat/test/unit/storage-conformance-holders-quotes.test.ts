/**
 * @file test/unit/storage-conformance-holders-quotes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two repositories of the NextGen 2026-12 work on both providers.
 *   - MemoryHolderRepository: a member's rows change holder to the organism with one UPDATE
 *     (reassignMemoryOwner), and the organism-held rows that carry a writer tag are found in pages
 *     in (holder, key) order (listOrganismHeldKeysTagged), a row in the bin left out.
 *   - QuoteRepository: a quote is written, read, listed newest first, counted, replaced only on the
 *     version it was read at, and deleted.
 *   Each case runs on every configured provider and, where both run, requires the same answer.
 *
 *   A run without DATABASE_URL checks SQLite only, and a configured Postgres that does not connect
 *   fails the suite.
 * @structure provs · onEach / same · cases
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/storage-conformance-holders-quotes.test.ts
 * @version-history
 *   2026-12-06 — Initial (check:storage-conformance: the holder and quote repositories had no two-provider case).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rmSync, existsSync } from 'node:fs';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { QuoteRecord } from '../../src/models/quote-schemas.js';

const SQLITE_PATH = `./test/.conformance-holders-quotes-${process.pid}.db`;
const PG_URL = process.env.DATABASE_URL ?? '';
const REQUIRE_POSTGRES = process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES === 'true';
const NODE = 'conformance-node';

interface Provider { name: string; storage: Storage }
const provs: Provider[] = [];
const RUN = randomUUID().slice(0, 8);

beforeAll(async () => {
  if (REQUIRE_POSTGRES && !PG_URL) throw new Error('Postgres conformance requires DATABASE_URL.');
  provs.push({ name: 'sqlite', storage: await createStorage({ provider: 'sqlite', sqlitePath: SQLITE_PATH }) });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  console.info(`[conformance-holders-quotes] providers checked: ${provs.map(p => p.name).join(', ')}`);
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  for (const suffix of ['', '-wal', '-shm']) {
    const p = SQLITE_PATH + suffix;
    if (existsSync(p)) { try { rmSync(p); } catch { /* the test's own scratch file */ } }
  }
});

async function onEach<T>(fn: (s: Storage, p: string) => Promise<T>): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  for (const { name, storage } of provs) out[name] = await fn(storage, `${RUN}${name.slice(0, 2)}`);
  return out;
}

function same<T>(results: Record<string, T>): T {
  const values = Object.values(results);
  for (const v of values.slice(1)) expect(v).toEqual(values[0]);
  return values[0]!;
}

const now = '2026-12-06T10:00:00.000Z';
const put = (s: Storage, who: string, key: string, tags: string[]) => s.setMemory({
  key, ownerGaii: who, value: { k: key }, visibility: 'private', tags, ttlHours: null, version: 1, createdAt: now, updatedAt: now,
});

describe('MemoryHolderRepository on both providers', () => {
  it('gives a member\'s rows to the organism, and leaves a key the organism holds already', async () => {
    const r = await onEach(async (s, p) => {
      const member = `alice${p}@${NODE}`, org = `organism:org${p}`;
      await put(s, member, 'ws.a', []);
      await put(s, member, 'ws.b', []);
      await put(s, org, 'ws.b', []);
      const moved = await s.reassignMemoryOwner(member, org, ['ws.a', 'ws.b', 'ws.none']);
      return {
        moved: [...moved].sort(),
        orgHolds: !!(await s.getMemory(org, 'ws.a')),
        memberKept: !!(await s.getMemory(member, 'ws.b')),
        memberLost: !(await s.getMemory(member, 'ws.a')),
      };
    });
    expect(same(r)).toEqual({ moved: ['ws.a'], orgHolds: true, memberKept: true, memberLost: true });
  });

  it('finds the organism-held rows that carry a writer tag in pages, in (holder, key) order, and none in the bin', async () => {
    const r = await onEach(async (s, p) => {
      const o1 = `organism:a${p}`, o2 = `organism:b${p}`, tag = `written-by:carol${p}@${NODE}`;
      await put(s, o1, 'k1', [tag]);
      await put(s, o1, 'k2', ['other']);
      await put(s, o1, 'k3', [tag, 'x']);
      await put(s, o2, 'k1', [tag]);
      await put(s, o2, 'k4', [tag]);
      await put(s, `carol${p}@${NODE}`, 'k5', [tag]);   // not an organism: never answered
      await s.deleteMemory(o2, 'k4');                    // in the bin: never answered
      const first = await s.listOrganismHeldKeysTagged([tag, `unused${p}`], { limit: 2 });
      const rest = await s.listOrganismHeldKeysTagged([tag], { limit: 2, after: first[first.length - 1] });
      const none = await s.listOrganismHeldKeysTagged([], { limit: 10 });
      const strip = (rows: Array<{ ownerGaii: string; key: string }>) => rows.map(x => `${x.ownerGaii.replace(p, '')}/${x.key}`);
      return { first: strip(first), rest: strip(rest), none: none.length };
    });
    expect(same(r)).toEqual({
      first: ['organism:a/k1', 'organism:a/k3'],
      rest: ['organism:b/k1'],
      none: 0,
    });
  });
});

const quote = (id: string, owner: string, createdAt: string, extra: Partial<QuoteRecord> = {}): QuoteRecord => ({
  id, ownerGhii: owner, organismId: null, status: 'draft', numberSeq: null, quoteNumber: null, title: `Quote ${id}`,
  seller: { name: 'Alice Oy' }, buyer: { name: 'Bob', email: 'bob@example.com' },
  lines: [], currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550, vatBreakdown: [],
  validDays: 14, quoteDate: null, validUntil: null, paymentTermsDays: 14, sentAt: null, signRequestId: null,
  mailed: false, acceptance: null, invoiceId: null, notes: null, createdAt, updatedAt: createdAt, version: 1, ...extra,
});

describe('QuoteRepository on both providers', () => {
  it('writes, reads, lists newest first, counts, replaces on the read version only, and deletes', async () => {
    const r = await onEach(async (s, p) => {
      const owner = `alice${p}@${NODE}`;
      const a = `q-a-${p}`, b = `q-b-${p}`;
      await s.createQuote(quote(a, owner, '2026-12-01T10:00:00.000Z'));
      await s.createQuote(quote(b, owner, '2026-12-02T10:00:00.000Z', { status: 'sent', validUntil: '2026-12-16' }));
      const listed = (await s.listQuotes({ ownerGhii: owner })).map(q => q.id.replace(p, ''));
      const sent = (await s.listQuotes({ ownerGhii: owner, status: 'sent' })).map(q => q.id.replace(p, ''));
      const counted = await s.countQuotes({ ownerGhii: owner });
      const read = await s.getQuote(a);
      const replaced = await s.updateQuote({ ...read!, title: 'Kitchen renovation' }, 1);
      const stale = await s.updateQuote({ ...read!, title: 'Lost write' }, 1);
      const after = await s.getQuote(a);
      const deleted = await s.deleteQuote(b);
      const gone = await s.getQuote(b);
      const page = (await s.listQuotes({ ownerGhii: owner, limit: 1, offset: 0 })).length;
      return {
        listed, sent, counted, replaced, stale, title: after?.title, version: after?.version,
        buyer: after?.buyer.email, deleted, gone: gone ?? null, page,
      };
    });
    expect(same(r)).toEqual({
      listed: ['q-b-', 'q-a-'], sent: ['q-b-'], counted: 2, replaced: true, stale: false,
      title: 'Kitchen renovation', version: 2, buyer: 'bob@example.com', deleted: true, gone: null, page: 1,
    });
  });
});
