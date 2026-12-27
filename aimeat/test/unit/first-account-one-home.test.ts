/**
 * @file test/unit/first-account-one-home.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The first account of a node: who may make it without the setup code, and that every
 *   route writes it through createAccountRows (services/owner/provisioning.ts), so one request makes
 *   the operator, a failure gives the claim back, the welcome bonus is the person's, and the
 *   wizard's token belongs to a session. Routes and storage are real; the storage is SQLite in memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/first-account-one-home.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 45: F-08237601af, F-dad731cc0a,
 *     F-c8ab87e0bc, F-4d5370eb80, F-703ca6199d, coherence C3).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setupRouter } from '../../src/routes/setup.js';
import { registerSetupRegisterRoute } from '../../src/routes/admin/setup-register.js';
import { setupCodeGateFor, requestFromThisMachine } from '../../src/services/node/setup-code.js';
import { plainHttpSignInRefusal } from '../../src/middleware/https-sign-in.js';
import { isOperatorAccount } from '../../src/utils/operator-account.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, verifyJWT } from '../../src/auth/jwt.js';

const N = 'first-node';
const PASSWORD = 'Str0ng-Passw0rd-xyz';
const servers: Server[] = [];

interface Answer { status: number; body: { ok?: boolean; error?: { code?: string } | string; data?: Record<string, unknown> } }
interface Node { url: string; storage: Storage; config: AimeatConfig; post: (path: string, body: unknown, headers?: Record<string, string>) => Promise<Answer> }

async function node(over: Partial<AimeatConfig> = {}, storage: Storage = new SqliteStorage(':memory:') as unknown as Storage): Promise<Node> {
  const config: AimeatConfig = { ...loadConfig().config, nodeId: N, baseUrl: 'http://localhost:40319', setupAllowedIps: [], welcomeBonus: 100, adminSetupOpenAfterFirstOperator: false, ...over };
  const app = express();
  app.use(express.json());
  app.use(setupRouter(config, storage));
  const router = express.Router();
  registerSetupRegisterRoute(router, { config, storage, rateLimiter: (_q, _s, next) => next(), admitAdmin: async () => true });
  app.use(router);
  const s = await new Promise<Server>(r => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  servers.push(s);
  const url = `http://localhost:${(s.address() as AddressInfo).port}`;
  return {
    url, storage, config,
    post: async (path, body, headers = {}) => {
      const r = await fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() as Answer['body'] };
    },
  };
}
const codeOf = (a: Answer) => (typeof a.body.error === 'object' ? a.body.error?.code : a.body.error);
const operators = async (s: Storage) => (await s.listOwners()).filter(isOperatorAccount).map(o => o.name);
const wizard = (username: string, extra: Record<string, unknown> = {}) => ({ owner: { username, password: PASSWORD }, ...extra });

beforeAll(async () => { const kp = await generateKeyPair(); await initNodeKeys(kp.publicKey, kp.privateKey); });
afterAll(async () => { for (const s of servers) await new Promise<void>(r => s.close(() => r())); });

describe('the setup code is waived for the person at the node\'s machine, not for another site\'s page (F-08237601af)', () => {
  const at = (headers: Record<string, string>) => requestFromThisMachine({ socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:40050', ...headers } });

  it('a page of another origin is not this machine', () => {
    expect(at({ origin: 'https://other.example', 'sec-fetch-site': 'cross-site' })).toBe(false);
    expect(at({ origin: 'https://other.example' })).toBe(false);
    expect(at({ origin: 'null', 'sec-fetch-site': 'cross-site' })).toBe(false);
    expect(at({ 'sec-fetch-site': 'cross-site' })).toBe(false);
    // An app page of any node on this machine has its own name under .localhost.
    expect(at({ origin: 'http://some-app.apps.localhost:40050', 'sec-fetch-site': 'same-site' })).toBe(false);
  });

  it('use: the wizard page, curl and a page on this machine\'s loopback address are', () => {
    expect(at({})).toBe(true);
    expect(at({ origin: 'http://localhost:40050', 'sec-fetch-site': 'same-origin' })).toBe(true);
    expect(at({ origin: 'null', 'sec-fetch-site': 'same-origin' })).toBe(true);
    expect(at({ 'sec-fetch-site': 'none' })).toBe(true);
    expect(at({ origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'cross-site' })).toBe(true);
    expect(at({ origin: 'http://[::1]:5173' })).toBe(true);
    expect(at({ host: 'node.localhost:40600', origin: 'http://node.localhost:40600' })).toBe(true);
  });

  it('the setup asks such a page for the code and makes no account; the settings route too', async () => {
    const n = await node();
    const code = setupCodeGateFor(n.config).issue();
    const page = { origin: 'https://other.example' };
    const init = await n.post('/v1/setup/init', wizard('mallory'), page);
    expect([init.status, codeOf(init)]).toEqual([403, 'SETUP_CODE_REQUIRED']);
    const settings = await n.post('/v1/setup/settings', { nodeId: 'other-id' }, page);
    expect([settings.status, codeOf(settings)]).toEqual([403, 'SETUP_CODE_REQUIRED']);
    expect(await n.storage.listOwners()).toHaveLength(0);
    // Use: the code from the start log is enough, wherever the page is.
    expect((await n.post('/v1/setup/init', wizard('alice', { setupCode: code }), page)).status).toBe(201);
    expect(await operators(n.storage)).toEqual(['alice']);
  });

  it('use: a sign-in on the node\'s own machine over plain http is not refused, whatever page it comes from', () => {
    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost:40050', origin: 'https://other.example' } };
    expect(plainHttpSignInRefusal(req as never, { baseUrl: 'https://node.example' })).toBeNull();
  });
});

describe('one request makes the first operator', () => {
  it('two setups at once: one operator, and the other is told the node is configured (F-c8ab87e0bc)', async () => {
    const n = await node();
    const both = await Promise.all([n.post('/v1/setup/init', wizard('alice')), n.post('/v1/setup/init', wizard('bob'))]);
    expect(both.map(a => a.status).sort()).toEqual([201, 403]);
    expect(codeOf(both.find(a => a.status === 403)!)).toBe('ALREADY_CONFIGURED');
    expect(await n.storage.listOwners()).toHaveLength(1);
    expect(await operators(n.storage)).toHaveLength(1);
  });

  it('two registrations with the admin password at once: one operator, and the other is told setup is closed (F-dad731cc0a)', async () => {
    const n = await node();
    const reg = (name: string) => n.post('/v1/admin/setup/register', { name, password: PASSWORD });
    const both = await Promise.all([reg('alice'), reg('bob')]);
    expect(both.map(a => a.status).sort()).toEqual([200, 410]);
    expect(codeOf(both.find(a => a.status === 410)!)).toBe('SETUP_CLOSED');
    expect(await n.storage.listOwners()).toHaveLength(1);
  });

  it('use: with the setting that keeps the registration open, each one is an operator', async () => {
    const n = await node({ adminSetupOpenAfterFirstOperator: true });
    for (const name of ['alice', 'bob']) expect((await n.post('/v1/admin/setup/register', { name, password: PASSWORD })).status).toBe(200);
    expect((await operators(n.storage)).sort()).toEqual(['alice', 'bob']);
  });
});

describe('an error gives the claim back (F-4d5370eb80)', () => {
  for (const [route, body] of [
    ['/v1/admin/setup/register', { name: 'alice', password: PASSWORD }],
    ['/v1/setup/init', wizard('alice')],
  ] as const) {
    it(`${route}: after a storage error the code still works and the settings are not held`, async () => {
      const inner = new SqliteStorage(':memory:') as unknown as Storage;
      let broken = true;
      const storage = new Proxy(inner, {
        get(target, key) {
          const v = Reflect.get(target, key) as unknown;
          if (typeof v !== 'function') return v;
          if (broken && (key === 'getGHIIByOwner' || key === 'createGHII')) return async () => { throw new Error('storage is away'); };
          return (v as (...a: unknown[]) => unknown).bind(target);
        },
      });
      const n = await node({ baseUrl: 'https://node.example' }, storage);
      const gate = setupCodeGateFor(n.config);
      const setupCode = gate.issue();
      expect((await fetch(n.url + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, setupCode }) })).status).toBe(500);
      expect(gate.matches(setupCode)).toBe(true);
      expect(gate.beginRestart()).toBe(true);
      gate.cancelRestart();
      broken = false;
      const again = await n.post(route, { ...body, setupCode });
      expect([200, 201]).toContain(again.status);
      expect(await operators(inner)).toEqual(['alice']);
      expect(gate.matches(setupCode)).toBe(false);
    });
  }
});

describe('the first account starts as every account does (C3)', () => {
  for (const [route, body] of [
    ['/v1/setup/init', wizard('alice')],
    ['/v1/admin/setup/register', { name: 'alice', password: PASSWORD }],
  ] as const) {
    it(`${route}: the welcome bonus is the person's, with one ledger line, and the feed has its first row`, async () => {
      const n = await node();
      expect([200, 201]).toContain((await n.post(route, body)).status);
      const ghii = `alice@${N}`;
      expect((await n.storage.getGHII(ghii))?.morselBalance).toBe(100);
      expect((await n.storage.getTransactions(ghii)).map(t => [t.type, t.amount])).toEqual([['welcome_bonus', 100]]);
      for (const a of await n.storage.getAgentsByOwner('alice')) expect(a.morselBalance).toBe(0);
      await expect.poll(async () => (await n.storage.listAccountEvents({ ownerGhii: ghii, limit: 5 })).map(e => e.kind)).toContain('account_created');
    });
  }
});

describe('the wizard\'s token belongs to a session (F-703ca6199d)', () => {
  it('ending the session ends the token', async () => {
    const n = await node();
    const token = (await n.post('/v1/setup/init', wizard('alice'))).body.data?.token as string;
    const verified = await verifyJWT(token);
    expect(verified?.sessionId).toBeTruthy();
    const sid = verified!.sessionId!;
    expect(await n.storage.listActiveSessions('alice')).toHaveLength(1);
    expect(await n.storage.isSessionRevoked(sid)).toBe(false);
    await n.storage.revokeSession(sid);
    expect(await n.storage.isSessionRevoked(sid)).toBe(true);
  });
});
