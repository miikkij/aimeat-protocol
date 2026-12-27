/**
 * @file test/unit/extension-action-detached-start.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/ext/:extName/:actionId runs a party's and a visitor's call inside the visitor
 *   limiter's callback, which Express does not await. A throw in that run (here: the storage throws a
 *   409 when the name is read; at first it was the name resolution's own refusal, which no longer
 *   exists) was an unhandled rejection, and the request was never answered (security review portion 27,
 *   F-a3db809c0f). Now the error reaches the node's error handler and the request is answered.
 *
 *   The route runs on a real storage behind express with the node's error handler; the party
 *   credential check is stubbed to admit a person registered to alice's app. The use kept: a party
 *   call that resolves runs and answers its result, and a refusal keeps its status and code.
 *
 *   FAIL FIRST, 2026-12-17: "the request is answered" was red on the old code (the request was still
 *   open after 3 s and was aborted). The use-kept tests were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-action-detached-start.test.ts
 * @version-history
 *   2026-12-25 — The throw comes from the storage: a plain name two accounts hold is no longer refused.
 *   2026-12-17 — Initial (security review portion 27, F-a3db809c0f).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const NODE_ID = 'aimeat-ext-detached-test';
const PARTY = `party:alice/ap-dave@${NODE_ID}`;

vi.mock('../../src/services/app-parties/iam-gate.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  partyBearer: (req: { headers: Record<string, string | undefined> }) => (req.headers.authorization === 'Bearer party-test' ? 'party-test' : null),
  appPartyForExtensionCall: async () => ({
    ok: true,
    ctx: {
      owner: 'alice', ownerGhii: `alice@${NODE_ID}`, appId: 'alice/shop.html', filename: 'shop.html', partyRef: PARTY,
      party: { name: 'dave', displayName: 'Dave' },
    },
  }),
}));
vi.mock('../../src/services/extension-access/members-only.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveGatedAppRef: async () => 'alice/shop.html',
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { requestIdMiddleware } = await import('../../src/middleware/request-id.js');
const { errorHandler } = await import('../../src/middleware/fallback-handlers.js');
const { registerExtensionActionRoutes } = await import('../../src/routes/extensions/actions.js');
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';

let server: http.Server;
let base = '';

function ext(name: string, owner: string, script: string): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'detached start', author: owner, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', public: true, inputSchema: {}, outputSchema: {}, scriptContent: script }],
    config: { app: 'alice/shop.html' }, limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 10 },
    federation: { advertise: false, capabilities: [] }, installedBy: owner, installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord;
}

beforeAll(async () => {
  setThisNodeId(null);
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const ok = 'export default async function() { return { hello: "dave" }; }';
  const getExtension = storage.getExtension.bind(storage);
  vi.spyOn(storage, 'getExtension').mockImplementation(async (name) => {
    if (name === 'alice/weather') throw Object.assign(new Error('weather cannot be read'), { status: 409 });
    return getExtension(name);
  });
  await storage.createExtension(ext('alice/members', 'alice', ok));
  await storage.createExtension(ext('alice/refuser', 'alice', 'export default async function() { throw new Error("CLAIM_CONFLICT: taken"); }'));

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerExtensionActionRoutes(router, config, storage);
  app.use(router);
  app.use(errorHandler(NODE_ID));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

const asParty = (path: string) => fetch(`${base}${path}`, {
  method: 'POST', headers: { Authorization: 'Bearer party-test', 'Content-Type': 'application/json' }, body: '{}',
  signal: AbortSignal.timeout(3000),
}).then(async r => ({ status: r.status, body: await r.json() as { data?: unknown; error?: { code?: string } } }));

describe('a party call whose run throws', () => {
  it('the request is answered by the error handler, not left open', async () => {
    const r = await asParty('/v1/ext/weather/run');
    // The thrown error carries status 409 and its own sentence.
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe('REQUEST_ERROR');
    expect(JSON.stringify(r.body)).toContain('weather cannot be read');
  });
});

describe('USE KEPT', () => {
  it('a party call that resolves runs and answers its result', async () => {
    const r = await asParty('/v1/ext/alice%2Fmembers/run');
    expect(r.status).toBe(200);
    expect(r.body.data).toEqual({ hello: 'dave' });
  }, 30_000);

  it('a refusal the script names keeps its status and code', async () => {
    const r = await asParty('/v1/ext/alice%2Frefuser/run');
    expect(r.status).toBe(409);
    expect(r.body.error?.code).toBe('EXTENSION_REFUSED');
  }, 30_000);
});
