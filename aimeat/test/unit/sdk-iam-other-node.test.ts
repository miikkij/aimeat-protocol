/**
 * @file test/unit/sdk-iam-other-node.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person of another node in the member screens: AIMEAT.iam.people() offers them by
 *   their full identity (bob@other-node), the person picker keeps them apart from this node's bob and
 *   fills in the full identity, the assignment sends it, and the owner panel counts the use, the free
 *   access and the paid contract of each of the two on their own row. A person of this node stays a
 *   bare name.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 55).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

const HERE = 'node-here';
const OTHER = 'node-other';
const APP = 'alice/club.html';
const BASE = '/v1/apps/alice/club.html/members';

let restore: () => void;
let iam: any;
let names: any;
let picker: any;
let calls: Array<{ path: string; method: string; body: any }>;
let routes: Record<string, (body: any) => any>;
const NativeEvent = (globalThis as any).Event;

function all(root: any): any[] {
  const out: any[] = [];
  const walk = (n: any) => { out.push(n); for (const c of n.children || []) walk(c); };
  walk(root);
  return out;
}
const picks = (root: any) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === 'pick');
/** The row of the panel that names `id` and nobody else. */
const rowOf = (host: any, id: string) => all(host).find((n) => (n.children || []).some((c: any) => c.tagName === 'SPAN' && c.textContent === id));
async function settle() { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); }
function mount() { const host = document.createElement('div'); document.body.appendChild(host); return host; }

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  // The node writes its own id into every library it serves (routes/libs.ts).
  window.__AIMEAT_SDK_CFG__ = { nodeId: HERE, baseUrl: 'https://node.example' };
  const session = {
    jwt: 'test',
    fetch: async (path: string, opts: any = {}) => {
      const method = (opts.method || 'GET').toUpperCase();
      const body = opts.body ? JSON.parse(opts.body) : undefined;
      calls.push({ path, method, body });
      const handler = routes[method + ' ' + path];
      return handler ? handler(body) : { ok: false, error: { code: 'NOT_FOUND', message: 'no route ' + method + ' ' + path } };
    },
  };
  window.AIMEAT = { auth: { getSession: () => session, on() {}, off() {} } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/iam/index.js');
  iam = window.AIMEAT.iam;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  names = await import('../../src/static/sdk-libs/_core/account-name.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  picker = await import('../../src/static/sdk-libs/atelier/person-picker.js');
});
afterAll(() => { (globalThis as any).Event = NativeEvent; delete window.__AIMEAT_SDK_CFG__; restore(); });
afterEach(() => { for (const n of [...document.body.children]) document.body.removeChild(n); });

beforeEach(() => {
  calls = [];
  routes = {
    ['GET ' + BASE + '/me']: () => ({ ok: true, data: { isOwner: true, member: null } }),
    'GET /v1/contacts': () => ({ ok: true, data: { contacts: [
      { contact_id: 'bob@' + OTHER, kind: 'ghii', display_name: 'Bob Elsewhere' },
      { contact_id: 'bob@' + HERE, kind: 'ghii', display_name: 'Bob Here' },
      { contact_id: 'carol@' + HERE, kind: 'ghii', display_name: 'Carol' },
    ] } }),
  };
});

describe('the name of a person', () => {
  it('is bare on this node and whole for another node, as the server names them', () => {
    expect(names.accountName('bob@' + HERE)).toBe('bob');
    expect(names.accountName('bob')).toBe('bob');
    expect(names.accountName('bob@' + OTHER)).toBe('bob@' + OTHER);
    // The caller composed with this node's id behind a visitor's own identity is still the visitor.
    expect(names.accountName('bob@' + OTHER + '@' + HERE)).toBe('bob@' + OTHER);
    // An agent and an app stand for their owner.
    expect(names.accountName('helper#bob@' + HERE)).toBe('bob');
    expect(names.accountName('helper#bob@' + OTHER)).toBe('bob@' + OTHER);
    expect(names.accountName('eco:tool#bob@' + HERE)).toBe('bob');
  });
});

describe('the address book in the member screens', () => {
  it('offers a person of another node by the full identity and a person of this node by the bare name', async () => {
    await iam.init({ app: APP, roles: ['member'] });
    expect(await iam.people()).toEqual([
      { account: 'bob@' + OTHER, displayName: 'Bob Elsewhere', email: null },
      { account: 'bob', displayName: 'Bob Here', email: null },
      { account: 'carol', displayName: 'Carol', email: null },
    ]);
  });

  it('the picker shows both people called bob, and the role goes to the one that was picked', async () => {
    await iam.init({ app: APP, roles: ['member'] });
    routes['POST ' + BASE] = (b) => ({ ok: true, data: { member: { owner: b.account, role: b.role } } });
    const host = mount();
    const p = picker.personPicker({ target: host });
    p.input.focus();
    await settle();
    expect(picks(host)).toHaveLength(3);
    picks(host).find((n) => n.textContent.includes('Bob Elsewhere')).dispatchEvent({ type: 'click', bubbles: true });
    expect(p.value()).toBe('bob@' + OTHER);
    await iam.admin('assign', { account: p.value(), role: 'member' });
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ account: 'bob@' + OTHER, role: 'member' });
  });
});

describe('the owner panel', () => {
  it('keeps the use, the free access and the contract of two people with one name apart', async () => {
    routes['GET ' + BASE] = () => ({ ok: true, data: {
      members: [{ owner: 'bob', role: 'member' }, { owner: 'bob@' + OTHER, role: 'member' }],
      requests: [{ owner: 'carol', at: '2026-12-01T10:00:00Z' }],
      seen: [{ owner: 'dave', visits: 2, lastSeen: '2026-12-01T10:00:00Z' }],
    } });
    routes['GET /v1/exchange/grants?app_id=' + encodeURIComponent(APP)] = () => ({ ok: true, data: { grants: [
      { consumer_gaii: 'helper#bob@' + HERE, state: 'active', budget: { calls: 3 }, carried_units: 0, unit: 'morsels' },
      { consumer_gaii: 'bob@' + OTHER, state: 'revoked', budget: { calls: 5 }, carried_units: 0, unit: 'morsels' },
    ] } });
    await iam.init({ app: APP, roles: ['member'] });
    const host = mount();
    // A paying carol of another node takes this node's carol out of no queue; a paying dave of here does.
    iam.MemberAdmin({ target: host, appId: APP, payingCustomers: async () => [{ id: 'carol@' + OTHER, label: 'Paying one' }, { id: 'dave@' + HERE, label: 'Paying two' }] });
    await settle();
    expect(rowOf(host, 'carol'), 'the waiting request of this node\'s carol is shown').toBeTruthy();
    expect(rowOf(host, 'dave'), 'a paying dave is not listed as a visitor').toBeFalsy();
    const here = rowOf(host, 'bob').textContent;
    const other = rowOf(host, 'bob@' + OTHER).textContent;
    expect(here).toContain('3 ');
    expect(here).not.toContain('8 ');
    expect(here).toContain('1 / 1 covered');
    expect(other).toContain('5 ');
    expect(other).not.toContain('1 / 1 covered');
  });
});
