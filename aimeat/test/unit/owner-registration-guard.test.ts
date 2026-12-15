/**
 * @file test/unit/owner-registration-guard.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/owners, GET /v1/owners/:name@:node/trust and POST /v1/setup/init, driven
 *   through the real routers on in-memory SQLite.
 *   - F-1996b0b73e: POST /v1/owners counts against the registration limiter of its sibling routes
 *     (five a minute per network address by default), and with the email gate on it answers 400
 *     EMAIL_REQUIRED and makes no account, as POST /v1/ghii does for a caller with no address.
 *   - Coherence R1: the account it makes has its owner row, its profile and its welcome bonus.
 *   - F-c95b13dfb8: the trust route answers 404 for a person of another node, and the local account's
 *     trust for this node's name.
 *   - Coherence C5: POST /v1/setup/init refuses a first operator's password the shared rule refuses
 *     ("12345678"), with 400 INVALID_INPUT, and the node still needs its setup. The setup with a strong
 *     password is proven by e2e-setup-and-verification, which writes the node's settings file.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-registration-guard.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-1996b0b73e, F-c95b13dfb8; coherence R1, C5).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { ownersRouter } from '../../src/routes/owners.js';
import { setupRouter } from '../../src/routes/setup.js';

const NODE_ID = 'aimeat-owner-registration-guard';
const servers: http.Server[] = [];
let storage: Storage;

async function serve(config: AimeatConfig, router: express.Router): Promise<string> {
  const app = express();
  app.use(express.json());
  app.use(router);
  const s = http.createServer(app);
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  servers.push(s);
  const at = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  config.baseUrl = at;
  return at;
}

const call = async (url: string, body?: unknown) => {
  const r = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() as { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } };
};

const owner = (name: string) => ({ name, public_key: 'unused-by-the-route', display_name: name });

let limitedBase = '';
let gatedBase = '';
let openBase = '';
let setupBase = '';
let setupStorage: Storage;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  setupStorage = new SqliteStorage(':memory:') as unknown as Storage;
  const loaded = loadConfig().config;
  const make = (extra: Partial<AimeatConfig>) => ({ ...loaded, nodeId: NODE_ID, welcomeBonus: 7, emailConfirmationRequired: false, registrationMode: 'open', ...extra }) as AimeatConfig;
  const limited = make({ registrationRateLimitMax: 5, registrationRateLimitWindowMs: 60_000 });
  const gated = make({ emailConfirmationRequired: true, registrationRateLimitMax: 1000 });
  const open = make({ registrationRateLimitMax: 1000 });
  limitedBase = await serve(limited, ownersRouter(limited, storage));
  gatedBase = await serve(gated, ownersRouter(gated, storage));
  openBase = await serve(open, ownersRouter(open, storage));
  const setupConfig = make({ setupAllowedIps: [] });
  setupBase = await serve(setupConfig, setupRouter(setupConfig, setupStorage));
  // The first account becomes the operator; made here so the ones below are ordinary.
  expect((await call(`${openBase}/v1/owners`, owner('regop'))).status).toBe(201);
});
afterAll(async () => { for (const s of servers) await new Promise<void>(r => s.close(() => r())); });

describe('POST /v1/owners asks what its sibling registration routes ask (F-1996b0b73e)', () => {
  it('a sixth registration in a minute from one address is refused, and makes no account', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await call(`${limitedBase}/v1/owners`, owner(`burst-${i}`))).status);
    expect(statuses.slice(0, 5)).toEqual([201, 201, 201, 201, 201]);
    expect(statuses[5]).toBe(429);
    expect(await storage.getOwner('burst-5')).toBeNull();
  });

  it('with a confirmed email required, it answers EMAIL_REQUIRED and makes no account', async () => {
    const r = await call(`${gatedBase}/v1/owners`, owner('nomail'));
    expect(r.status).toBe(400);
    expect(r.body.error?.code).toBe('EMAIL_REQUIRED');
    expect(await storage.getOwner('nomail')).toBeNull();
  });

  it('use: a registration makes the owner, the profile and the welcome bonus (R1)', async () => {
    const r = await call(`${openBase}/v1/owners`, owner('newcomer'));
    expect(r.status).toBe(201);
    expect(typeof r.body.data?.private_key).toBe('string');
    expect((await storage.getOwner('newcomer'))?.roles).toEqual(['owner']);
    const profile = await storage.getGHII(`newcomer@${NODE_ID}`);
    expect(profile?.ownerName).toBe('newcomer');
    expect(profile?.morselBalance).toBe(7);
    const ledger = await storage.getTransactions(`newcomer@${NODE_ID}`);
    expect(ledger.filter(t => t.type === 'welcome_bonus').map(t => t.amount)).toEqual([7]);
    expect((await call(`${openBase}/v1/owners`, owner('newcomer'))).body.error?.code).toBe('NAME_TAKEN');
  });
});

describe('GET /v1/owners/:name@:node/trust (F-c95b13dfb8)', () => {
  it('a person of another node is not answered with the local namesake', async () => {
    const r = await call(`${openBase}/v1/owners/newcomer@another-node/trust`);
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.body)).not.toContain('trust_score');
  });

  it('use: this node\'s person gets their trust', async () => {
    const r = await call(`${openBase}/v1/owners/newcomer@${NODE_ID}/trust`);
    expect(r.status).toBe(200);
    expect(r.body.data?.owner).toBe('newcomer');
    expect(r.body.data?.node).toBe(NODE_ID);
  });
});

describe('POST /v1/setup/init takes the password rule every route takes (coherence C5)', () => {
  it('a common eight-character password is refused, and the node still needs its setup', async () => {
    for (const weak of ['12345678', 'password1']) {
      const r = await call(`${setupBase}/v1/setup/init`, { locale: 'en', owner: { username: 'firstop', password: weak } });
      expect(r.status).toBe(400);
      expect(r.body.error?.code).toBe('INVALID_INPUT');
    }
    expect(await setupStorage.getOwner('firstop')).toBeNull();
    expect((await call(`${setupBase}/v1/setup/status`)).body.data?.needsSetup).toBe(true);
  });
});
