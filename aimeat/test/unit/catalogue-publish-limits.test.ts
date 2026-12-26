/**
 * @file test/unit/catalogue-publish-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/catalogue makes the same public action as POST /v1/actions, over the real routers
 *   and SQLite: it takes the same number of actions per provider, the same trust score for an action with
 *   pacing and the same text lengths, and everything it took below those limits it takes as before. The
 *   catalogue's public hash counts the agents and boards the public directory lists, and no others.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/catalogue-publish-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 63, F-3d9ecfd8c4 and F-42266da722). Red on the
 *     code before: no limit was asked, and the hash changed with a private board and an unlisted agent.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { catalogueRouter } from '../../src/routes/catalogue.js';
import { actionsRouter } from '../../src/routes/actions.js';

const NODE = 'aimeat-unit-catpub-001';
const config = { ...loadConfig().config, nodeId: NODE, maxActionsPerAgent: 3, minTrustForPaidActions: 10 } as AimeatConfig;
const PUBLIC = { actions: 1, agents: 1, boards: 1 };

/** A node of its own over one storage, with the two routers. */
async function node(over: Partial<AimeatConfig> = {}): Promise<{ storage: Storage; server: Server; base: string }> {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: '2026-12-05T10:00:00.000Z' } as never);
  }
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') req.auth = { sub: as, owner: as, roles: ['owner'], scopes: ['*'] } as never;
    next();
  });
  app.use(catalogueRouter({ ...config, ...over }, storage), actionsRouter({ ...config, ...over }, storage));
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { storage, server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let main: Awaited<ReturnType<typeof node>>;
let strict: Awaited<ReturnType<typeof node>>;
beforeAll(async () => { main = await node(); strict = await node({ minTrustForPaidActions: 99 }); });
afterAll(async () => { for (const n of [main, strict]) await new Promise(resolve => n.server.close(resolve)); });

interface Answer { status: number; code?: string; message?: string; data?: Record<string, unknown> }
async function publish(n: typeof main, as: string, body: unknown, path = '/v1/catalogue'): Promise<Answer> {
  const res = await fetch(`${n.base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-as': as }, body: JSON.stringify(body) });
  const parsed = await res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string } };
  return { status: res.status, code: parsed.error?.code, message: parsed.error?.message, data: parsed.data };
}
const OK = { display_name: 'Summarise', description: 'Summarises text', category: 'text' };
const ACTION = { display_name: 'Summarise', description: 'Summarises text', category: 'language', input_schema: {}, output_schema: {} };

describe('publishing to the catalogue', () => {
  it('takes as many actions per provider as POST /v1/actions, counted together, and says the limit', async () => {
    expect((await publish(main, 'alice', { ...ACTION, id: 'one-a' }, '/v1/actions')).status).toBe(201);
    expect((await publish(main, 'alice', OK)).status).toBe(201);
    expect((await publish(main, 'alice', OK)).status).toBe(201);
    const over = await publish(main, 'alice', OK);
    expect(over).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED' });
    expect(over.message).toContain('Maximum 3 actions per agent');
    // The other route gives the same refusal, and another person's publishing goes on.
    expect(await publish(main, 'alice', { ...ACTION, id: 'two-a' }, '/v1/actions')).toMatchObject({ status: 413, code: 'QUOTA_EXCEEDED', message: over.message });
    expect((await publish(main, 'bob', OK)).status).toBe(201);
    expect((await main.storage.listActionsByProvider(`alice@${NODE}`)).length).toBe(3);
  });

  it('asks the trust score only for an action with pacing', async () => {
    const paced = await publish(strict, 'alice', { ...OK, toll_morsels: 5 });
    expect(paced).toMatchObject({ status: 403, code: 'TRUST_TOO_LOW' });
    expect(await publish(strict, 'alice', { ...ACTION, id: 'paced-a', pricing: { toll_morsels: 5 } }, '/v1/actions')).toMatchObject({ status: 403, code: 'TRUST_TOO_LOW', message: paced.message });
    expect((await publish(strict, 'alice', { ...OK, toll_morsels: 0 })).status).toBe(201);
  });

  it('refuses a field of the wrong type or over the length of POST /v1/actions', async () => {
    for (const bad of [
      { display_name: 'x'.repeat(257) }, { display_name: { a: 1 } }, { description: 'x'.repeat(10_001) }, { description: ['x'] },
      { category: 'x'.repeat(65) }, { category: { a: 1 } }, { unit: { a: 1 } }, { unit: 'x'.repeat(201) },
      { webhook_url: 'not an address' }, { webhook_url: 7 },
    ]) {
      const { status, code } = await publish(main, 'carol', { ...OK, ...bad });
      expect({ field: Object.keys(bad)[0], status, code }).toEqual({ field: Object.keys(bad)[0], status: 400, code: 'INVALID_INPUT' });
    }
    expect(await main.storage.listActionsByProvider(`carol@${NODE}`)).toEqual([]);
  });

  it('takes the bodies it took: no category, an empty or null optional field, an amount as text', async () => {
    const plain = await publish(main, 'carol', { display_name: 'A', description: 'B' });
    expect(plain).toMatchObject({ status: 201, data: { category: 'general' } });
    expect((await publish(main, 'carol', { ...OK, category: '', webhook_url: '', unit: '', toll_morsels: '' })).status).toBe(201);
    expect((await publish(main, 'carol', { ...OK, category: null, webhook_url: null, unit: null, toll_morsels: '3' })).status).toBe(201);
    expect((await publish(main, 'dave', { ...OK, unit: 'tokens', webhook_url: 'https://hooks.example.com/a' })).status).toBe(201);
    expect(await publish(main, 'dave', { description: 'no name' })).toMatchObject({ status: 400, message: 'display_name and description are required' });
  });
});

describe('the public hash of the catalogue', () => {
  it('counts the listed agents and the public boards, as the two public lists do', async () => {
    const n = await node();
    const at = '2026-12-05T10:00:00.000Z';
    const agent = (name: string, tags: string[]) => n.storage.createAgent({
      gaii: `${name}#alice@${NODE}`, name, owner: 'alice', node: NODE, publicKey: `pk-${name}`, capabilities: [], scopes: [], roles: ['agent'],
      tags, trustScore: 27, morselBalance: 0, createdAt: at, lastSeen: at,
    } as never);
    const board = (id: string, visibility: string) => n.storage.createBoard({
      id, name: id, description: '', visibility, writePolicy: 'open', allowedGaiis: [], ownerGaii: `alice@${NODE}`, subscribers: [], postCount: 0, createdAt: at, updatedAt: at,
    } as never);
    await agent('helper', []); await agent('secretary', ['unlisted']);
    await board('open', 'public'); await board('closed', 'private');
    await publish(n, 'bob', OK);
    const read = async (path: string) => (await (await fetch(`${n.base}${path}`)).json() as { data: Record<string, unknown> }).data;
    // The two lists beside it, for the same reader.
    expect((await read('/v1/catalogue/agents')).total).toBe(1);
    expect((await read('/v1/catalogue/hash')).counts).toEqual(PUBLIC);
    await new Promise(resolve => n.server.close(resolve));
  });
});
