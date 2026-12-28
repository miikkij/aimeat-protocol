/**
 * @file test/unit/verified-app-agent-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An account is erased while its e-mail code makes the account's "app" agent (routes/ghii/
 *   web-verify.ts appAgentWithFreshKey). No agent is stored, and no note stays that the agent had the node's
 *   default permissions, so a new account of the same name gets them for its own app agent. The route and the
 *   storage are real; the erasure lands between the read of the account and the note.
 *   Use kept: the code of a standing account makes the agent with the default, once.
 * @usage cd aimeat && pnpm exec vitest run test/unit/verified-app-agent-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash, randomUUID } from 'node:crypto';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage } from '../../src/auth/jwt.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerWebVerifyRoutes } from '../../src/routes/ghii/web-verify.js';
import { PLACE_DEFAULT_KEY, placeAgentScopes } from '../../src/services/agent/place-agent-scopes.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { emailHashOf } from '../../src/services/owner/provisioning.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'aimeat-app-agent-gone-001';
const APP = `app#bob@${NODE}`;
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;

beforeAll(async () => {
  const k = await generateKeyPair();
  await initNodeKeys(k.publicKey, k.privateKey);
}, 60_000);

const register = async (): Promise<void> => {
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'bob', displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: `bob@${NODE}`, username: 'bob', nodeId: NODE, ownerName: 'bob', displayName: 'Bob', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
beforeEach(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  initRevocationStorage(storage, NODE);
  const base = loadConfig({}).config;
  config = { ...base, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'], siteLinks: { ...base.siteLinks, purchasePlan: 'Solo' } } as AimeatConfig;
  await register();
  const app = express();
  app.use(express.json());
  const routes = express.Router();
  registerWebVerifyRoutes(routes, config, storage, undefined, undefined, (_req, _res, next) => next());
  app.use(routes);
  app.use((err: Error & { status?: number; answerCode?: string }, _req: Request, res: Response, _next: NextFunction) => {
    res.status(err.status ?? 500).json({ error: { code: err.answerCode ?? 'INTERNAL', message: err.message } });
  });
  server = await new Promise<http.Server>(r => { const l = app.listen(0, '127.0.0.1', () => r(l)); });
});
afterEach(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); setThisNodeId(null); });

/** Bob types the code his e-mail brought. */
async function proveAddress(): Promise<number> {
  const id = randomUUID();
  await storage.createEmailVerification({
    id, ownerName: 'bob', emailHash: emailHashOf('bob@example.test'), code: createHash('sha256').update('482915').digest('hex'),
    purpose: 'registration', status: 'pending', attempts: 0, expiresAt: new Date(Date.now() + 900_000).toISOString(), createdAt: new Date().toISOString(), verifiedAt: null,
  });
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/ghii/verify-email`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verification_id: id, code: '482915' }),
  });
  await res.text();
  return res.status;
}
const noted = async () => Object.keys(((await storage.getMemory(`system@${NODE}`, PLACE_DEFAULT_KEY))?.value ?? {}) as Record<string, string>);

it('an account erased before its app agent is stored leaves no note of it, and the next account of the name gets the default', async () => {
  const real = storage.getMemory.bind(storage);
  let erased = false;
  // The erasure is done when the approval reads who had the default, before it notes the app agent.
  storage.getMemory = (async (owner: string, key: string) => {
    if (!erased && key === PLACE_DEFAULT_KEY) { erased = true; await eraseOwner(storage, NODE, 'bob', config); }
    return real(owner, key);
  }) as typeof storage.getMemory;
  expect(await proveAddress()).toBe(410);
  storage.getMemory = real;
  expect(erased).toBe(true);
  expect(await storage.getAgent(APP)).toBeNull();
  expect(await noted()).toEqual([]);

  await register();
  expect(await proveAddress()).toBe(200);
  expect((await storage.getAgent(APP))?.defaultScopes).toEqual(expect.arrayContaining(placeAgentScopes(config)!.filter(w => !w.startsWith('memory:'))));
});

it('use kept: a standing account gets its app agent with the default, and what its owner took away stays away', async () => {
  expect(await proveAddress()).toBe(200);
  expect(await noted()).toEqual([APP]);
  await storage.updateAgent(APP, { defaultScopes: ['memory:read'] });
  expect(await proveAddress()).toBe(200);
  expect((await storage.getAgent(APP))?.defaultScopes).toEqual(['memory:read']);
});
