/**
 * @file test/unit/owner-home-agent-list.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who gets the agent list in GET /v1/owner/home (routes/usage.ts): the owner in person and
 *   a caller whose permissions cover agent:read, the word GET /v1/agents asks. A caller with wallet:read
 *   alone gets the figures, an empty list and a note that names the permission.
 * @usage cd aimeat && pnpm exec vitest run test/unit/owner-home-agent-list.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 67, F-3dc25f4f83).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { usageRouter } from '../../src/routes/usage.js';

const NODE = 'node';
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const at = '2026-12-01T10:00:00.000Z';
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';

const CALLERS: Record<string, { sub: string; roles: string[]; scopes: string[] }> = {
  person: { sub: 'alice', roles: ['owner'], scopes: [] },
  'agent with both words': { sub: `scout#alice@${NODE}`, roles: ['agent'], scopes: ['wallet:read', 'agent:read'] },
  'agent with every word': { sub: `scout#alice@${NODE}`, roles: ['agent'], scopes: ['*'] },
  'agent with wallet:read': { sub: `scout#alice@${NODE}`, roles: ['agent'], scopes: ['wallet:read'] },
  'app with wallet:read': { sub: `alice@${NODE}`, roles: ['owner', 'app'], scopes: ['wallet:read'] },
};

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: `alice@${NODE}`, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  for (const name of ['scout', 'writer']) {
    await storage.createAgent({ name, owner: 'alice', gaii: `${name}#alice@${NODE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
  }
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { owner: 'alice', node: NODE, ...CALLERS[String(req.headers['x-as'])] };
    next();
  });
  app.use(usageRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

interface Home { stats: { agents: number }; usage: unknown; agents: Array<{ name: string }>; agents_note?: string }
const home = async (as: string): Promise<Home> => {
  const res = await fetch(`${base}/v1/owner/home`, { headers: { 'x-as': as } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Home }).data;
};

describe('the agent list of the home dashboard', () => {
  it('use kept: the owner in person and a caller with agent:read get the list as it was', async () => {
    const own = await home('person');
    expect(Object.keys(own)).toEqual(['stats', 'usage', 'agents']);
    expect(own.agents.map(a => a.name).sort()).toEqual(['scout', 'writer']);
    for (const as of ['agent with both words', 'agent with every word']) expect(await home(as)).toEqual(own);
  });

  for (const as of ['agent with wallet:read', 'app with wallet:read']) {
    it(`${as}: the figures as before, no agent named, and the permission that opens the list`, async () => {
      const [own, seen] = [await home('person'), await home(as)];
      expect(seen.stats).toEqual(own.stats);
      expect(seen.usage).toEqual(own.usage);
      expect(seen.agents).toEqual([]);
      expect(seen.agents_note).toContain('agent:read');
      expect(JSON.stringify(seen)).not.toContain('writer');
    });
  }
});
