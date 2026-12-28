/**
 * @file test/unit/publish-gate-catalogue-action.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An action in the public catalogue asks the publish gate, over the real routers and SQLite:
 *   POST /v1/actions and POST /v1/catalogue. A caller the node asks the owner about gets a private action
 *   and a request on the owner's list, and the owner's approval puts the action in the catalogue. The
 *   person, an agent with publish:public and a node that does not ask publish at once, as before.
 * @structure asked, on both routes · at once · the owner's answer · a change while it waits
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/publish-gate-catalogue-action.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial. Red on the code before: the action was public without a request.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { actionsRouter } from '../../src/routes/actions.js';
import { catalogueRouter } from '../../src/routes/catalogue.js';
import { registerPublishRequestRoutes } from '../../src/routes/publish-requests.js';
import { clearCache } from '../../src/services/cache.js';
import { offChangeEvent, onChangeEvent } from '../../src/services/event-bus.js';
import { dropCachesForChange } from '../../src/services/process/cache-invalidation.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-a';
const ALICE = `alice@${NODE}`;
const HELPER = `helper#${ALICE}`;

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string; federated?: boolean; homeNode?: string };
const alice: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const helper: Auth = { sub: HELPER, owner: 'alice', roles: ['agent'], scopes: ['work:publish'] };
const trusted: Auth = { ...helper, scopes: ['work:publish', 'publish:public', 'memory:write'] };
const app: Auth = { sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['work:publish'], app: 'alice/shop.html' };
const eco: Auth = { sub: `eco:shop#${ALICE}`, owner: 'alice', roles: ['ecosystem'], scopes: ['work:publish'] };
const bob: Auth = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };

let storage: Storage;
let server: Server;
let base: string;

async function start(publishGate: string): Promise<void> {
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node-a.test', publishGate } as AimeatConfig;
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') req.auth = JSON.parse(as) as never;
    next();
  });
  const requests = express.Router();
  registerPublishRequestRoutes(requests, config, storage);
  web.use(catalogueRouter(config, storage), actionsRouter(config, storage), requests);
  server = await new Promise<Server>(resolve => { const s = web.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// The catalogue's lists are cached, and a change drops them, as the server wires it (process-buffers.ts).
beforeAll(() => { onChangeEvent(dropCachesForChange); });
afterAll(() => { offChangeEvent(dropCachesForChange); });

beforeEach(async () => {
  clearCache();
  storage =new SqliteStorage(':memory:') as unknown as Storage;
  await standingAccount(storage, 'alice');
  await standingAccount(storage, 'bob');
  await start('agents-and-apps');
});
afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  await (storage as unknown as SqliteStorage).close();
});

interface Answer { status: number; code?: string; data: Record<string, unknown> & { id?: string; visibility?: string; publish_request?: { request_id: string; kind: string; status: string } } }
async function call(as: Auth | null, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': JSON.stringify(as) } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = await res.json() as { data?: Answer['data']; error?: { code: string } };
  return { status: res.status, code: parsed.error?.code, data: parsed.data ?? {} };
}
const SHORT = { display_name: 'Summarise', description: 'Summarises text' };
const FULL = { ...SHORT, id: 'summarise', category: 'language', input_schema: {}, output_schema: {} };
const ROUTES = [['POST /v1/catalogue', '/v1/catalogue', SHORT], ['POST /v1/actions', '/v1/actions', FULL]] as const;

/** What nobody signed in gets at the action's address, and whether the public list has it. */
async function seenByAnyone(id: string): Promise<{ status: number; listed: boolean }> {
  const list = (await call(null, 'GET', '/v1/actions')).data.actions as Array<{ id: string }>;
  return { status: (await call(null, 'GET', `/v1/catalogue/${id}`)).status, listed: list.some(a => a.id === id) };
}
const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner');
const answer = (as: Auth, id: string, decision: 'approve' | 'decline') => call(as, 'POST', `/v1/publish-requests/${id}/decision`, { decision });

describe.each(ROUTES)('%s, on a node that asks the owner', (_name, path, body) => {
  it('an agent\'s action is stored private and the owner is asked; approved, anyone sees it', async () => {
    const made = await call(helper, 'POST', path, body);
    expect(made).toMatchObject({ status: 202, data: { visibility: 'private', publish_request: { kind: 'action', status: 'awaiting_owner' } } });
    const id = made.data.id!;
    expect(await seenByAnyone(id)).toEqual({ status: 404, listed: false });
    expect((await call(bob, 'GET', `/v1/actions/${encodeURIComponent(HELPER)}/${id}`)).status).toBe(404);
    // The owner reads what waits, and the agent reads its own.
    expect((await call(alice, 'GET', `/v1/actions/${encodeURIComponent(HELPER)}/${id}`)).data.description).toBe(SHORT.description);
    expect((await waiting()).map(r => [r.kind, r.name, r.requested_by.principal])).toEqual([['action', 'Summarise', HELPER]]);

    expect((await answer(alice, made.data.publish_request!.request_id, 'approve')).status).toBe(200);
    expect(await seenByAnyone(id)).toEqual({ status: 200, listed: true });
  });

  it.each([['an app\'s', app], ['a connected app\'s', eco]])('%s action waits for the owner too', async (_who, as) => {
    const made = await call(as, 'POST', path, body);
    expect([made.status, made.data.visibility]).toEqual([202, 'private']);
    expect(await seenByAnyone(made.data.id!)).toEqual({ status: 404, listed: false });
    expect((await answer(alice, made.data.publish_request!.request_id, 'approve')).status).toBe(200);
    expect((await seenByAnyone(made.data.id!)).status).toBe(200);
  });

  it('a session from another node has nobody here to ask, and stores nothing', async () => {
    const visitor: Auth = { sub: 'mallory@node-b', owner: 'mallory@node-b', roles: ['federated'], scopes: ['work:publish'], federated: true, homeNode: 'node-b' };
    const made = await call(visitor, 'POST', path, body);
    expect(made.status).toBe(403);
    expect(await storage.listActions({ includePrivate: true })).toEqual([]);
  });

  it('the person, and an agent with publish:public, publish at once', async () => {
    for (const as of [alice, trusted]) {
      const made = await call(as, 'POST', path, body);
      expect([made.status, made.data.publish_request]).toEqual([201, undefined]);
      expect((await seenByAnyone(made.data.id!)).status).toBe(200);
    }
    expect(await waiting()).toEqual([]);
  });

  it('on a node that does not ask, an agent publishes at once', async () => {
    await new Promise(resolve => server.close(resolve));
    await start('off');
    const made = await call(helper, 'POST', path, body);
    expect(made.status).toBe(201);
    expect(await seenByAnyone(made.data.id!)).toEqual({ status: 200, listed: true });
  });
});

describe('the owner\'s answer', () => {
  it('declined: the action stays, seen by the account only', async () => {
    const made = await call(helper, 'POST', '/v1/actions', FULL);
    expect((await answer(alice, made.data.publish_request!.request_id, 'decline')).status).toBe(200);
    expect(await seenByAnyone('summarise')).toEqual({ status: 404, listed: false });
    expect((await call(helper, 'GET', `/v1/actions/${encodeURIComponent(HELPER)}/summarise`)).status).toBe(200);
  });

  it('is the owner\'s: the agent that asked cannot approve it', async () => {
    const made = await call(helper, 'POST', '/v1/actions', FULL);
    expect(await answer(trusted, made.data.publish_request!.request_id, 'approve')).toMatchObject({ status: 403, code: 'OWN_REQUEST' });
    expect((await seenByAnyone('summarise')).status).toBe(404);
  });

  it('an action deleted while it waited is not made', async () => {
    const made = await call(helper, 'POST', '/v1/actions', FULL);
    expect((await call(helper, 'DELETE', '/v1/actions/summarise')).status).toBe(200);
    expect(await answer(alice, made.data.publish_request!.request_id, 'approve')).toMatchObject({ status: 409, code: 'OUTDATED' });
  });
});

describe('a change to an action that waits', () => {
  it('asks the owner again about what is there now, under the same request', async () => {
    const made = await call(helper, 'POST', '/v1/actions', FULL);
    const first = (await waiting())[0]!;
    const changed = await call(helper, 'PUT', '/v1/actions/summarise', { description: 'Summarises long text', display_name: 'Summarise more' });
    expect(changed).toMatchObject({ status: 200, data: { publish_request: { request_id: made.data.publish_request!.request_id } } });
    const now = await waiting();
    expect(now).toHaveLength(1);
    expect([now[0]!.name, now[0]!.target.digest === first.target.digest]).toEqual(['Summarise more', false]);
    // Approved, the action the owner was asked about last is the one in the catalogue.
    expect((await answer(alice, first.id, 'approve')).status).toBe(200);
    expect((await call(null, 'GET', '/v1/catalogue/summarise')).data.description).toBe('Summarises long text');
  });

  it('content that came without a new question is not made public', async () => {
    const made = await call(helper, 'POST', '/v1/actions', FULL);
    await storage.updateAction('summarise', HELPER, { description: 'Something else' });
    expect(await answer(alice, made.data.publish_request!.request_id, 'approve')).toMatchObject({ status: 409, code: 'OUTDATED' });
    expect((await seenByAnyone('summarise')).status).toBe(404);
  });

  it('an action nobody asked about is changed as before', async () => {
    await call(alice, 'POST', '/v1/actions', FULL);
    const changed = await call(alice, 'PUT', '/v1/actions/summarise', { description: 'New text' });
    expect([changed.status, changed.data.publish_request]).toEqual([200, undefined]);
    expect(await waiting()).toEqual([]);
  });
});
