/**
 * @file test/unit/memory-keys-left-out.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `leaveOutKeys` of the cross-owner memory reads (MemoryKeysLeftOut), on SQLite and, with
 *   DATABASE_URL, on PostgreSQL, which must answer the same: one owner's records under a prefix are left out
 *   before the limit and the total, the prefixes in `except` stay, another owner's equal key stays, and a
 *   prefix is read as characters, not as a pattern.
 * @usage cd aimeat && DATABASE_URL=postgresql://… pnpm exec vitest run test/unit/memory-keys-left-out.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('memory-keys-left-out');

const PG_URL = process.env.DATABASE_URL ?? '';
const RUN = randomUUID().slice(0, 8);
const HOLDER = `lo${RUN}-system@node`, ALICE = `lo${RUN}-alice@node`;
const WORD = `quastel${RUN}`;
const provs: Array<{ name: string; storage: Storage }> = [];

beforeAll(async () => {
  provs.push({ name: 'sqlite', storage: new SqliteStorage(':memory:') as unknown as Storage });
  if (PG_URL) provs.push({ name: 'postgres-kysely', storage: await createStorage({ provider: 'postgres-kysely', dbUrl: PG_URL }) });
  const at = new Date().toISOString();
  for (const { storage } of provs) {
    const put = (ownerGaii: string, key: string) =>
      storage.setMemory({ key, ownerGaii, value: { name: WORD }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    for (const key of ['k_c.one.a', 'k_c.one.b', 'k_c.two.a', 'kxc.one.a', 'plain']) await put(HOLDER, key);
    await put(ALICE, 'k_c.one.a');
    for (const key of ['k_c.one.gone', 'k_c.two.gone', 'plain.gone']) { await put(HOLDER, key); await storage.deleteMemory(HOLDER, key, HOLDER); }
  }
}, 60_000);

afterAll(async () => {
  for (const { storage } of provs) {
    for (const owner of [HOLDER, ALICE]) await storage.deleteAllMemory(owner).catch(() => 0);
    await (storage as unknown as { close?: () => void | Promise<void> }).close?.();
  }
});

const all = { ownerGaii: HOLDER, prefix: 'k_c.' };
const butTwo = { ...all, except: ['k_c.two.'] };
const ownerPrefix = `lo${RUN}-`;
const named = (r: { ownerGaii: string; key: string }) => `${r.ownerGaii === ALICE ? 'alice' : 'holder'}:${r.key}`;

async function onEach(read: (s: Storage) => Promise<unknown>, expected: unknown): Promise<void> {
  for (const { name, storage } of provs) expect(await read(storage), name).toEqual(expected);
}

describe('leaveOutKeys', () => {
  it('leaves the records out of the listing and its total', async () => {
    expect.hasAssertions();
    const list = (leaveOutKeys?: typeof butTwo | typeof all) => async (s: Storage) => {
      const page = await s.listAllMemoryMeta({ ownerPrefix, limit: 50, ...(leaveOutKeys ? { leaveOutKeys } : {}) });
      return { total: page.total, keys: page.items.map(named).sort() };
    };
    await onEach(list(all), { total: 3, keys: ['alice:k_c.one.a', 'holder:kxc.one.a', 'holder:plain'] });
    await onEach(list(butTwo), { total: 4, keys: ['alice:k_c.one.a', 'holder:k_c.two.a', 'holder:kxc.one.a', 'holder:plain'] });
    await onEach(async s => (await list()(s)).total, 6);
  });

  it('leaves them out of the search before its limit', async () => {
    expect.hasAssertions();
    const search = (limit: number, over = {}) => async (s: Storage) =>
      (await s.searchText(WORD, { limit, leaveOutKeys: butTwo, ...over })).map(h => named(h.record)).sort();
    await onEach(search(50), ['alice:k_c.one.a', 'holder:k_c.two.a', 'holder:kxc.one.a', 'holder:plain']);
    await onEach(search(1, { ownerGaiis: [HOLDER], keyPrefix: 'k_c.' }), ['holder:k_c.two.a']);
    await onEach(search(50, { leaveOutKeys: all, keyPrefix: 'k_c.', visibility: 'private' }), ['alice:k_c.one.a']);
  });

  it('leaves them out of the bin and its total', async () => {
    expect.hasAssertions();
    const bin = (leaveOutKeys: typeof all) => async (s: Storage) => {
      const page = await s.listAllDeletedMemory({ ownerPrefix, limit: 50, leaveOutKeys });
      return { total: page.total, keys: page.items.map(named).sort() };
    };
    await onEach(bin(all), { total: 1, keys: ['holder:plain.gone'] });
    await onEach(bin(butTwo), { total: 2, keys: ['holder:k_c.two.gone', 'holder:plain.gone'] });
  });
});
