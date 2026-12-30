/**
 * @file test/unit/knowledge-links-copied-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The links others wrote to a private knowledge package, read by an account that holds a
 *   record of its own at the same key (services/knowledge/package-links.ts, security review portion 98).
 *   The rows name a key, and the package at a key is its first copy, so a reader who may not read that copy
 *   gets the rows of the sources they may read and no other. A reader of the package itself still sees
 *   that something builds on it.
 *
 *   The real route over a real in-memory SQLite store.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/knowledge-links-copied-key.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { clearCache } from '../../src/services/cache.js';

const N = 'n';
const id = (name: string) => `${name}@${N}`;
const KEY = 'packages/p-1/manifest';
let storage: SqliteStorage;
let server: http.Server;
let base: string;

const manifest = (owner: string, key: string, visibility: MemoryRecord['visibility'], createdAt: string, tags: string[] = [], links: unknown[] = []) => storage.setMemory({
  key, ownerGaii: id(owner), visibility, tags: ['knowledge-package', ...tags], ttlHours: null, version: 1, createdAt, updatedAt: createdAt,
  value: { type: 'knowledge-package', name: key, version: '1.0.0', sharing: { catalog_listed: visibility === 'public', allow_clone: false, toll_morsels: 0 }, entries: [], links },
} as MemoryRecord);
const link = (source: string, by: string, description: string, relation = 'related-to') => storage.createLink(
  { source, target: KEY, relation, description, linked_at: '2026-06-03T00:00:00.000Z', linked_by: id(by) } as never, id(by));

async function links(as: string | null): Promise<{ status: number; rows: Array<Record<string, unknown>> }> {
  const r = await fetch(`${base}/v1/knowledge/p-1/links?direction=both`, { headers: as ? { 'x-test-as': as } : {} });
  const b = await r.json() as { data?: { links?: Array<Record<string, unknown>> } };
  return { status: r.status, rows: b.data?.links ?? [] };
}

beforeEach(async () => {
  clearCache();
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: N, publishGate: 'off' } as AimeatConfig;
  for (const name of ['alice', 'bob', 'mallory']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: '2026-01-01T00:00:00.000Z' });
  const app = express();
  app.use((req, _res, next) => {
    const who = req.headers['x-test-as'];
    if (typeof who === 'string') req.auth = { sub: who, owner: who, roles: ['owner'] } as never;
    next();
  });
  app.use(knowledgeRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // Bob links his private package, a clone of his and a public one of his to alice's private package.
  await manifest('alice', KEY, 'private', '2026-06-01T00:00:00.000Z');
  await manifest('bob', 'packages/b-private/manifest', 'private', '2026-06-02T00:00:00.000Z');
  await manifest('bob', 'packages/b-clone/manifest', 'private', '2026-06-02T00:00:00.000Z', ['cloned'], [{ target: KEY, relation: 'derived-from' }]);
  await manifest('bob', 'packages/b-public/manifest', 'public', '2026-06-02T00:00:00.000Z');
  await link('packages/b-private/manifest', 'bob', 'what bob says of it');
  await link('packages/b-clone/manifest', 'bob', 'cloned for the audit', 'derived-from');
  await link('packages/b-public/manifest', 'bob', 'said in public');
});
afterEach(async () => { await new Promise<void>(r => { server.close(() => r()); }); storage.close(); });

describe('a record of one\'s own at the key of another account\'s private package', () => {
  beforeEach(() => manifest('mallory', KEY, 'private', '2026-06-04T00:00:00.000Z'));

  it('lists only the links whose source the reader may read', async () => {
    const { status, rows } = await links('mallory');
    expect(status).toBe(200);
    expect(rows.map(r => r.description)).toEqual(['said in public']);
  });

  it('keeps the links of the reader\'s own packages', async () => {
    await manifest('mallory', 'packages/m-1/manifest', 'private', '2026-06-04T00:00:00.000Z');
    await link('packages/m-1/manifest', 'mallory', 'my own');
    expect((await links('mallory')).rows.map(r => r.description).sort()).toEqual(['my own', 'said in public']);
  });
});

describe('use kept', () => {
  it('the package\'s own account sees that something builds on it, also when another record is at its key', async () => {
    await manifest('mallory', KEY, 'private', '2026-06-04T00:00:00.000Z');
    const { rows } = await links('alice');
    expect(rows.map(r => r.description).sort()).toEqual(['cloned for the audit', 'said in public', 'what bob says of it']);
    expect(rows.find(r => r.description === 'what bob says of it')).toMatchObject({ source_hidden: true });
  });

  it('so does every reader of a public package, and one who also holds a copy of their own', async () => {
    await manifest('alice', KEY, 'public', '2026-06-01T00:00:00.000Z');
    expect((await links('mallory')).rows).toHaveLength(3);
    await manifest('mallory', KEY, 'private', '2026-06-04T00:00:00.000Z');
    expect((await links('mallory')).rows).toHaveLength(3);
  });
});
