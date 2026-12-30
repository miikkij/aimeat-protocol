/**
 * @file test/unit/publish-gate-intake-form.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A public form of a workspace and the publish gate, over the real routers and SQLite. On a
 *   node that asks the owner, a caller without publish:public gets its new form stored closed and a
 *   request on the owner's list, whichever way it writes the form: the define call, a memory write of the
 *   form's record, or a workspace import. The person, an agent with publish:public and a node that does
 *   not ask open the form at once. The exposure report lists the open forms of the person's account.
 * @structure asked · at once · the owner's answer · a change while it waits · the other ways to write a
 *   form · the share as a plain record · the exposure report
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/publish-gate-intake-form.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial. Red on the code before: the form was open without a request.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { exposureRouter } from '../../src/routes/exposure.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { registerPublishRequestRoutes } from '../../src/routes/publish-requests.js';
import { clearCache } from '../../src/services/cache.js';
import { shareOpensMore } from '../../src/services/memory/internal/public-meta-ask.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE = 'node-a';
const ALICE = `alice@${NODE}`;
const HELPER = `helper#${ALICE}`;
const ORG = 'org-forms';
const WS = 'ws-forms';
const FORMS = '/v1/intake/forms';
const formKey = (id: string, ws = WS) => `organism.${ORG}.w.${ws}.meta.intake.${id}`;

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string };
const SCOPES = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete'];
const alice: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const bob: Auth = { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] };
const helper: Auth = { sub: HELPER, owner: 'alice', roles: ['agent'], scopes: SCOPES };
const trusted: Auth = { ...helper, scopes: [...SCOPES, 'publish:public'] };
const app: Auth = { sub: ALICE, owner: 'alice', roles: ['app'], scopes: SCOPES, app: 'alice/shop.html' };

let storage: Storage;
let server: Server;
let base: string;

async function start(publishGate: string): Promise<void> {
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node-a.test', publishGate } as AimeatConfig;
  const web = express();
  web.use(express.json({ limit: '5mb' }));
  web.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') req.auth = JSON.parse(as) as never;
    next();
  });
  const requests = express.Router();
  registerPublishRequestRoutes(requests, config, storage);
  web.use(organismsRouter(config, storage), memoryRouter(config, storage), exposureRouter(config, storage), requests);
  server = await new Promise<Server>(resolve => { const s = web.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const restart = async (publishGate: string): Promise<void> => {
  await new Promise(resolve => server.close(resolve));
  await start(publishGate);
};

beforeEach(async () => {
  clearCache();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await standingAccount(storage, name);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  }
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: HELPER, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
  await storage.createOrganism({
    id: ORG, name: 'Garden', description: '', type: 'project', interests: [], creatorGhii: 'alice', admins: ['bob'], members: ['alice', 'bob'], agentGaiis: [], boardId: 'b', joinPolicy: 'approval_required',
    maxMembers: 50, visibility: 'private', moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${ORG}`, createdAt: now, updatedAt: now,
  } as unknown as OrganismRecord);
  for (const [ghii, role] of [['alice', 'creator'], ['bob', 'admin']]) {
    await storage.createMembership({ id: randomUUID(), organismId: ORG, ghii, role, status: 'active', joinedAt: now } as never);
  }
  const put = (key: string, value: unknown) => storage.setMemory({ key, ownerGaii: ALICE, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
  await put(`organism.${ORG}.meta.workspaces`, { workspaces: [{ id: WS, name: 'Wishes', createdBy: 'alice', createdAt: now }] });
  await put(`organism.${ORG}.w.${WS}.meta.manifest`, { manifestVersion: '1', name: 'Wishes', kind: 'project', objectTypes: [{ name: 'wish', namespace: 'wish', mode: 'records', backing: 'memory', writeRole: 'member' }] });
  await start('agents-and-apps');
});
afterEach(async () => {
  await new Promise(resolve => server.close(resolve));
  await (storage as unknown as SqliteStorage).close();
});

interface Answer {
  status: number; code?: string;
  data: Record<string, unknown> & { enabled?: boolean; publish_request?: { request_id: string; kind: string; status: string } };
}
async function call(as: Auth | null, method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': JSON.stringify(as) } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const parsed = await res.json() as { data?: Answer['data']; error?: { code: string } };
  return { status: res.status, code: parsed.error?.code, data: parsed.data ?? {} };
}
const define = (as: Auth, formId: string, more: Record<string, unknown> = {}) => call(as, 'POST', FORMS,
  { organism_id: ORG, ws: WS, namespace: 'wish', form_id: formId, allowed_fields: ['name'], title: 'Leave a wish', ...more });
/** What a visitor gets at the form's address. */
const visitor = async (formId: string, ws = WS) => { const r = await call(null, 'GET', `/v1/intake/${ORG}/${ws}/${formId}`); return { status: r.status, title: r.data.title }; };
const waiting = async () => (await listPublishRequests(storage, ALICE)).filter(r => r.state === 'awaiting_owner');
const answer = (as: Auth, id: string, decision: 'approve' | 'decline') => call(as, 'POST', `/v1/publish-requests/${id}/decision`, { decision });
const OPEN = { status: 200, title: 'Leave a wish' };
const CLOSED = { status: 404, title: undefined };

describe('a new form, on a node that asks the owner', () => {
  it.each([['an agent\'s', helper, HELPER], ['an app\'s', app, `eco:shop-html#${ALICE}`]])('%s form is stored closed and the owner is asked; approved, anyone opens it', async (_who, as, principal) => {
    const made = await define(as, 'wish');
    expect(made).toMatchObject({ status: 202, data: { enabled: false, publish_request: { kind: 'intake-form', status: 'awaiting_owner' } } });
    expect(await visitor('wish')).toEqual(CLOSED);
    expect((await waiting()).map(r => [r.kind, r.name, r.requested_by.principal])).toEqual([['intake-form', 'Leave a wish', principal]]);
    expect((await answer(alice, made.data.publish_request!.request_id, 'approve')).status).toBe(200);
    expect(await visitor('wish')).toEqual(OPEN);
  });

  it('the person, and an agent with publish:public, open it at once, and nothing is asked', async () => {
    for (const [as, id] of [[alice, 'by-alice'], [trusted, 'by-agent']] as const) {
      expect(await define(as, id)).toMatchObject({ status: 200, data: { enabled: true } });
      expect(await visitor(id)).toEqual(OPEN);
    }
    expect(await waiting()).toEqual([]);
  });

  it('on a node that does not ask, an agent opens it at once', async () => {
    await restart('off');
    expect(await define(helper, 'wish')).toMatchObject({ status: 200, data: { enabled: true } });
    expect(await visitor('wish')).toEqual(OPEN);
    expect(await waiting()).toEqual([]);
  });

  it('a form the agent stores closed on purpose asks nothing', async () => {
    expect(await define(helper, 'later', { enabled: false })).toMatchObject({ status: 200, data: { enabled: false } });
    expect(await waiting()).toEqual([]);
  });
});

describe('the owner\'s answer', () => {
  it('declined: the form stays closed, and the agent may still change it', async () => {
    const made = await define(helper, 'wish');
    expect((await answer(alice, made.data.publish_request!.request_id, 'decline')).status).toBe(200);
    expect(await visitor('wish')).toEqual(CLOSED);
    expect((await define(helper, 'wish', { enabled: false, title: 'Another' })).status).toBe(200);
  });

  it('a form that was deleted while it waited is not opened, and its request is settled', async () => {
    const made = await define(helper, 'wish');
    expect((await call(helper, 'DELETE', `${FORMS}?organism_id=${ORG}&ws=${WS}&form_id=wish`)).status).toBe(200);
    expect(await waiting()).toEqual([]);
    expect((await answer(alice, made.data.publish_request!.request_id, 'approve')).status).toBeGreaterThanOrEqual(400);
    expect(await visitor('wish')).toEqual(CLOSED);
  });

  it('content that came without a new question is not opened', async () => {
    const made = await define(helper, 'wish');
    const { items } = await storage.listAllMemory({ prefix: formKey('wish'), limit: 5 });
    await storage.setMemory({ ...items[0]!, value: { ...(items[0]!.value as object), title: 'Something else' } });
    expect(await answer(alice, made.data.publish_request!.request_id, 'approve')).toMatchObject({ status: 409, code: 'OUTDATED' });
    expect(await visitor('wish')).toEqual(CLOSED);
  });
});

describe('a form of the account defined again', () => {
  it('while it waits: one request, about the content it has now', async () => {
    const first = (await define(helper, 'wish')).data.publish_request!.request_id;
    const again = await define(helper, 'wish', { title: 'A new title' });
    expect(again).toMatchObject({ status: 202, data: { publish_request: { request_id: first } } });
    expect((await waiting()).map(r => [r.id, r.name])).toEqual([[first, 'A new title']]);
    expect((await answer(alice, first, 'approve')).status).toBe(200);
    expect(await visitor('wish')).toEqual({ status: 200, title: 'A new title' });
  });

  it('by the person while it waits: open at once, and nothing is left to answer', async () => {
    await define(helper, 'wish');
    expect(await define(alice, 'wish', { title: 'By alice' })).toMatchObject({ status: 200, data: { enabled: true } });
    expect(await visitor('wish')).toEqual({ status: 200, title: 'By alice' });
    expect(await waiting()).toEqual([]);
  });

  it('an open form takes a change of the person\'s agent or app with nothing asked', async () => {
    await define(alice, 'wish');
    for (const [as, title] of [[helper, 'By the agent'], [app, 'By the app']] as const) {
      expect(await define(as, 'wish', { title })).toMatchObject({ status: 200, data: { enabled: true } });
      expect(await visitor('wish')).toEqual({ status: 200, title });
    }
    expect(await waiting()).toEqual([]);
  });

  it('another account\'s manager does not take it', async () => {
    await define(helper, 'wish', { enabled: false });
    expect(await define(bob, 'wish')).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(await visitor('wish')).toEqual(CLOSED);
  });
});

describe('the form\'s record written another way', () => {
  /** The value of an open form, as the node stores one. */
  async function openValue(): Promise<Record<string, unknown>> {
    await define(alice, 'model');
    const { items } = await storage.listAllMemory({ prefix: formKey('model'), limit: 5 });
    return items[0]!.value as Record<string, unknown>;
  }

  it('a memory write stores it closed and asks the owner', async () => {
    const value = { ...await openValue(), formId: 'raw', ownerGhii: HELPER };
    const wrote = await call(helper, 'POST', '/v1/memory', { key: formKey('raw'), value });
    expect(wrote).toMatchObject({ status: 202, data: { publish_request: { kind: 'intake-form' } } });
    expect(await visitor('raw')).toEqual(CLOSED);
    expect((await answer(alice, wrote.data.publish_request!.request_id, 'approve')).status).toBe(200);
    expect((await visitor('raw')).status).toBe(200);
  });

  it('a memory patch of a closed form does not open it', async () => {
    await define(helper, 'wish', { enabled: false });
    const patched = await call(helper, 'PATCH', `/v1/memory/${encodeURIComponent(formKey('wish'))}`, { patch: { enabled: true } });
    expect(patched.status).toBe(202);
    expect(await visitor('wish')).toEqual(CLOSED);
    expect(await waiting()).toHaveLength(1);
  });

  it('the person\'s own memory write, and one by an agent with publish:public, open it as before', async () => {
    const value = { ...await openValue(), formId: 'raw' };
    expect((await call(trusted, 'POST', '/v1/memory', { key: formKey('raw'), value: { ...value, ownerGhii: HELPER } })).status).toBeLessThan(202);
    expect((await visitor('raw')).status).toBe(200);
    expect(await waiting()).toEqual([]);
  });

  it('an open form taken back from the bin stays there for an agent the owner is asked about, and comes back for the person', async () => {
    await define(alice, 'wish');
    const path = `/v1/memory/${encodeURIComponent(formKey('wish'))}`;
    expect((await call(alice, 'DELETE', path)).status).toBe(200);
    expect((await call(helper, 'POST', `${path}/restore?owner_scope=true`)).status).toBeGreaterThanOrEqual(400);
    expect(await visitor('wish')).toEqual(CLOSED);
    expect((await call(alice, 'POST', `${path}/restore`)).status).toBe(200);
    expect(await visitor('wish')).toEqual(OPEN);
  });

  it('a workspace import stores its open forms closed and asks; the person\'s import opens them', async () => {
    await define(alice, 'wish');
    const zip = (await call(alice, 'GET', `/v1/organisms/${ORG}/workspace/export?ws=${WS}&format=base64`)).data.zip_base64;
    const imported = async (as: Auth) => {
      const r = await call(as, 'POST', `/v1/organisms/${ORG}/workspace/import`, { zip_base64: zip });
      expect(r.status).toBe(201);
      return { ws: String(r.data.ws), clamped: (r.data.clamped ?? []) as Array<{ reason: string }> };
    };
    const byAgent = await imported(helper);
    expect(byAgent.clamped.map(c => c.reason)).toContain('needs_the_owner');
    expect(await visitor('wish', byAgent.ws)).toEqual(CLOSED);
    const [request] = await waiting();
    expect((await answer(alice, request!.id, 'approve')).status).toBe(200);
    expect(await visitor('wish', byAgent.ws)).toEqual(OPEN);
    expect(await visitor('wish', (await imported(alice)).ws)).toEqual(OPEN);
    expect(await waiting()).toEqual([]);
  });
});

describe('the share written as a plain record', () => {
  const shareKey = `organism.${ORG}.w.${WS}.meta.share`;
  it('that opens the workspace is refused for an agent the owner is asked about, and names the tool that asks', async () => {
    const wrote = await call(helper, 'POST', '/v1/memory', { key: shareKey, value: { public: true, access: 'open' } });
    expect(wrote).toMatchObject({ status: 403, code: 'PUBLISH_NOT_ALLOWED' });
    expect((await storage.listAllMemory({ prefix: shareKey, limit: 5 })).items).toEqual([]);
  });

  it('that opens nothing to anyone is written as before', async () => {
    expect((await call(helper, 'POST', '/v1/memory', { key: shareKey, value: { public: true, access: 'account' } })).status).toBeLessThan(202);
    expect((await storage.listAllMemory({ prefix: shareKey, limit: 5 })).items).toHaveLength(1);
  });
});

describe('shareOpensMore', () => {
  const page = { access: 'open', docs: { 'doc/a': true } };
  it.each([
    ['a share where there was none', undefined, { public: true }, true],
    ['nothing switched on', undefined, { access: 'open' }, false],
    ['the same share', page, page, false],
    ['one page more', page, { access: 'open', docs: { 'doc/a': true, 'doc/b': true } }, true],
    ['a page switched off', page, { access: 'open', docs: { 'doc/a': false } }, false],
    ['signed-in to open', { ...page, access: 'account' }, page, true],
    ['open to signed-in', page, { ...page, access: 'account' }, false],
    ['a later end date', { ...page, until: { 'doc/a': '2027-01-01' } }, { ...page, until: { 'doc/a': '2027-02-01' } }, true],
    ['an end date taken away', { ...page, until: { 'doc/a': '2027-01-01' } }, page, true],
    ['an earlier end date', { ...page, until: { 'doc/a': '2027-02-01' } }, { ...page, until: { 'doc/a': '2027-01-01' } }, false],
    ['a page\'s own off taken away', { public: true, docs: { 'doc/a': false } }, { public: true }, true],
    ['a page\'s own off taken away under a space that is off', { public: true, spaces: { doc: false }, docs: { 'doc/a': false } }, { public: true, spaces: { doc: false } }, false],
    ['a page\'s own share taken away beside another page', { access: 'open', docs: { 'doc/a': true, 'doc/b': true }, until: { 'doc/b': '2027-01-01' } }, page, false],
    ['a page\'s own end taken away with its switch', { public: true, docs: { 'doc/a': true }, until: { 'doc/a': '2027-01-01' } }, { public: true }, true],
    ['an end date replaced by a word that is no date', { ...page, until: { 'doc/a': '2027-01-01' } }, { ...page, until: { 'doc/a': 'never' } }, true],
  ])('%s', (_name, before, after, opens) => {
    expect(shareOpensMore(before, after)).toBe(opens);
  });
});

describe('the exposure report', () => {
  const formsOf = async (as: Auth) => ((await call(as, 'GET', '/v1/exposure/mine')).data.items as Array<{ kind: string; id: string; level: string; url: string; close: { code: string } }>)
    .filter(i => i.kind === 'intake_form');
  it('lists the open forms of the person and of their agents, and not a closed one or another account\'s', async () => {
    await define(alice, 'by-alice');
    await define(trusted, 'by-agent');
    await define(helper, 'closed', { enabled: false });
    await define(bob, 'by-bob');
    const mine = await formsOf(alice);
    expect(mine.map(i => i.id).sort()).toEqual([`${ORG}/${WS}/by-agent`, `${ORG}/${WS}/by-alice`]);
    expect(mine[0]).toMatchObject({ level: 'link', url: expect.stringContaining(`/v1/intake/${ORG}/${WS}/`), close: { code: 'intake-form' } });
    expect((await formsOf(bob)).map(i => i.id)).toEqual([`${ORG}/${WS}/by-bob`]);
  });
  it('lists an open form whose id only a plain record can have, by the id of its address, and the person switches it off', async () => {
    await define(alice, 'model');
    const { items } = await storage.listAllMemory({ prefix: formKey('model'), limit: 5 });
    expect((await call(trusted, 'POST', '/v1/memory', { key: formKey('A.b'), value: items[0]!.value })).status).toBeLessThan(202);
    expect((await visitor('A.b')).status).toBe(200);
    expect((await formsOf(alice)).map(i => i.id).sort()).toEqual([`${ORG}/${WS}/A.b`, `${ORG}/${WS}/model`]);
    const one = (await call(alice, 'GET', `${FORMS}?organism_id=${ORG}&ws=${WS}&form_id=A.b`)).data.forms as Array<{ form_id: string }>;
    expect(one.map(f => f.form_id)).toEqual(['A.b']);
    expect((await define(alice, 'A.b', { enabled: false })).status).toBe(200);
    expect([(await visitor('A.b')).status, (await visitor('model')).status]).toEqual([404, 200]);
    expect((await define(alice, 'C.d')).status).toBe(400);
  });
});
