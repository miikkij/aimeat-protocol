/**
 * @file test/unit/knowledge-typed-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A knowledge package's manifest of a wrong form, stored as it is on a real SQLite store: the
 *   operator's list still answers with the other packages and searches them, and the clone, the export and
 *   a new entry of a package answer by its readable lines. A package stored before the manifest had a
 *   schema is still listed, cloned and exported.
 * @usage cd aimeat && pnpm exec vitest run test/unit/knowledge-typed-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-10 and V1-14).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { buildKnowledgeOverview, type KnowledgeFilters } from '../../src/services/knowledge/overview.js';
import { findKnowledgeEntry } from '../../src/services/knowledge/sharing.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { clearCache } from '../../src/services/cache.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { AT, NODE, ghii, memoryRow } from './organism-content-test-kit.js';

const WORDS = '我能吞下玻璃 مرحبا 👩‍👩‍👧 𠜎';
const NO_TEXT = { toString: 1, valueOf: 1 };
const AUTHS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner', 'operator'] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'] },
  carol: { sub: 'carol', owner: 'carol', roles: ['owner'] },
};
const manifest = (over: Record<string, unknown> = {}) => ({
  type: 'knowledge-package', name: `Garden ${WORDS}`, version: '1.0.0', author: 'bob', content_type: 'research', tags: ['soil'], language: 'en',
  maturity: 'published', synthesis: { level: 'original', description: 'x' }, sharing: { catalog_listed: true, allow_clone: true },
  entries: [{ key: 'packages/good/e1', title: 'e1', visibility: 'public' }], ...over,
});
/** Fields of a wrong type, one manifest each. */
const BAD: Array<[string, Record<string, unknown>]> = [
  ['an author that is an object', { author: NO_TEXT }], ['a maturity that is an object', { maturity: NO_TEXT }],
  ['a kind that is an object', { content_type: NO_TEXT }], ['a name that is an object', { name: NO_TEXT }],
  ['tags that are one text', { tags: 'soil' }], ['tags that are objects', { tags: [NO_TEXT, null] }],
  ['entries that are a number', { entries: 5 }], ['nothing at all', { author: null, name: null, tags: null, entries: null, maturity: null, content_type: null, sharing: null }],
];

let s: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base: string;

beforeEach(async () => {
  clearCache();
  setThisNodeId(NODE);
  s = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, publishGate: 'off' };
  for (const name of ['alice', 'bob', 'carol']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: (AUTHS[name] as { roles: string[] }).roles, createdAt: AT } as never);
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = AUTHS[req.headers['x-test-as'] as string] as never; next(); });
  app.use(knowledgeRouter(config, s as unknown as Storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  await new Promise<void>(r => server.close(() => r()));
  s.close();
});

const store = (id: string, value: unknown) =>
  s.setMemory(memoryRow('bob', `packages/${id}/manifest`, value, { tags: ['knowledge-package'], visibility: 'public' }));
const overview = (filters: KnowledgeFilters = {}) => buildKnowledgeOverview(config, s as unknown as Storage, ghii('alice'),
  readerFor({ storage: s as unknown as Storage, config }, AUTHS.alice as never), filters);
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'x-test-as': 'carol', 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as any };
};

describe('the operator\'s list of packages (V1-10)', () => {
  it.each(BAD)('%s: both packages are listed, and a search and each facet answer', async (_n, over) => {
    await store('good', manifest());
    await store('bad', manifest({ name: 'Other', tags: [], ...over }));
    const all = await overview();
    expect(all.packages.map(p => p.package_id).sort()).toEqual(['bad', 'good']);
    for (const p of all.packages) {
      for (const field of ['name', 'author', 'content_type', 'maturity']) expect(['string', 'undefined']).toContain(typeof p[field]);
      expect((p.tags as unknown[]).every(t => typeof t === 'string')).toBe(true);
    }
    expect((await overview({ q: '我能' })).packages.map(p => p.package_id)).toEqual(['good']);
    expect((await overview({ authorKey: 'bob', contentType: 'research' })).packages.map(p => p.package_id)).toContain('good');
  });

  it('a record whose key is no package\'s key is not in the list, whatever it holds', async () => {
    await store('good', manifest());
    await store('a/b', manifest({ author: NO_TEXT }));
    expect((await overview()).packages.map(p => p.package_id)).toEqual(['good']);
  });

  it('kept: a package of an older node with few fields is listed as it is, with its own words', async () => {
    await store('old', { type: 'knowledge-package', name: 'Old', author: 'bob', maturity: 'stable', tags: ['soil', 7], created: '2026-02-01T00:00:00.000Z', entries: [{ key: 'e1' }, { key: 'e2' }] });
    const [p] = (await overview({ q: 'soil' })).packages;
    expect(p).toMatchObject({ name: 'Old', author: 'bob', author_key: 'bob', maturity: 'stable', maturity_declared: false, tags: ['soil'], entries_count: 2, created: '2026-02-01T00:00:00.000Z' });
    expect(p!.content_type).toBeUndefined();
  });
});

describe('the clone and the export of a package (V1-14)', () => {
  it.each([['no list of entries', undefined], ['a number', 5], ['a text', 'e1'], ['lines of other forms', [null, 5, { key: NO_TEXT, visibility: 'public' }, { key: 'x', visibility: NO_TEXT }]]])(
    'entries that are %s: a clone says there is nothing to clone, and the export answers', async (_n, entries) => {
      await store('p1', manifest({ entries }));
      const clone = await call('POST', '/v1/knowledge/p1/clone', {});
      expect([clone.status, clone.body.error?.code]).toEqual([400, 'NOTHING_TO_CLONE']);
      expect((await call('GET', '/v1/knowledge/p1/export')).status).toBe(200);
    });

  it('kept: a good line beside bad ones is cloned and exported', async () => {
    await store('good', manifest({ entries: [null, { key: 'packages/good/e1', title: 'e1', visibility: 'public' }, { visibility: 'public' }] }));
    await s.setMemory(memoryRow('bob', 'packages/good/e1', { t: WORDS }, { visibility: 'public' }));
    expect((await call('GET', '/v1/knowledge/good/export')).body.entry_data).toEqual({ e1: { t: WORDS } });
    const clone = await call('POST', '/v1/knowledge/good/clone', { entries: ['e1'] });
    expect(clone.status).toBe(201);
    expect((await s.getMemory(ghii('carol'), `packages/${clone.body.data.cloned_package_id}/e1`))?.value).toEqual({ t: WORDS });
  });

  it('one entry is found among lines of other forms, by its key and by its short name', () => {
    const line = { key: 'packages/p/e1', visibility: 'private' };
    for (const key of ['packages/p/e1', 'e1']) expect(findKnowledgeEntry({ entries: [null, 5, { key: 5 }, line] } as never, key)).toBe(line);
    expect(findKnowledgeEntry({ entries: 5 } as never, 'e1')).toBeUndefined();
  });
});
