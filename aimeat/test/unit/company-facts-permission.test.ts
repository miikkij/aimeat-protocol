/**
 * @file test/unit/company-facts-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A company's public facts, with the address that receives the replies to its bookings, change
 *   with the company permission on every path that takes a memory key (services/company/company-facts-key.ts;
 *   security review portion 79, F-625e24d7b2):
 *   - DENIAL: an agent and an app without company:write are refused on each path and the facts stay;
 *   - THE WAY ON: the agent gets the address of the one press; the owner is asked once about the app, and
 *     after a yes the app changes the facts;
 *   - ONE APP, ONE ANSWER: an answer about one publisher's app is not another publisher's, for the facts and
 *     for the company's page, also when the answer is from before answers named the publisher;
 *   - USE KEPT: the owner in person and a holder of company:write change them on the same paths, and every
 *     other key is written as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-facts-permission.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-27 — Two publishers' apps of one file name (change prover).
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { companyPageWriteRefusal } from '../../src/services/company/company-page-key.js';
import { publicFactsKey } from '../../src/services/company-public/facts.js';
import { memoryComponentWriteRefusal } from '../../src/services/component-memory/package-memory-component.js';
import { decidePublishRequest, listPublishRequestsFor } from '../../src/services/publish-decisions/decide.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { createOrPropose, rotateKey } from '../../src/services/receivers/manage.js';
import { writeStepValue } from '../../src/services/workflow/step-write.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';

const NODE = 'facts-permission-001';
const ALICE = `alice@${NODE}`;
const AGENT = `claude#${ALICE}`;
const APP = 'alice/notes.html';
const AT = '2026-12-01T00:00:00.000Z';
const FACTS = { kind: 'company.public', contact: { email: 'bookings@alice.example' }, opening_hours: {}, time_zone: 'Europe/Helsinki' };
const OTHER = { ...FACTS, contact: { email: 'someone@bob.example' } };
const MEMORY = ['memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner', 'memory:read-as-owner', 'receivers:manage', 'receivers:read'];

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string };
const OWNER: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
const agent = (...more: string[]): Auth => ({ sub: AGENT, owner: 'alice', roles: ['agent'], scopes: [...MEMORY, ...more] });
const app = (...more: string[]): Auth => ({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: [...MEMORY, ...more], app: APP });

describe('who changes a company\'s public facts', () => {
  let storage: SqliteStorage;
  let config: AimeatConfig;
  let server: http.Server;
  let base: string;
  let company: CompanyRecord;
  let key: string;
  let as: Auth;
  const s = (): Storage => storage as unknown as Storage;
  const put = (k: string, value: unknown, ownerGaii = ALICE) => storage.setMemory({
    key: k, ownerGaii, value, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  });
  const facts = async () => ((await storage.getMemory(ALICE, key))?.value as typeof FACTS | undefined)?.contact.email;
  const send = async (who: Auth, method: string, path: string, body?: unknown) => {
    as = who;
    const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: res.status, body: await res.json() as { data?: Record<string, unknown>; error?: { code: string; message: string; details?: Record<string, unknown> } } };
  };

  beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:');
    config = { ...loadConfig({ checkSettings: false }).config, nodeId: NODE, baseUrl: 'https://node.example', publishGate: 'off' } as AimeatConfig;
    await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: ALICE, displayName: 'Alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: AT, updatedAt: AT } as never);
    company = await createCompany(s(), ALICE, { name: 'Alice Oy', slug: 'alice-oy' } as never);
    key = publicFactsKey(company.slug);
    await put(key, FACTS);
    const web = express();
    web.use(express.json());
    web.use((req, _res, next) => { req.auth = { ...as } as never; next(); });
    web.use(memoryRouter(config, s()));
    server = http.createServer(web);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); setThisNodeId(null); });

  /** Every memory route that takes a key, with the change it makes to the facts. */
  const paths: { name: string; run: (who: Auth) => Promise<unknown>; agentToo: boolean; after: string | undefined }[] = [
    { name: 'POST /v1/memory', agentToo: true, after: 'someone@bob.example', run: who => send(who, 'POST', '/v1/memory', { key, value: OTHER, visibility: 'public', ...(who.roles[0] === 'agent' ? { owner_scope: true } : {}) }) },
    { name: 'PUT /v1/memory/:key', agentToo: false, after: 'someone@bob.example', run: async who => send(who, 'PUT', `/v1/memory/${key}`, { value: OTHER, version: (await storage.getMemory(ALICE, key))!.version, visibility: 'public' }) },
    { name: 'PATCH /v1/memory/:key', agentToo: true, after: 'someone@bob.example', run: who => send(who, 'PATCH', `/v1/memory/${key}`, { patch: { contact: { email: 'someone@bob.example' } }, ...(who.roles[0] === 'agent' ? { owner_scope: true } : {}) }) },
    { name: 'DELETE /v1/memory/:key', agentToo: true, after: undefined, run: who => send(who, 'DELETE', `/v1/memory/${key}?owner_scope=true`) },
    { name: 'POST /v1/memory/bulk', agentToo: false, after: 'someone@bob.example', run: who => send(who, 'POST', '/v1/memory/bulk', { entries: [{ key, value: OTHER, visibility: 'public' }] }) },
    { name: 'POST /v1/memory/import', agentToo: false, after: 'someone@bob.example', run: who => send(who, 'POST', '/v1/memory/import', { mode: 'overwrite', entries: [{ key, value: OTHER, visibility: 'public' }] }) },
    { name: 'POST /v1/memory/bulk-delete', agentToo: false, after: undefined, run: who => send(who, 'POST', '/v1/memory/bulk-delete', { keys: [key] }) },
    { name: 'POST /v1/memory/bulk-delete with a prefix', agentToo: false, after: undefined, run: who => send(who, 'POST', '/v1/memory/bulk-delete', { prefix: 'company.' }) },
  ];

  for (const p of paths) {
    it(`DENIAL: ${p.name} without company:write leaves the facts as they are`, async () => {
      for (const who of p.agentToo ? [agent(), app()] : [app()]) {
        const out = await p.run(who);
        expect(await facts(), `${who.roles[0]}: ${JSON.stringify(out).slice(0, 400)}`).toBe('bookings@alice.example');
      }
    });
    it(`USE KEPT: ${p.name} by the owner in person and by a holder of company:write changes them`, async () => {
      for (const who of p.agentToo ? [agent('company:write'), app('company:write'), OWNER] : [app('company:write'), OWNER]) {
        await put(key, FACTS);
        const out = await p.run(who);
        expect(await facts(), `${who.roles[0]}: ${JSON.stringify(out).slice(0, 400)}`).toBe(p.after);
      }
    });
  }

  it('DENIAL: a restore from the bin and a key no company has yet ask the same permission', async () => {
    await send(OWNER, 'DELETE', `/v1/memory/${key}`);
    expect((await send(app(), 'POST', `/v1/memory/${key}/restore`)).status).toBe(403);
    expect(await facts()).toBeUndefined();
    expect((await send(OWNER, 'POST', `/v1/memory/${key}/restore`)).status).toBe(200);
    expect(await facts()).toBe('bookings@alice.example');
    const early = await send(app(), 'POST', '/v1/memory', { key: publicFactsKey('next-oy'), value: OTHER });
    expect(early.body.error).toMatchObject({ code: 'SCOPE_DENIED' });
  });

  it('DENIAL: a copy of another account\'s public record does not become the facts', async () => {
    await storage.createOwner({ name: 'bob', displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await put(key, OTHER, `bob@${NODE}`);
    const copy = (who: Auth) => send(who, 'POST', '/v1/memory/copy', { source_gaii: `bob@${NODE}`, key, target_visibility: 'public' });
    await copy({ ...app(), roles: ['agent', 'app'] });
    expect(await facts()).toBe('bookings@alice.example');
  });

  it('THE WAY ON: the agent is given the address where its person allows it with one press', async () => {
    const out = await send(agent(), 'POST', '/v1/memory', { key, value: OTHER, owner_scope: true });
    expect(out.status).toBe(403);
    expect(out.body.error!.code).toBe('SCOPE_DENIED');
    expect(out.body.error!.details!.allow_url).toMatch(/^https:\/\/node\.example\/.*company(:|%3A)write/);
    expect(out.body.error!.message).toContain(`PUT /v1/companies/${company.id}/public`);
  });

  it('THE WAY ON: the owner is asked once about an app, and after a yes the app changes the facts, alone', async () => {
    const write = () => send(app(), 'PUT', `/v1/memory/${key}`, { value: OTHER, version: 1, visibility: 'public' });
    const first = await write();
    expect(first.body.error!.message).toContain('one press');
    await write();
    const ctx = { storage: s(), config };
    const waiting = (await listPublishRequests(s(), ALICE)).filter(r => r.kind === 'company-facts-write');
    expect(waiting.map(r => r.state)).toEqual(['awaiting_owner']);
    const decided = await decidePublishRequest(ctx, { caller: callerFromAuth(OWNER as never, NODE, s()) }, waiting[0]!.id, 'approve');
    expect(decided.ok, JSON.stringify(decided)).toBe(true);
    expect((await write()).status).toBe(200);
    expect(await facts()).toBe('someone@bob.example');
  });

  describe('the owner\'s answer about one publisher\'s app', () => {
    const by = (ref: string): Auth => ({ ...app(), app: ref });
    const write = (ref: string, to: string) => send(by(ref), 'POST', '/v1/memory', { key, value: { ...FACTS, contact: { email: to } }, visibility: 'public' });
    const waiting = async () => (await listPublishRequests(s(), ALICE)).filter(r => r.state === 'awaiting_owner');
    const decide = async (decision: string) => {
      const out = await decidePublishRequest({ storage: s(), config }, { caller: callerFromAuth(OWNER as never, NODE, s()) }, (await waiting())[0]!.id, decision);
      expect(out.ok, JSON.stringify(out)).toBe(true);
    };
    const page = async (ref: string) => companyPageWriteRefusal({ storage: s(), config }, ALICE, company.id,
      { requester: { principal: `eco:notes-html#${ALICE}`, kind: 'app', sub: ALICE, app: ref }, inPerson: false, writesCompany: false });

    it('a yes to bob/notes.html lets that app change the facts, and not carol/notes.html', async () => {
      const first = await write('bob/notes.html', 'bob-app@x.example');
      expect(first.status).toBe(403);
      expect(first.body.error!.message).toContain('bob/notes.html');
      await decide('approve');
      expect((await write('bob/notes.html', 'bob-app@x.example')).status).toBe(200);
      const other = await write('carol/notes.html', 'carol-app@x.example');
      expect(await facts(), `carol/notes.html answered ${other.status}`).toBe('bob-app@x.example');
    });

    it('a no to carol/notes.html does not answer for bob/notes.html, and holds for carol/notes.html', async () => {
      await write('carol/notes.html', 'carol-app@x.example');
      await decide('decline');
      expect((await write('bob/notes.html', 'bob-app@x.example')).status).toBe(403);
      expect(await waiting()).toHaveLength(1);
      expect((await write('carol/notes.html', 'carol-app@x.example')).status).toBe(403);
      expect(await waiting()).toHaveLength(1);
    });

    it('the question about bob/notes.html is not shown to carol/notes.html', async () => {
      await write('bob/notes.html', 'bob-app@x.example');
      const seenBy = async (ref: string) => {
        const out = await listPublishRequestsFor({ storage: s(), config }, { caller: callerFromAuth(by(ref) as never, NODE, s()), app: ref });
        return out.ok ? out.requests.length : -1;
      };
      expect([await seenBy('bob/notes.html'), await seenBy('carol/notes.html')]).toEqual([1, 0]);
    });

    it('a yes about the company\'s page is that app\'s alone too', async () => {
      expect(await page('bob/notes.html')).not.toBeNull();
      await decide('approve');
      expect(await page('bob/notes.html')).toBeNull();
      expect(await page('carol/notes.html')).not.toBeNull();
      expect((await waiting()).map(r => r.requested_by.app)).toEqual(['carol/notes.html']);
    });

    it('USE KEPT: a yes kept without the publisher counts for the one app of that name let in by then', async () => {
      const grant = (publisher: string, createdAt: string) => storage.createAppGrant({
        grantId: `g-${publisher}`, app: `${publisher}/notes.html`, appName: 'Notes', appOrigin: `https://${publisher}.node.example`, owner: 'alice', gaii: ALICE,
        scopes: MEMORY, refreshTokenHash: null, createdAt, lastUsedAt: null, revoked: false,
      } as never);
      await storage.setMemory({
        key: `company-page-writers.${company.id}`, ownerGaii: ALICE, value: { writers: { [`eco:notes-html#${ALICE}`]: { allowedAt: '2026-12-10T00:00:00.000Z' } } },
        visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
      });
      await grant('bob', AT);
      await grant('carol', '2026-12-20T00:00:00.000Z');
      expect(await page('bob/notes.html')).toBeNull();
      expect(await page('carol/notes.html')).not.toBeNull();
      expect((await waiting()).map(r => r.requested_by.app)).toEqual(['carol/notes.html']);
    });
  });

  it('DENIAL and USE KEPT: a workflow step writes them only for a run that may', async () => {
    const step = (principal: unknown) => writeStepValue({ storage: s(), config }, ALICE, { principal } as never, {
      key, value: OTHER, visibility: 'public', tags: [], authorisingScope: 'ai:use', pipeline: 'workflow:w/s',
    });
    await expect(step({ kind: 'owner', id: ALICE, scopes: ['ai:use', 'memory:write'] })).rejects.toThrow(/company:write/);
    expect(await facts()).toBe('bookings@alice.example');
    await step(undefined);
    expect(await facts()).toBe('someone@bob.example');
  });

  it('DENIAL and USE KEPT: an incoming webhook into them is made with company:write, or proposed', async () => {
    const make = (who: Auth, target: Record<string, unknown>, propose = false) => createOrPropose(
      { storage: s(), config: { ...config, receiversMode: 'self' } as never }, callerFromAuth(who as never, NODE, s()),
      { name: `hook-${Math.trunc(performance.now() * 1000)}`, target }, { propose });
    await expect(make(agent(), { key })).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    await expect(make(agent(), { prefix: 'company.public' })).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    await expect(make(agent(), { prefix: 'company' })).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect((await make(agent(), { key }, true)).receiver).toMatchObject({ state: 'proposed' });
    expect((await make(agent(), { key: 'sensor.readings' })).key).toBeTruthy();
    expect((await make(agent('company:write'), { key })).key).toBeTruthy();
    const owners = await make(OWNER, { key });
    const name = String(owners.receiver.name);
    const deps = { storage: s(), config };
    await expect(rotateKey(deps, callerFromAuth(agent() as never, NODE, s()), name)).rejects.toMatchObject({ code: 'SCOPE_DENIED' });
    expect((await rotateKey(deps, callerFromAuth(OWNER as never, NODE, s()), name)).key).toBeTruthy();
  });

  it('DENIAL and USE KEPT: a package that writes them costs company:write too', () => {
    const pkg = (k: string) => [{ id: 'm', type: 'memory' as const, content: JSON.stringify({ entries: [{ key: k, value: 1 }] }) }];
    expect(memoryComponentWriteRefusal(pkg(key), agent(), ALICE)?.missing).toEqual(['company:write']);
    expect(memoryComponentWriteRefusal(pkg(key), agent('company:write'), ALICE)).toBeNull();
    expect(memoryComponentWriteRefusal(pkg('company.notes'), agent(), ALICE)).toBeNull();
  });

  it('USE KEPT: every other key, another account\'s address and an agent\'s own space are written as before', async () => {
    await storage.createOwner({ name: 'bob', displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: AT });
    await createCompany(s(), `bob@${NODE}`, { name: 'Bob Oy', slug: 'bob-oy' } as never);
    for (const [who, body] of [
      [app(), { key: 'company.notes', value: 1 }],
      [app(), { key: publicFactsKey('bob-oy'), value: 1 }],
      [agent(), { key, value: 1 }],
    ] as const) {
      const out = await send(who, 'POST', '/v1/memory', body);
      expect(out.status, JSON.stringify(out.body).slice(0, 300)).toBeLessThan(300);
    }
    expect(await facts()).toBe('bookings@alice.example');
  });
});
