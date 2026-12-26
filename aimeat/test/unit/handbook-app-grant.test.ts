/**
 * @file test/unit/handbook-app-grant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What GET /v1/agents/me/handbook gives an app the person signed in to, and an ecosystem app
 *   (security review portion 62, F-62af2023d7): the person's rules for agents only with task:read, the
 *   morsel balance only with wallet:read, and the rules the person approved for their own AIs never,
 *   there and on GET /v1/agents/:name/directives. The real routers over the real SQLite store. The usage
 *   cases: the person and their own agent get all three, with no scope asked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/handbook-app-grant.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 62).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const quiet: unknown = new Proxy({}, { get: () => () => quiet });
  return { ...real, logger: quiet };
});

import express, { Router } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { registerAgentHandbook } from '../../src/routes/prompts-agent-handbook.js';
import { agentDirectivesRouter } from '../../src/routes/agent-directives.js';
import { seedSystemPrompts } from '../../src/services/prompts/seeder.js';
import * as store from '../../src/services/learned-rules/internal/store.js';

const WRITTEN = 'Answer in Finnish.';
const LEARNED = 'Never promise a delivery date.';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

type Who = { sub: string; owner: string; roles: string[]; scopes: string[] };
const as = (over: Partial<Who>): Who => ({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [], ...over });
const read = async (path: string, who: Who): Promise<{ status: number; data: any }> => {
  const res = await fetch(`${base}${path}`, { headers: { 'x-auth': JSON.stringify(who) } });
  return { status: res.status, data: (await res.json() as { data?: unknown }).data };
};
const handbook = async (who: Who) => {
  const { status, data } = await read('/v1/agents/me/handbook', who);
  expect(status).toBe(200);
  return { rules: (data.directives.owner_rules as Array<{ description: string }>).map(r => r.description), economics: data.economics as Record<string, unknown>, all: JSON.stringify(data) };
};

beforeAll(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  const ghii = `alice@${config.nodeId}`;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: 'alice', nodeId: config.nodeId, ghii, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, locale: 'en', morselBalance: 4321, createdAt: now, updatedAt: now } as never);
  await storage.creditBalance(ghii, Math.max(0, 4321 - ((await storage.getGHIIByOwner('alice'))?.morselBalance ?? 0)));
  await storage.createAgent({ name: 'claude', owner: 'alice', gaii: `claude#${ghii}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: now, lastSeen: now } as never);
  await storage.upsertOwnerAgentDefaults({ ownerGaii: ghii, rules: [{ id: 'r1', description: WRITTEN, source: 'owner' }], updatedAt: now } as never);
  vi.spyOn(store, 'listRules').mockResolvedValue([{ id: 'l1', state: 'approved', text: LEARNED, confirmed_at: now }] as never);
  await seedSystemPrompts(storage);

  const app = express();
  app.use((req, _res, next) => { req.auth = JSON.parse(String(req.headers['x-auth'])) as never; next(); });
  const router = Router();
  registerAgentHandbook(router, config, storage);
  app.use(router, agentDirectivesRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { vi.restoreAllMocks(); await new Promise<void>(r => server.close(() => r())); });

/** An app grant's token carries its owner's whole identity (routes/app-grants.ts issueAccessToken). */
const app = (scopes: string[]) => as({ sub: `alice@${config.nodeId}`, roles: ['app'], scopes });
const eco = (scopes: string[]) => as({ sub: `eco:drum-news#alice@${config.nodeId}`, roles: ['ecosystem'], scopes });

describe('the handbook of an app gives what its permissions cover', () => {
  it('an app grant with one unrelated permission gets no rules and no balance', async () => {
    const got = await handbook(app(['memory:read']));
    expect(got.rules).toEqual([]);
    expect(got.economics).not.toHaveProperty('current_balance');
    expect(got.all).not.toContain(LEARNED);
    expect(got.all).not.toContain('4321');
  });

  it('task:read gives the rules written for agents and never the learned ones; wallet:read gives the balance', async () => {
    const tasks = await handbook(app(['task:read']));
    expect(tasks.rules).toEqual([WRITTEN]);
    expect(tasks.economics).not.toHaveProperty('current_balance');
    const wallet = await handbook(app(['wallet:read']));
    expect(wallet.rules).toEqual([]);
    expect(wallet.economics.current_balance).toBe(4321);
  });

  it('an ecosystem app gets the balance only with wallet:read, and the written rules as the directives route gives them', async () => {
    const none = await handbook(eco(['memory:read']));
    expect(none.economics).not.toHaveProperty('current_balance');
    expect(none.rules).toEqual([WRITTEN]);
    expect((await handbook(eco(['wallet:read']))).economics.current_balance).toBe(4321);
  });

  it('the directives route gives an app grant with task:read no learned rule either', async () => {
    const { status, data } = await read('/v1/agents/claude/directives', app(['task:read']));
    expect(status).toBe(200);
    const texts = (data.rules as Array<{ description: string }>).map(r => r.description);
    expect(texts).toContain(WRITTEN);
    expect(texts).not.toContain(LEARNED);
  });

  it('usage: the person and their own agent get both kinds of rules and the balance, with no scope', async () => {
    for (const who of [as({}), as({ sub: `claude#alice@${config.nodeId}`, roles: ['agent'] })]) {
      const got = await handbook(who);
      expect(got.rules).toEqual([WRITTEN, LEARNED]);
      expect(got.economics.current_balance).toBe(4321);
      const { data } = await read('/v1/agents/claude/directives', who);
      expect((data.rules as Array<{ description: string }>).map(r => r.description)).toEqual(expect.arrayContaining([WRITTEN, LEARNED]));
    }
  });
});
