/**
 * @file test/unit/memory-lifetime.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which lifetime a memory record may have, on every write of one (security review portion 78,
 *   C3 and C4), through the routes, the MCP tool and the CLI dispatch on a real SQLite storage:
 *   - DENIAL: a lifetime that would end the record at once is refused on POST, PUT, PATCH, bulk, import
 *     and aimeat_memory_write, the refusal says how to ask for no end, and the old value stays;
 *   - NULL: `ttl_hours: null` makes the record permanent on all of them;
 *   - KEPT: a field left out changes nothing, a lifetime of an hour, a fraction and two years work, and
 *     a backup with such a record is restored.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-lifetime.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, with the fix (security review portion 78).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { registerCoreTools } from '../../src/mcp/core.js';
import { zodShapeFor } from '../../src/tool-catalog/zod-shape.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { CONNECT_CLI_TOOLS } from '../../src/cli/connect/tool-call.js';

const N = 'aimeat-lifetime-test-001';
const ALICE = `alice@${N}`;
const AGENT = `claude#alice@${N}`;
const KEY = 'garden.plan';
const HOUR = 3_600_000;

let storage: SqliteStorage;
let server: http.Server;
let base: string;
type Tool = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;
let write: Tool;
const s = (): Storage => storage as unknown as Storage;
const ttlOf = async (owner = ALICE, key = KEY) => (await s().getMemory(owner, key))?.ttlHours;
const valueOf = async (owner = ALICE, key = KEY) => (await s().getMemory(owner, key))?.value;
const put = (owner: string, ttlHours: number | null, ageHours = 0, value: unknown = { kept: true }) => {
  const at = new Date(Date.now() - ageHours * HOUR).toISOString();
  return s().setMemory({ key: KEY, ownerGaii: owner, value, visibility: 'private', tags: [], ttlHours, version: 1, createdAt: at, updatedAt: at });
};
const send = async (method: string, path: string, body: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, data: (JSON.parse(text) as { data?: { created?: number; updated?: number; failed?: Array<{ key: string; reason: string }> } }).data };
};

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:');
  const config = { ...loadConfig().config, nodeId: N } as AimeatConfig;
  const at = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ username: 'alice', nodeId: N, ghii: ALICE, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] } as never; next(); });
  app.use(memoryRouter(config, s()));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tools = new Map<string, Tool>();
  const mcp = { registerTool: (name: string, ...rest: unknown[]) => { tools.set(name, rest[rest.length - 1] as Tool); }, registerResource: () => undefined, registerPrompt: () => undefined, server: { sendResourceUpdated: async () => undefined } };
  const scopes = ['memory:read', 'memory:write'];
  registerCoreTools(mcp as never, s(), config, () => AGENT, () => undefined, () => undefined, scopes, new Map(), () => agentSessionCaller(AGENT, 'alice', scopes, N, s()));
  write = tools.get('aimeat_memory_write')!;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

describe('a lifetime that ends the record at once is refused, and the old value stays', () => {
  const one = (more: Record<string, unknown>) => ({ entries: [{ key: KEY, value: { kept: false }, ...more }], mode: 'overwrite' });
  for (const ttl_hours of [-1, -0.5]) {
    it(`POST, PUT and PATCH with ${ttl_hours}`, async () => {
      await put(ALICE, null);
      for (const [method, path, body] of [
        ['POST', '/v1/memory', { key: KEY, value: { kept: false }, ttl_hours }],
        ['PUT', `/v1/memory/${KEY}`, { value: { kept: false }, version: 1, ttl_hours }],
        ['PATCH', `/v1/memory/${KEY}`, { patch: { kept: false }, ttl_hours }],
      ] as const) {
        const r = await send(method, path, body);
        expect(r.status, `${method}: ${r.text}`).toBe(400);
        expect(r.text).toContain('ttl_hours');
      }
      expect(await valueOf()).toEqual({ kept: true });
    });

    it(`bulk and import with ${ttl_hours}: that entry fails with the reason, the other lands`, async () => {
      await put(ALICE, null);
      for (const path of ['/v1/memory/bulk', '/v1/memory/import']) {
        const body = one({ ttl_hours });
        body.entries.push({ key: `garden.${path.length}`, value: { kept: true } });
        const r = await send('POST', path, body);
        expect(r.data?.created, r.text).toBe(1);
        expect(r.data?.failed?.[0]).toMatchObject({ key: KEY });
        expect(r.data?.failed?.[0]?.reason).toMatch(/ttl_hours.*null/);
      }
      expect(await valueOf()).toEqual({ kept: true });
    });

    it(`aimeat_memory_write with ${ttl_hours}, as a value and as a patch`, async () => {
      await put(AGENT, null);
      for (const args of [{ value: { kept: false } }, { patch: { kept: false } }]) {
        const r = await write({ key: KEY, ttl_hours, ...args });
        expect(r.isError, r.content[0]!.text).toBe(true);
        expect(r.content[0]!.text).toMatch(/ttl_hours.*null/);
      }
      expect(await valueOf(AGENT)).toEqual({ kept: true });
    });
  }

  it('a lifetime counted from the day the record was made that is over already', async () => {
    await put(AGENT, null, 48);
    const r = await write({ key: KEY, value: { kept: false }, ttl_hours: 24 });
    expect(r.isError, r.content[0]!.text).toBe(true);
    expect(await valueOf(AGENT)).toEqual({ kept: true });
    expect((await write({ key: KEY, value: { kept: 'longer' }, ttl_hours: 72 })).isError).toBeFalsy();
    expect(await valueOf(AGENT)).toEqual({ kept: 'longer' });
  });

  it('PATCH with a lifetime that is no number', async () => {
    await put(ALICE, null);
    expect((await send('PATCH', `/v1/memory/${KEY}`, { patch: { kept: false }, ttl_hours: 'soon' })).status).toBe(400);
    expect(await valueOf()).toEqual({ kept: true });
  });
});

describe('null makes the record permanent', () => {
  it('on create', async () => {
    const r = await send('POST', '/v1/memory', { key: KEY, value: 1, ttl_hours: null });
    expect(r.status, r.text).toBe(201);
    expect(await ttlOf()).toBeNull();
  });

  it('on PUT and PATCH of a record with a lifetime', async () => {
    await put(ALICE, 24);
    expect((await send('PUT', `/v1/memory/${KEY}`, { version: 1, ttl_hours: null })).status).toBe(200);
    expect(await ttlOf()).toBeNull();
    await put(ALICE, 24);
    expect((await send('PATCH', `/v1/memory/${KEY}`, { patch: {}, ttl_hours: null })).status).toBe(200);
    expect(await ttlOf()).toBeNull();
  });

  it('over MCP and through the CLI dispatch, as a value and as a patch', async () => {
    expect(zodShapeFor('aimeat_memory_write').ttl_hours.safeParse(null).success).toBe(true);
    for (const args of [{ value: { a: 1 } }, { patch: { a: 1 } }]) {
      await put(AGENT, 24);
      expect((await write({ key: KEY, ttl_hours: null, ...args })).isError).toBeFalsy();
      expect(await ttlOf(AGENT)).toBeNull();
      const sent: unknown[] = [];
      const call = (_path: string, body: unknown) => { sent.push(body); return Promise.resolve({ ok: true, data: {} }); };
      const tool = CONNECT_CLI_TOOLS.find(t => t.name === 'aimeat_memory_write')!;
      await tool.handler({ client: { post: call, patch: call }, config: { agent: 'a', owner: 'o', node_url: 'http://n' }, agentPath: 'a' } as never, { key: KEY, ttl_hours: null, ...args } as never);
      expect(sent).toEqual([expect.objectContaining({ ttl_hours: null })]);
    }
  });
});

describe('uses that stay', () => {
  it('the field left out keeps the lifetime on PUT and PATCH', async () => {
    await put(ALICE, 24);
    expect((await send('PUT', `/v1/memory/${KEY}`, { value: { n: 2 }, version: 1 })).status).toBe(200);
    expect(await ttlOf()).toBe(24);
    expect((await send('PATCH', `/v1/memory/${KEY}`, { patch: { n: 3 } })).status).toBe(200);
    expect(await ttlOf()).toBe(24);
  });

  it('an hour, a fraction and two years, over REST and MCP', async () => {
    for (const ttl_hours of [1, 0.5, 17_520]) {
      expect((await send('POST', '/v1/memory', { key: `k.${ttl_hours}`, value: 1, ttl_hours })).status).toBe(201);
      expect(await ttlOf(ALICE, `k.${ttl_hours}`)).toBe(ttl_hours);
      expect((await write({ key: `k.${ttl_hours}`, value: 1, ttl_hours })).isError).toBeFalsy();
      expect(await ttlOf(AGENT, `k.${ttl_hours}`)).toBe(ttl_hours);
    }
  });

  it('0 over MCP and in a backup is a record without an end, as storage has always read it', async () => {
    expect((await write({ key: KEY, value: 1, ttl_hours: 0 })).isError).toBeFalsy();
    expect(await valueOf(AGENT)).toBe(1);
    const r = await send('POST', '/v1/memory/import', { entries: [{ key: 'zero', value: 1, ttl_hours: 0 }] });
    expect(r.data?.created, r.text).toBe(1);
  });

  it('a record stored with a longer lifetime than a write may set takes a new value', async () => {
    await put(ALICE, 2_000_000);
    expect((await send('PUT', `/v1/memory/${KEY}`, { value: { n: 2 }, version: 1 })).status).toBe(200);
    expect((await send('PATCH', `/v1/memory/${KEY}`, { patch: { n: 3 } })).status).toBe(200);
    expect(await valueOf()).toEqual({ n: 3 });
  });
});
