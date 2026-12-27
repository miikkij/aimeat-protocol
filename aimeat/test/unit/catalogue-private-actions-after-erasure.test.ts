/**
 * @file test/unit/catalogue-private-actions-after-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An erased account's private actions are gone from the catalogue at once: a person who
 *   registers the released name gets none of them, as GET /v1/actions already answers. A new private action
 *   is in the catalogue at once, and by its id it comes before another account's public action with the same
 *   id. The routes run on a real storage, with the change events wired to the cache as the node wires them.
 * @usage cd aimeat && pnpm exec vitest run test/unit/catalogue-private-actions-after-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (red on the first form of the change, which cached the private rows).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth, optionalAuth } from '../../src/auth/middleware.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { catalogueRouter } from '../../src/routes/catalogue.js';
import { actionsRouter } from '../../src/routes/actions.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { onChangeEvent } from '../../src/services/event-bus.js';
import { dropCachesForChange } from '../../src/services/process/cache-invalidation.js';

const NODE_ID = 'aimeat-catalogue-erasure-test';
const ACTION = 'cortex-recipes-cook';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let sessions = 0;

/** Register the name and sign it in. */
async function register(name: string): Promise<string> {
  const keys = await generateKeyPair();
  const now = Date.now();
  const at = new Date(now).toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles: ['owner'], createdAt: at });
  await storage.createGHII({
    ghii: `${name}@${NODE_ID}`, username: name, nodeId: NODE_ID, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at,
  });
  const sessionId = `sess-${++sessions}`;
  await storage.createSession({ sessionId, gaii: name, owner: name, issuedAt: at, expiresAt: new Date(now + 3_600_000).toISOString() });
  return issueJWT({ sub: name, owner: name, node: NODE_ID, roles: ['owner'] }, 3600, sessionId);
}

const listed = async (path: string, token: string): Promise<string[]> => {
  const r = await fetch(`${base}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  expect(r.status).toBe(200);
  const body = await r.json() as { data: { actions: { id: string }[] } };
  return body.data.actions.map(a => a.id);
};

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as AimeatConfig;
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  onChangeEvent(dropCachesForChange);
  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(optionalAuth());
  app.use(catalogueRouter(config, storage));
  app.use(actionsRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(() => r(null)) : r(null)));
});

const cook = (owner: string, visibility: 'private' | undefined, id = ACTION) => {
  const at = new Date().toISOString();
  return storage.createAction({
    id, providerGaii: `${owner}@${NODE_ID}`, visibility, displayName: 'cook', description: 'A private recipe',
    inputSchema: {}, outputSchema: {}, pricing: { tollMorsels: 0 }, tags: ['cortex'], createdAt: at, updatedAt: at,
  });
};

it('a new private action is in its account\'s catalogue at once, and by id it comes before a stranger\'s public one', async () => {
  const carol = await register('carol');
  const bob = await register('bob');
  await cook('bob', undefined, 'cortex-tea-brew');
  expect(await listed('/v1/catalogue', carol)).toEqual(['cortex-tea-brew']);
  await cook('carol', 'private', 'cortex-tea-brew');
  expect(await listed('/v1/catalogue', carol)).toEqual(['cortex-tea-brew', 'cortex-tea-brew']);
  const provider = async (token?: string) => {
    const r = await fetch(`${base}/v1/catalogue/cortex-tea-brew`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    return ((await r.json()) as { data: { provider_gaii: string } }).data.provider_gaii;
  };
  expect(await provider(carol)).toBe(`carol@${NODE_ID}`);
  expect(await provider(bob)).toBe(`bob@${NODE_ID}`);
  expect(await provider()).toBe(`bob@${NODE_ID}`);
  await storage.deleteAction('cortex-tea-brew', `bob@${NODE_ID}`);
  await storage.deleteAction('cortex-tea-brew', `carol@${NODE_ID}`);
}, 120_000);

it('the next holder of an erased account\'s name gets none of its private actions from the catalogue', async () => {
  const first = await register('alice');
  await cook('alice', 'private');
  expect(await listed('/v1/catalogue', first)).toEqual([ACTION]);

  await eraseOwner(storage, NODE_ID, 'alice', config);
  const second = await register('alice');
  expect(await listed('/v1/actions', second)).toEqual([]);
  expect(await listed('/v1/catalogue', second)).toEqual([]);
  const one = await fetch(`${base}/v1/catalogue/${ACTION}`, { headers: { Authorization: `Bearer ${second}` } });
  expect(one.status).toBe(404);
}, 120_000);
