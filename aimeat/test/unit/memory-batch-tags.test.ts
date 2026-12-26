/**
 * @file test/unit/memory-batch-tags.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tags of a batch entry have the limit of the single write: a bulk entry over it fails by
 *   itself and the others are stored. An export comes back whole: a record that already has more or longer
 *   tags is restored with them, and one past the restore's own ceiling is stored with the first of them and
 *   an entry in `warnings` (utils/memory-tags.ts, services/db/memory-db-service.ts writeMany).
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-batch-tags.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72/73, 72-4).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { memoryRouter } from '../../src/routes/memory.js';

const N = 'aimeat-tags-test-001';
const ALICE = `alice@${N}`;
const KEY = 'garden.plan';
const many = (n: number): string[] => Array.from({ length: n }, (_, i) => `t${i}`);
let storage: SqliteStorage;
let server: http.Server;
let base: string;
const s = (): Storage => storage as unknown as Storage;

type Answer = {
  created?: number; failed?: Array<{ key: string; reason: string }>; entries?: Array<Record<string, unknown>>;
  warnings?: Array<{ key: string; code: string; message: string }>;
};
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, data: (JSON.parse(text) as { data?: Answer }).data ?? {} };
};
const tagsOf = async (key: string) => (await s().getMemory(ALICE, key))?.tags;
/** A record as an earlier batch stored it. */
const put = async (key: string, tags: string[]) => {
  const at = new Date().toISOString();
  await s().setMemory({ key, ownerGaii: ALICE, value: { kept: true }, visibility: 'private', tags, ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: N } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(memoryRouter(config, s()));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('a bulk write', () => {
  it('fails an entry over the limit of the single write with the limit in the reason, and stores the others', async () => {
    const over = [many(21), ['x'.repeat(65)], ['ok', 5]];
    for (const tags of over) expect((await call('POST', '/v1/memory', { key: 'k.single', value: 1, tags })).status).toBe(400);
    const at = many(19).concat('x'.repeat(64));
    expect((await call('POST', '/v1/memory', { key: 'k.single', value: 1, tags: at })).status).toBe(201);
    const r = await call('POST', '/v1/memory/bulk', { entries: [...over.map((tags, i) => ({ key: `k.over${i}`, value: 1, tags })), { key: 'k.at', value: 1, tags: at }, { key: 'k.none', value: 1 }] });
    expect(r.data.failed, r.text).toHaveLength(3);
    for (const f of r.data.failed!) expect(f.reason).toMatch(/20 tags.*64 characters/);
    expect(r.data.created).toBe(2);
    expect(await tagsOf('k.at')).toEqual(at);
    expect(await tagsOf('k.none')).toEqual([]);
    expect(await s().getMemory(ALICE, 'k.over0')).toBeNull();
  });

  it('use kept: a record that has more tags is written again with the tags it has, and not with other ones', async () => {
    await put(KEY, many(30));
    const same = await call('POST', '/v1/memory/bulk', { entries: [{ key: KEY, value: { n: 2 }, tags: many(30) }] });
    expect(same.data.failed ?? [], same.text).toEqual([]);
    expect(await s().getMemory(ALICE, KEY)).toMatchObject({ value: { n: 2 }, tags: many(30) });
    expect((await call('POST', '/v1/memory/bulk', { entries: [{ key: KEY, value: { n: 3 }, tags: many(31) }] })).data.failed).toHaveLength(1);
    expect(await s().getMemory(ALICE, KEY)).toMatchObject({ value: { n: 2 }, tags: many(30) });
  });
});

describe('the backup of an account', () => {
  const restored = async () => {
    const { entries } = (await call('GET', '/v1/memory/export')).data;
    expect(entries).toHaveLength(1);
    await s().bulkDeleteMemory([{ ownerGaii: ALICE, key: KEY }]);
    const r = await call('POST', '/v1/memory/import', { entries });
    expect(r.data.failed ?? [], r.text).toEqual([]);
    expect(r.data.created).toBe(1);
    return r;
  };

  it('brings back a record with more and longer tags than the limit, with all of them and no warning', async () => {
    const tags = many(40).concat('x'.repeat(150));
    await put(KEY, tags);
    const r = await restored();
    expect(await tagsOf(KEY)).toEqual(tags);
    expect(r.data.warnings).toBeUndefined();
  });

  it('keeps a record past the ceiling of a restore: the first 200 tags are stored, and the answer says how many were left out', async () => {
    await put(KEY, ['x'.repeat(201), ...many(250)]);
    const r = await restored();
    expect(await s().getMemory(ALICE, KEY)).toMatchObject({ value: { kept: true }, tags: many(200) });
    expect(r.data.warnings, r.text).toEqual([{ key: KEY, code: 'TAGS_LEFT_OUT', message: expect.stringMatching(/51 of 251 tags/) }]);
  });
});
