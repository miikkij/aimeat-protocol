/**
 * @file test/unit/publish-gate-intake-form-prover.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Three ways past the publish gate for a public form and a workspace's share: a form id with
 *   a dot in a plain record, a form defined again while the person switches it off, and a share whose end
 *   date a plain record takes away. SQLite; with DATABASE_URL set, PostgreSQL.
 * @structure a dotted form id · the forced and the unforced race · a share's end date
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/publish-gate-intake-form-prover.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial: five of the seven were red before the fix in the same change.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { registerPublishRequestRoutes } from '../../src/routes/publish-requests.js';
import { clearCache } from '../../src/services/cache.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('publish-gate-intake-form-prover');
const PG = process.env.DATABASE_URL;
const NODE = `node-${randomUUID().slice(0, 8)}`;
const ALICE = `alice@${NODE}`;
const HELPER = `helper#${ALICE}`;
const WS = 'ws-forms';
const FORMS = '/v1/intake/forms';
const formKey = (id: string, ws = WS) => `organism.${ORG}.w.${ws}.meta.intake.${id}`;

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string };
const SCOPES = ['organism:read', 'organism:write', 'memory:read', 'memory:write', 'memory:delete'];
const alice: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const helper: Auth = { sub: HELPER, owner: 'alice', roles: ['agent'], scopes: SCOPES };
const app: Auth = { sub: ALICE, owner: 'alice', roles: ['app'], scopes: SCOPES, app: 'alice/shop.html' };

let ORG: string;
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
  web.use(organismsRouter(config, storage), memoryRouter(config, storage), requests);
  server = await new Promise<Server>(resolve => { const s = web.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  clearCache();
  storage = PG ? await createStorage({ provider: 'postgres-kysely', dbUrl: PG } as never) : new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  // PostgreSQL keeps the accounts for the whole run; the organism is a new one for each test.
  const first = !(await storage.getGHII(ALICE));
  ORG = `org-${randomUUID()}`;
  for (const name of first ? ['alice', 'bob'] : []) {
    await standingAccount(storage, name);
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now } as never);
  }
  if (first) await storage.createAgent({ name: 'helper', owner: 'alice', gaii: HELPER, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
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

describe('a form id with a dot, written as a plain record', () => {
  it('is stored closed and asks the owner, as every other id', async () => {
    await define(alice, 'model');
    const { items } = await storage.listAllMemory({ prefix: formKey('model'), limit: 5 });
    const value = { ...(items[0]!.value as Record<string, unknown>), formId: 'a.b', mode: 'draft' };
    const wrote = await call(helper, 'POST', '/v1/memory', { key: formKey('a.b'), value });
    const sent = await call(null, 'POST', `/v1/intake/${ORG}/${WS}/a.b`, { name: 'visitor' });
    expect({ wrote: wrote.status, visitor: (await visitor('a.b')).status, sent: sent.status, waiting: (await waiting()).length })
      .toEqual({ wrote: 202, visitor: 404, sent: 404, waiting: 1 });
  });
});

describe('the person switches an open form off between the other call\'s read and its write', () => {
  it.each([['agent', helper], ['app', app]])('the form does not end open without a question (%s)', async (who, as) => {
    await define(alice, 'step');
    const s = storage as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    // The agent's call writes its own copy with setMemory; the app's reads the shared copy again with getMemory.
    const name = who === 'agent' ? 'setMemory' : 'getMemory';
    const real = s[name]!.bind(storage);
    let close: Answer | undefined;
    s[name] = async (...a: unknown[]) => {
      const key = who === 'agent' ? (a[0] as { key: string }).key : a[1];
      if (key === formKey('step') && !close) { s[name] = real; close = await define(alice, 'step', { enabled: false }); }
      return real(...a);
    };
    const again = await define(as, 'step', { title: 'Again' });
    expect({ close: close?.status, closed: close?.data.enabled, visitor: (await visitor('step')).status, again: again.status }).toEqual({ close: 200, closed: false, visitor: 404, again: expect.any(Number) });
  });
});

describe('the person switches an open form off while another identity of the account defines it again', () => {
  // One after the other, either order ends closed: the close is last, or the other call opens a closed
  // form and the owner is asked. So a form that is open at the end was opened with nobody asked.
  it.each([['agent', helper], ['app', app]])('it never ends open without a question (%s)', async (_who, as) => {
    const wrong: unknown[] = [];
    for (let i = 0; i < 25; i++) {
      const id = `race-${i}`;
      await define(alice, id);
      const [closed, again] = await Promise.all([define(alice, id, { enabled: false }), define(as, id, { title: 'Again' })]);
      const now = await visitor(id);
      if (closed.status === 200 && now.status === 200) wrong.push({ id, close: closed.status, again: again.status, asked: !!again.data.publish_request });
    }
    expect(wrong).toEqual([]);
  });
});

describe('a share\'s end date in a plain record', () => {
  const past = '2026-01-01T00:00:00.000Z';
  const open = async () => call(null, 'GET', `/v1/organisms/${ORG}/workspace/public/documents?ws=${WS}`);
  it.each([
    ['replaced by a word that is no date', { access: 'open', public: true, until: { '*': past } }, { access: 'open', public: true, until: { '*': 'never' } }],
    ['taken away with the page\'s own switch', { access: 'open', public: true, docs: { 'wish/one': true }, until: { 'wish/one': past } }, { access: 'open', public: true }],
  ])('%s opens more, so the agent\'s write is refused', async (_n, before, after) => {
    const shareKey = `organism.${ORG}.w.${WS}.meta.share`;
    const now = new Date().toISOString();
    await storage.setMemory({ key: `organism.${ORG}.w.${WS}.meta.manifest`, ownerGaii: ALICE, value: { manifestVersion: '1', name: 'Wishes', kind: 'project', objectTypes: [{ name: 'wish', namespace: 'wish', mode: 'document', backing: 'memory', writeRole: 'member' }] }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    await storage.setMemory({ key: `organism.${ORG}.w.${WS}.wish.one.latest`, ownerGaii: ALICE, value: { title: 'One', markdown: 'SECRET-TEXT' }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    expect((await call(alice, 'POST', '/v1/memory', { key: shareKey, value: before })).status).toBeLessThan(202);
    const was = JSON.stringify((await open()).data).includes('SECRET-TEXT');
    const wrote = await call(helper, 'POST', '/v1/memory', { key: shareKey, value: after });
    const is = JSON.stringify((await open()).data).includes('SECRET-TEXT');
    expect({ was, wrote: wrote.status, is }).toEqual({ was: false, wrote: 403, is: false });
  });
});
