/**
 * @file test/unit/extension-list-lean.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The extension lists that answer without the code read the extensions without their
 *   action scripts (storage listExtensions({ lean: true })): GET /v1/extensions, which answers
 *   anybody with or without a sign-in, the install quota, and the MCP list tool and resource list
 *   (security review portion 27, F-fdfde3c3bf and C5). Each extension may hold up to 32 MB of code, so
 *   a full read on a public route parsed every script of every extension on each request.
 *
 *   The route runs on a real storage behind express; listExtensions is a spy that records the options
 *   of each call. The use kept: the list still answers every extension with its actions' ids and
 *   methods, schedules and declared secrets, and the quota still counts every extension.
 *
 *   FAIL FIRST, 2026-12-17: the three "reads lean" tests were red on the old code (the options were
 *   undefined); the use-kept tests were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-list-lean.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 27, F-fdfde3c3bf and C5).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerExtensionCrudRoutes } from '../../src/routes/extensions/crud.js';
import { extensionInstallRefusal } from '../../src/services/quota/install-quotas.js';
import { registerExtensionsTools } from '../../src/mcp/extensions.js';
import type { CallerContext } from '../../src/services/caller-context.js';

const NODE_ID = 'aimeat-ext-list-lean-test';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let spy: ReturnType<typeof vi.fn>;

function ext(name: string, owner: string): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'lean list', author: owner, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => ({ big: true })' }],
    config: { __schedules: [{ id: 's0', action: 'run', cron: '0 6 * * *' }], __uses_secrets: [{ name: 'API_KEY', hosts: ['api.example.test'], why: 'the weather' }] },
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: owner, installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  await storage.createExtension(ext('alice-weather', 'alice'));
  await storage.createExtension(ext('bob-news', 'bob'));
  const real = storage.listExtensions.bind(storage);
  spy = vi.fn((opts?: Parameters<Storage['listExtensions']>[0]) => real(opts));
  (storage as unknown as { listExtensions: unknown }).listExtensions = spy;

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerExtensionCrudRoutes(router, config, storage);
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

/** The options of every listExtensions call made while `fn` ran. */
async function callsDuring(fn: () => Promise<unknown>): Promise<unknown[]> {
  spy.mockClear();
  await fn();
  return spy.mock.calls.map(c => c[0]);
}

const leanOnly = (opts: unknown[]) => opts.length > 0 && opts.every(o => (o as { lean?: boolean } | undefined)?.lean === true);

describe('GET /v1/extensions without a sign-in', () => {
  it('reads lean: no action script leaves the database for the list', async () => {
    const opts = await callsDuring(() => fetch(`${base}/v1/extensions`));
    expect(leanOnly(opts)).toBe(true);
  });

  it('USE KEPT: every extension with its actions, schedules and declared secrets', async () => {
    const r = await fetch(`${base}/v1/extensions`);
    expect(r.status).toBe(200);
    const body = await r.json() as { data: { extensions: Array<Record<string, any>>; total: number } };
    expect(body.data.total).toBe(2);
    const weather = body.data.extensions.find(e => e.name === 'alice-weather')!;
    expect(weather.actions).toEqual([{ id: 'run', method: 'POST' }]);
    expect(weather.actionCount).toBe(1);
    expect(weather.schedules).toEqual([{ id: 's0', cron: '0 6 * * *', action: 'run' }]);
    expect(weather.installedBy).toBe('alice');
  });
});

describe('the install quota', () => {
  it('reads lean', async () => {
    const opts = await callsDuring(() => extensionInstallRefusal({ storage, config }, 'alice', false));
    expect(leanOnly(opts)).toBe(true);
  });

  it('USE KEPT: counts every extension on the node and the owner\'s own', async () => {
    expect(await extensionInstallRefusal({ storage, config: { ...config, extensionMaxInstalled: 2 } }, 'carol', false))
      .toMatchObject({ status: 409, code: 'LIMIT_EXCEEDED' });
    expect(await extensionInstallRefusal({ storage, config: { ...config, maxExtensionsPerOwner: 1 } }, 'alice', false))
      .toMatchObject({ status: 429, code: 'EXTENSION_LIMIT' });
    expect(await extensionInstallRefusal({ storage, config: { ...config, maxExtensionsPerOwner: 1 } }, 'carol', false)).toBeNull();
  });
});

describe('aimeat_extension_list and the MCP resource list', () => {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>>();
  let resourceList: (() => Promise<{ resources: Array<{ name: string }> }>) | null = null;
  beforeAll(() => {
    const mcp = {
      registerTool: (name: string, _def: unknown, handler: (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>) => { tools.set(name, handler); },
      registerResource: (_name: string, template: { listCallback?: () => Promise<{ resources: Array<{ name: string }> }> }) => {
        resourceList = template.listCallback ?? null;
      },
    };
    const caller = { principal: `claude#alice@${NODE_ID}`, owner: 'alice', kind: 'agent', roles: ['agent'], scopes: [], auth: { sub: `claude#alice@${NODE_ID}`, owner: 'alice', roles: ['agent'], scopes: [] }, operator: async () => false } as unknown as CallerContext;
    registerExtensionsTools(mcp as never, storage, config, () => `claude#alice@${NODE_ID}`, () => {}, () => {}, [], () => caller);
  });

  it('the list tool reads lean', async () => {
    const opts = await callsDuring(() => tools.get('aimeat_extension_list')!({}));
    expect(leanOnly(opts)).toBe(true);
  });

  it('the resource list reads lean', async () => {
    expect(resourceList).not.toBeNull();
    const opts = await callsDuring(() => resourceList!());
    expect(leanOnly(opts)).toBe(true);
  });

  it('USE KEPT: the list tool and the resource list name every active extension with its actions', async () => {
    const listed = JSON.parse((await tools.get('aimeat_extension_list')!({})).content[0]!.text) as Array<{ name: string; actions: Array<{ id: string }> }>;
    expect(listed.map(e => e.name).sort()).toEqual(['alice-weather', 'bob-news']);
    expect(listed[0]!.actions.map(a => a.id)).toEqual(['run']);
    expect((await resourceList!()).resources.map(r => r.name).sort()).toEqual(['alice-weather', 'bob-news']);
  });
});
