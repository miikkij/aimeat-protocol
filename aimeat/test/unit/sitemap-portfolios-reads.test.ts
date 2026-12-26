/**
 * @file test/unit/sitemap-portfolios-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description GET /sitemap-portfolios.xml (security review portion 64, F-96b84dd024): it reads no
 *   portfolio page, its work does not grow with the accounts that asked for nothing, a second request
 *   inside the kept time reads nothing, and the addresses it lists are the ones it listed before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sitemap-portfolios-reads.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mountSitemapRoutes } from '../../src/routes/sitemaps.js';
import { clearCache } from '../../src/services/cache.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-sitemap';
let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let http: Server;
let base: string;
let calls: string[] = [];
const now = new Date().toISOString();
const EARLIER = new Date(Date.now() - 3_600_000).toISOString();

async function account(name: string, agents: string[] = []): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now });
  for (const a of agents) {
    await storage.createAgent({ name: a, owner: name, gaii: `${a}#${name}@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  }
}
const settings = (ownerGaii: string, value: object, at = now) =>
  storage.setMemory({ key: 'portfolio.config', ownerGaii, value, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, seoIndexing: 'on' } as unknown as AimeatConfig;
  for (let i = 0; i < 40; i++) await account(`quiet${i}`);
  await account('alice', ['claude']);
  await account('bob');
  await account('carol', ['claude']);
  await account('dave');
  await account('erin', ['claude']);
  const found = { enabled: true, seoIndex: true };
  await settings(`claude#alice@${NODE}`, found);
  await settings(`bob@${NODE}`, { enabled: true });
  // Carol asked not to be found after she had asked to be; the later choice counts.
  await settings(`claude#carol@${NODE}`, { enabled: true, seoIndex: false });
  await settings(`carol@${NODE}`, found, EARLIER);
  await settings(`dave@${NODE}`, { ...found, access: 'signed-in' });
  // Erin switched her page on after it was off; the later choice counts.
  await settings(`claude#erin@${NODE}`, { enabled: false, seoIndex: true }, EARLIER);
  await settings(`erin@${NODE}`, found);
  // The record of a name that has no account here, and of another node's account.
  await settings(`nobody@${NODE}`, found);
  await settings('alice@another-node', found);

  const counted = new Proxy(storage, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => { calls.push(String(prop)); return (value as (...a: unknown[]) => unknown).apply(target, args); };
    },
  });
  const app = express();
  const router = express.Router();
  mountSitemapRoutes(router, config, counted);
  app.use(router);
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}, 60_000);
afterAll(async () => {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await storage.close();
  setThisNodeId(null);
});
beforeEach(() => { clearCache(); calls = []; });

const names = async () => {
  const res = await fetch(`${base}/sitemap-portfolios.xml`);
  expect(res.status).toBe(200);
  return [...(await res.text()).matchAll(/<loc>[^<]*\/v1\/portfolio\/([^<]+)<\/loc>/g)].map(m => m[1]).sort();
};

describe('GET /sitemap-portfolios.xml', () => {
  // The list is kept for a minute in the module, so the first request of this file is the one that reads.
  it('lists the people who asked to be found and nobody else, and reads no page for it', async () => {
    const listed = await Promise.all(Array.from({ length: 10 }, () => names()));
    expect(calls.length).toBeGreaterThan(0);
    for (const l of listed) expect(l).toEqual(['alice', 'erin']);
    expect(calls).not.toContain('getStorageFile');
    // 45 accounts, ten requests at once: what is read does not grow with the accounts.
    expect(calls.length).toBeLessThan(40);
  });

  it('answers the next requests without a read', async () => {
    expect(await names()).toEqual(['alice', 'erin']);
    expect(calls).toEqual([]);
  });
});
