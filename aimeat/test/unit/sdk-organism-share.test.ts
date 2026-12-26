/**
 * @file test/unit/sdk-organism-share.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The aimeat-organism browser library's sharing methods against a stub session fetch: the body each one
 *   sends, the calendar address and when it is refused, and a workspace found by the schemas of its spaces.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

const SHARE = '/v1/organisms/org-1/workspace/share?ws=ws-1';
let restore: () => void, organism: any;
let calls: Array<{ path: string; method: string; body: any }>, routes: Record<string, (body: any) => any>;
const refusal = (code: string, message: string) => () => ({ ok: false, error: { code, message } });
const CLOSED = { public: false, spaces: {}, docs: {}, access: 'open', has_password: false, has_ics_key: false };

/** The share as stored, and a PUT that merges as the node does. */
function shareRoutes(share: any, more: any = {}) {
  const now = structuredClone(share);
  routes['GET ' + SHARE] = () => ({ ok: true, data: { share: structuredClone(now) } });
  routes['PUT ' + SHARE] = (body) => {
    Object.assign(now.spaces, body.spaces); if (body.access) now.access = body.access; if (body.password) now.has_password = true;
    if (body.ics_key !== undefined) now.has_ics_key = !!body.ics_key;
    return { ok: true, data: { share: structuredClone(now), viewer_url: 'https://node.example/pages', ...(body.ics_key ? { ics_key: 'k1', ics_url: '/v1/organisms/org-1/workspace/public/records?ws=ws-1&space=<space>&format=ics&key=k1' } : {}), ...more } };
  };
}
const sent = () => calls.filter((c) => c.method === 'PUT').map((c) => c.body);

beforeAll(async () => {
  restore = installGlobals({ nodeId: 'node-1' });
  const session = { jwt: 'test', owner: 'alice', ghii: 'alice@node-1', fetch: async (path: string, opts: any = {}) => {
    const method = (opts.method || 'GET').toUpperCase(), body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push({ path, method, body });
    const handler = routes[method + ' ' + path];
    return handler ? handler(body) : { ok: false, error: { code: 'NOT_FOUND', message: 'no route ' + method + ' ' + path } };
  } };
  const page = globalThis as any;
  page.window.AIMEAT = { auth: { getSession: () => session } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/organism/index.js');
  organism = page.window.AIMEAT.organism;
});
afterAll(() => restore());
beforeEach(() => { calls = []; routes = {}; });

describe('the sharing of a workspace', () => {
  it('is read with every field there, and changed with only what was given', async () => {
    routes['GET ' + SHARE] = () => ({ ok: true, data: { share: { public: true } } });
    expect(await organism.shareState('org-1', 'ws-1')).toEqual({ ...CLOSED, public: true });
    shareRoutes(CLOSED);
    expect(await organism.share('org-1', 'ws-1', { spaces: { event: true } })).toMatchObject({ spaces: { event: true }, viewer_url: 'https://node.example/pages', waits: false });
    expect(sent()).toEqual([{ spaces: { event: true } }]);
  });
  it('says when a person must allow the change first', async () => {
    shareRoutes(CLOSED, { publish_request: { id: 'r-1' } });
    expect((await organism.share('org-1', 'ws-1', { public: true })).waits).toBe(true);
  });
  it("throws the node's own words and code", async () => {
    routes['PUT ' + SHARE] = refusal('ACCESS_DENIED', 'Only the workspace creator or an org admin can change sharing');
    await expect(organism.share('org-1', 'ws-1', {})).rejects.toMatchObject({ code: 'ACCESS_DENIED', message: 'Only the workspace creator or an org admin can change sharing' });
    routes['GET ' + SHARE] = refusal('NOT_FOUND', 'Workspace not found');
    await expect(organism.shareState('org-1', 'ws-1')).rejects.toThrow('Workspace not found');
  });
});

describe('the address for a calendar program', () => {
  it('locks an unshared workspace with a password nobody is shown, and names the space in the address', async () => {
    shareRoutes(CLOSED);
    const got = await organism.makeFeed('org-1', 'ws-1', 'my event');
    expect(got.url).toMatch(/\/v1\/organisms\/org-1\/workspace\/public\/records\?ws=ws-1&space=my%20event&format=ics&key=k1$/);
    expect(got.waits).toBe(false);
    expect(sent()[0]).toMatchObject({ spaces: { 'my event': true }, access: 'password', ics_key: true });
    expect(sent()[0].password).toMatch(/^[0-9a-f]{48}$/);
    expect(JSON.stringify(got)).not.toContain(sent()[0].password);
  });
  it('does not lock what others already read by a link, before the caller says so', async () => {
    shareRoutes({ ...CLOSED, spaces: { price: true } });
    await expect(organism.makeFeed('org-1', 'ws-1', 'event')).rejects.toMatchObject({ code: 'SHARED_OPENLY', details: { access: 'open', shared: ['price'] } });
    expect(sent()).toEqual([]);
    await organism.makeFeed('org-1', 'ws-1', 'event', { lock: true });
    expect(sent()[0].access).toBe('password');
  });
  it('does not open the space to readers a password or an account lets in', async () => {
    for (const access of ['password', 'account']) {
      shareRoutes({ ...CLOSED, spaces: { price: true }, access, has_password: access === 'password' });
      await expect(organism.makeFeed('org-1', 'ws-1', 'event')).rejects.toMatchObject({ code: 'SHARED_OPENLY' });
    }
  });
  it('leaves the members of the organism their share, and a feed made before its lock', async () => {
    shareRoutes({ ...CLOSED, spaces: { price: true }, access: 'organism' });
    await organism.makeFeed('org-1', 'ws-1', 'event');
    shareRoutes({ ...CLOSED, spaces: { event: true }, access: 'password', has_password: true, has_ics_key: true });
    await organism.makeFeed('org-1', 'ws-1', 'event');
    expect(sent()).toEqual([{ spaces: { event: true }, ics_key: true }, { spaces: { event: true }, ics_key: true }]);
  });
  it('is ended together with the sharing of the space', async () => {
    shareRoutes({ ...CLOSED, spaces: { event: true, price: true }, access: 'password', has_ics_key: true });
    expect(await organism.stopFeed('org-1', 'ws-1', 'event')).toMatchObject({ has_ics_key: false, spaces: { event: false, price: true } });
    expect(sent()).toEqual([{ ics_key: null, spaces: { event: false } }]);
  });
});

describe("findOrCreateWorkspace with find: 'schemas'", () => {
  const types = [{ name: 'event', namespace: 'calendar.events', schemaRef: 'schema:calendar.event@2' }, { name: 'booking', namespace: 'calendar.bookings', schemaRef: 'schema:calendar.booking@1' }];
  const manifest = (...refs: string[]) => () => ({ ok: true, data: { manifest: { objectTypes: refs.map((schemaRef) => ({ schemaRef })) } } });
  const rows = (...list: any[]) => { routes['GET /v1/organisms/org-1/workspaces'] = () => ({ ok: true, data: { workspaces: list } }); };
  const find = (more: any = {}) => organism.findOrCreateWorkspace({ org: 'org-1', name: 'Calendar', objectTypes: types, find: 'schemas', ...more });
  beforeEach(() => {
    routes['POST /v1/organisms/org-1/workspaces'] = () => ({ ok: true, data: { ws: 'ws-new' } });
    routes['GET /v1/organisms/org-1/workspace?ws=ws-1'] = manifest('schema:calendar.event@1', 'schema:note@1');
    routes['GET /v1/organisms/org-1/workspace?ws=ws-2'] = manifest('schema:note@1', 'schema:calendar.booking@1', 'schema:calendar.event@1');
  });
  it('finds the one a person renamed, and passes over one of the same name that holds other records', async () => {
    rows({ id: 'ws-2', name: 'Our spring', access: 'granted' }, { id: 'ws-1', name: 'Calendar', access: 'owner' });
    expect(await find()).toEqual({ orgId: 'org-1', wsId: 'ws-2', name: 'Our spring', created: false, orgCreated: false });
    expect(calls.filter((c) => c.path.includes('?ws=')).map((c) => c.path.slice(-4))).toEqual(['ws-1', 'ws-2']);
  });
  it('makes one when none holds every record form', async () => {
    rows({ id: 'ws-1', name: 'Calendar', access: 'owner' });
    expect(await find()).toMatchObject({ wsId: 'ws-new', created: true });
    expect(await find({ create: false })).toBeNull();
  });
  it('makes no second one when a workspace could not be read', async () => {
    rows({ id: 'ws-1', name: 'Calendar', access: 'owner' });
    routes['GET /v1/organisms/org-1/workspace?ws=ws-1'] = refusal('RATE_LIMITED', 'Too many requests');
    await expect(find()).rejects.toThrow('Too many requests');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('asks for record forms that name themselves', async () => {
    rows();
    await expect(find({ objectTypes: [{ name: 'event' }] })).rejects.toThrow(/schemaRef/);
  });
});
