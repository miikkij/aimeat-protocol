/**
 * @file test/unit/msm-registering-account.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who deletes an MSM integration in person (routes/msm.ts): the account that registered it,
 *   and never a later account that got the same name after the first one was deleted. The operator
 *   deletes any of them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/msm-registering-account.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-173ccefef5).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { msmRouter } from '../../src/routes/msm.js';

const config: AimeatConfig = { ...loadConfig({}).config, nodeId: 'node' };
const DAY = 86_400_000;
const daysAgo = (n: number): string => new Date(Date.now() - n * DAY).toISOString();
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  // Carol registered her account before her integration; dave's name was somebody else's when his was registered.
  for (const [name, createdAt, roles] of [['carol', daysAgo(20), ['owner']], ['dave', daysAgo(1), ['owner']], ['erin', daysAgo(30), ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: [...roles], createdAt });
  }
  const app = express();
  app.use((req, _res, next) => {
    const name = String(req.headers['x-as']);
    (req as unknown as { auth: unknown }).auth = { sub: name, owner: name, node: 'node', roles: name === 'erin' ? ['owner', 'operator'] : ['owner'], scopes: ['*'] };
    next();
  });
  app.use(msmRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

const registered = async (name: string, registeredBy: string): Promise<void> => {
  const at = daysAgo(10);
  await storage.createMsm({ name, definition: {}, category: 'weather', authType: 'none', actionsCount: 0, registeredBy, registeredAt: at, updatedAt: at });
};
const remove = async (as: string, name: string) => {
  const res = await fetch(`${base}/v1/msm/${name}`, { method: 'DELETE', headers: { 'x-as': as } });
  return { status: res.status, code: ((await res.json()) as { error?: { code?: string } }).error?.code };
};

describe('deleting an MSM integration', () => {
  it('a later account of the same name is refused, and the integration stays', async () => {
    await registered('weather-dave', 'dave');
    expect(await remove('dave', 'weather-dave')).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(await storage.getMsm('weather-dave')).not.toBeNull();
    // Use kept: the operator removes it.
    expect((await remove('erin', 'weather-dave')).status).toBe(200);
    expect(await storage.getMsm('weather-dave')).toBeNull();
  });

  it('use kept: the account that registered it deletes it, and another account does not', async () => {
    await registered('weather-carol', 'carol');
    expect(await remove('dave', 'weather-carol')).toEqual({ status: 403, code: 'FORBIDDEN' });
    expect(await storage.getMsm('weather-carol')).not.toBeNull();
    expect((await remove('carol', 'weather-carol')).status).toBe(200);
    expect(await storage.getMsm('weather-carol')).toBeNull();
  });
});
