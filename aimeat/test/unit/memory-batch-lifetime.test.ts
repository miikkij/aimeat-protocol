/**
 * @file test/unit/memory-batch-lifetime.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A batch write checks ttl_hours as a single write does, and an account's own backup comes
 *   back whole: a lifetime and a listing's address stored before a limit are restored as they were
 *   (routes/memory/bulk.ts, utils/memory-lifetime.ts, services/exchange/odps-write.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-batch-lifetime.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, a limit is for a new value).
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
import { zodShapeFor } from '../../src/tool-catalog/zod-shape.js';

const N = 'aimeat-lifetime-test-002';
const ALICE = `alice@${N}`;
const KEY = 'garden.plan';
let storage: SqliteStorage;
let server: http.Server;
let base: string;
const s = (): Storage => storage as unknown as Storage;

type Answer = { created?: number; failed?: Array<{ key: string; reason: string }>; entries?: Array<Record<string, unknown>> };
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, text, data: (JSON.parse(text) as { data?: Answer }).data ?? {} };
};
const put = async (key: string, value: unknown, ttlHours: number | null, visibility = 'private') => {
  const at = new Date().toISOString();
  await s().setMemory({ key, ownerGaii: ALICE, value, visibility: visibility as 'private', tags: [], ttlHours, version: 1, createdAt: at, updatedAt: at });
};

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: N } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(memoryRouter(config, s()));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('a lifetime that is no number', () => {
  for (const path of ['/v1/memory/bulk', '/v1/memory/import']) {
    it(`${path}: that entry fails with the words of the single write, and the others are stored`, async () => {
      expect((await call('POST', '/v1/memory', { key: 'k.single', value: 1, ttl_hours: '24' })).status).toBe(400);
      const r = await call('POST', path, { entries: [{ key: 'k.text', value: 1, ttl_hours: '24' }, { key: 'k.none', value: 1, ttl_hours: null }, { key: 'k.day', value: 1, ttl_hours: 24 }], mode: 'overwrite' });
      expect(r.data.failed, r.text).toHaveLength(1);
      expect(r.data.failed![0]).toMatchObject({ key: 'k.text', reason: expect.stringMatching(/ttl_hours is a number.*null/) });
      expect(r.data.created).toBe(2);
      expect(await s().getMemory(ALICE, 'k.text')).toBeNull();
      expect((await s().getMemory(ALICE, 'k.day'))?.ttlHours).toBe(24);
    });
  }
});

describe('the backup of an account', () => {
  const restored = async (key: string) => {
    const backup = (await call('GET', '/v1/memory/export')).data;
    expect(backup.entries).toHaveLength(1);
    await s().bulkDeleteMemory([{ ownerGaii: ALICE, key }]);
    const r = await call('POST', '/v1/memory/import', { entries: backup.entries });
    expect(r.data.failed ?? [], r.text).toEqual([]);
    return s().getMemory(ALICE, key);
  };

  it('brings back a record whose lifetime is over the limit, with that lifetime', async () => {
    await put(KEY, { kept: true }, 1_000_000);
    expect(await restored(KEY)).toMatchObject({ value: { kept: true }, ttlHours: 1_000_000 });
  });

  it('brings back an app\'s tools with an address that is no web address', async () => {
    const tools = { version: 1, tools: [{ name: 'find', description: 'Finds a product.', exchange: true, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, priceMoney: { amount: 1_000_000, currency: 'EUR' }, action_id: 'shop/find', odps: { documentationURL: 'ftp://files.example.com/manual.pdf' } }] };
    await put('apps.shop.html.tools', tools, null);
    expect(await restored('apps.shop.html.tools')).toMatchObject({ value: tools });
    // The same manifest as a new value is refused.
    await s().bulkDeleteMemory([{ ownerGaii: ALICE, key: 'apps.shop.html.tools' }]);
    const r = await call('POST', '/v1/memory/bulk', { entries: [{ key: 'apps.shop.html.tools', value: tools }] });
    expect(r.data.failed?.[0]?.reason, r.text).toMatch(/http/);
  });

  it('a lifetime that would delete the record, or that no database can count, is refused in a backup too', async () => {
    for (const ttl_hours of [-1, 1e300]) {
      const r = await call('POST', '/v1/memory/import', { entries: [{ key: KEY, value: 1, ttl_hours }] });
      expect(r.data.failed, r.text).toHaveLength(1);
      expect(await s().getMemory(ALICE, KEY)).toBeNull();
    }
  });
});

describe('a new lifetime over the limit', () => {
  it('is refused on a single and a bulk write, with the limit', async () => {
    const one = await call('POST', '/v1/memory', { key: KEY, value: 1, ttl_hours: 1_000_000 });
    expect(one.status).toBe(400);
    expect(one.text).toMatch(/876000/);
    expect((await call('POST', '/v1/memory/bulk', { entries: [{ key: KEY, value: 1, ttl_hours: 1_000_000 }] })).data.failed?.[0]?.reason).toMatch(/876000/);
  });

  it('is accepted when it is the one the record has', async () => {
    await put(KEY, { n: 1 }, 2_000_000);
    const same = await call('PUT', `/v1/memory/${KEY}`, { value: { n: 2 }, version: 1, ttl_hours: 2_000_000 });
    expect(same.status, same.text).toBe(200);
    expect((await call('PATCH', `/v1/memory/${KEY}`, { patch: { n: 3 }, ttl_hours: 2_000_000 })).status).toBe(200);
    expect((await call('PUT', `/v1/memory/${KEY}`, { value: { n: 4 }, version: 3, ttl_hours: 3_000_000 })).status).toBe(400);
    expect(await s().getMemory(ALICE, KEY)).toMatchObject({ value: { n: 3 }, ttlHours: 2_000_000 });
    // The tool hands the number to the same check, which reads the stored record.
    expect(zodShapeFor('aimeat_memory_write').ttl_hours!.safeParse(2_000_000).success).toBe(true);
  });
});
