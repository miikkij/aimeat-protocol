/**
 * @file test/unit/grant-under-bare-app-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Free access given under an app is withdrawn with the app, also when the grant names the app
 *   without `.html`: it was written before the app was published, or before names were resolved. Kept: a
 *   grant under another app stays, one whose name differs only by the extension included.
 * @structure the list and the bulk withdrawal · a member who is removed · kept
 * @usage cd aimeat && pnpm exec vitest run test/unit/grant-under-bare-app-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { exchangeRouter } from '../../src/routes/exchange.js';
import { syncGrantsForMember } from '../../src/services/app/grant-sync.js';
import { issueGrant, readEntitlementForCall } from '../../src/services/metered/entitlements.js';

const NODE = 'grant-node';
const [alice, bob] = [`alice@${NODE}`, `bob@${NODE}`];
let storage: Storage;
let server: http.Server;
let base = '';

const publish = (filename: string) => storage.createApp({
  ownerGaii: alice, ownerName: 'alice', filename, versionNumber: 1,
  manifest: { name: filename, description: 'x', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
  mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: new Date().toISOString(),
} as never);
const give = (appId: string, action = 'run') => issueGrant(storage, {
  consumerGaii: bob, appId, providerGhii: alice, ext: 'paidext', action, unit: 'morsels', listPricePerCall: 5,
  reason: { appId, role: 'member' }, grantedBy: 'alice',
});
const callsFree = async (action = 'run') => !!(await readEntitlementForCall(storage, bob, 'paidext', action))?.grant;
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, data: (await res.json() as { data: { count?: number; revoked?: number } }).data };
};
const remove = (appId: string) => syncGrantsForMember(storage, { providerOwner: 'alice', providerGhii: alice, consumer: bob, appId, role: 'member', offeringIds: [] });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const at = new Date(Date.now() - 60_000).toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: ['*'] } as never; next(); });
  app.use(exchangeRouter({ ...loadConfig().config, nodeId: NODE } as AimeatConfig, storage));
  server = http.createServer(app);
  await new Promise<void>(r => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(r => { server.close(r); }); });

describe('a grant that names its app without .html', () => {
  it('is listed under the app and withdrawn with it, whichever name the provider writes', async () => {
    for (const asked of ['alice/shop', 'alice/shop.html']) {
      await give('alice/shop');
      if (!(await storage.getAppByOwnerName('alice', 'shop.html'))) await publish('shop.html');
      expect(await call('GET', `/v1/exchange/grants?app_id=${encodeURIComponent(asked)}`)).toMatchObject({ status: 200, data: { count: 1 } });
      expect(await call('POST', '/v1/exchange/grants/revoke', { app_id: asked })).toMatchObject({ status: 200, data: { revoked: 1 } });
      expect({ asked, free: await callsFree() }).toEqual({ asked, free: false });
    }
  });

  it('ends when the member is removed from the app', async () => {
    await give('alice/shop');
    await publish('shop.html');
    const out = await remove('alice/shop.html');
    expect(out).toMatchObject({ revoked: ['paidext/run'], remaining: [] });
    expect(await callsFree()).toBe(false);
  });

  it('is withdrawn after the app itself is gone', async () => {
    await give('alice/shop');
    expect(await call('POST', '/v1/exchange/grants/revoke', { app_id: 'alice/shop.html' })).toMatchObject({ data: { revoked: 1 } });
    await give('alice/shop.html', 'other');
    expect(await call('POST', '/v1/exchange/grants/revoke', { app_id: 'alice/shop' })).toMatchObject({ data: { revoked: 1 } });
    expect([await callsFree(), await callsFree('other')]).toEqual([false, false]);
  });
});

describe('kept', () => {
  it('a grant under another app stays, and so does one under an app whose name differs only by the extension', async () => {
    await publish('shop.html');
    await publish('shop');
    await publish('club.html');
    await give('alice/shop', 'twin');
    await give('alice/club', 'club');
    await give('alice/shop.html', 'run');
    expect(await call('POST', '/v1/exchange/grants/revoke', { app_id: 'alice/shop.html' })).toMatchObject({ data: { revoked: 1 } });
    await remove('alice/shop.html');
    expect([await callsFree('run'), await callsFree('twin'), await callsFree('club')]).toEqual([false, true, true]);
    await remove('alice/shop');
    expect([await callsFree('twin'), await callsFree('club')]).toEqual([false, true]);
  });
});
