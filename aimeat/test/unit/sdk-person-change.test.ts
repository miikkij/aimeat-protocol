/**
 * @file test/unit/sdk-person-change.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One open page, two people after each other (security review portion 56). What alice's
 *   session read is not kept for bob, and is not left on the screen: the agent list, the cancelled
 *   tasks, the decision model's availability, the connected-accounts panel, the wallet badge with its
 *   list, and the refinery console. The same person signing in again leaves the screens alone. Beside
 *   them: a visitor of another node is not this node's account of the same name (isPerson), a cancel
 *   that the node refused is not told as done, a display name that could not be read is asked again,
 *   a workspace record called "__proto__" is a record, and teach() learns the sender's own domain.
 *
 *   FIRST FAIL: against the libraries before the change, bob's agents.list() answers alice's agents,
 *   the panel, the badge and the console keep her rows, and cancelRun() answers marked: true on a refusal.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 56).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;

type Handler = (body: any, who: string) => any;
let restore: () => void;
let session: any;
let routes: Record<string, Handler>;
let calls: { who: string; at: string; body: any }[];
/** While set, every answer waits for it. */
let gate: Promise<void> | null;
let isPerson: any;
let fullName: any;
const handlers: Record<string, Array<() => void>> = {};

const person = (ghii: string, owner = ghii.split('@')[0]) => ({
  owner, ghii, jwt: 'j',
  fetch: async (path: string, o: any = {}) => {
    const at = (o.method || 'GET') + ' ' + path.split('?')[0];
    const body = o.body ? JSON.parse(o.body) : undefined;
    calls.push({ who: ghii, at: (o.method || 'GET') + ' ' + path, body });
    const h = routes[at];
    const answer = h ? h(body, ghii) : { ok: false, error: { code: 'NOT_FOUND', message: 'no route ' + at } };
    if (gate) await gate;
    return answer;
  },
});
const change = (to: any) => { session = to; for (const h of handlers[to ? 'login' : 'logout'] ?? []) h(); };
const settle = () => new Promise((r) => setTimeout(r, 0));
/** Hold every answer asked from now on, until the returned function runs. */
const hold = () => { let open = () => {}; gate = new Promise((r) => { open = r; }); return () => { gate = null; open(); }; };
const ok = (data: any) => ({ ok: true, data });
const refused = (code: string) => ({ ok: false, error: { code, message: code + ' said the node' } });
const ALICE = 'alice@node-1';
const BOB = 'bob@node-1';
const host = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };

beforeAll(async () => {
  restore = installGlobals({});
  window.__AIMEAT_SDK_CFG__ = { nodeId: 'node-1', baseUrl: 'https://node.test' };
  session = person(ALICE);
  window.AIMEAT = { auth: {
    getSession: () => session,
    on: (e: string, fn: () => void) => { (handlers[e] ||= []).push(fn); },
    off: (e: string, fn: () => void) => { handlers[e] = (handlers[e] || []).filter((x) => x !== fn); },
  } };
  for (const lib of ['agents', 'decide', 'connect', 'wallet', 'refinery', 'organism', 'agentface']) await import(`../../src/static/sdk-libs/${lib}/index.js`);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ isPerson, fullName } = await import('../../src/static/sdk-libs/_core/account-name.js'));
});
afterAll(() => { delete window.__AIMEAT_SDK_CFG__; restore(); });
beforeEach(() => { routes = {}; calls = []; gate = null; change(person(ALICE)); });

describe('what a library keeps', () => {
  it('agents.list(): the previous person\'s late answer goes to its caller and is not kept', async () => {
    routes['GET /v1/agents'] = (_b, who) => ok({ agents: [{ name: 'of ' + who }] });
    const { agents } = window.AIMEAT;
    const open = hold();
    const late = agents.list();
    change(person(BOB));
    open();
    expect((await late)[0].name).toBe('of ' + ALICE);
    expect((await agents.list())[0].name).toBe('of ' + BOB);
    await agents.list();
    expect(calls.filter((c) => c.who === BOB), 'one person still reads once in 30 seconds').toHaveLength(1);
  });

  it('agents.cancelledTaskIds() and decide.isAvailable() the same', async () => {
    routes['GET /v1/memory'] = (_b, who) => ok({ items: [{ value: ['task of ' + who] }] });
    routes['GET /v1/ai/decide/settings'] = (_b, who) => ok(who === ALICE ? { available: true } : { available: false, unavailable_reason: 'No key for bob' });
    const { agents, decide } = window.AIMEAT;
    const open = hold();
    const late = [agents.cancelledTaskIds(), decide.isAvailable()];
    change(person(BOB));
    open();
    await Promise.all(late);
    expect(await agents.cancelledTaskIds()).toEqual(['task of ' + BOB]);
    expect(await decide.isAvailable()).toBe(false);
    expect(decide.unavailableReason()).toBe('No key for bob');
  });

  it('decide.isAvailable() is asked again after a sign-in, and once a minute for one person', async () => {
    routes['GET /v1/ai/decide/settings'] = () => ok({ available: true });
    const { decide } = window.AIMEAT;
    expect([await decide.isAvailable(), await decide.isAvailable()]).toEqual([true, true]);
    expect(calls).toHaveLength(1);
    routes['GET /v1/ai/decide/settings'] = () => ok({ available: false, unavailable_reason: 'off' });
    change(person(BOB));
    expect(decide.unavailableReason()).toBeNull();
    expect(await decide.isAvailable()).toBe(false);
  });

  it('a member\'s display name that could not be read is asked again, and a name that is not set is kept', async () => {
    const { organism } = window.AIMEAT;
    routes['GET /v1/organisms/o1/members'] = () => ok({ members: [{ ghii: 'erin@node-1' }, { ghii: 'dave@node-1' }] });
    routes['GET /v1/ghii/erin%40node-1'] = () => refused('RATE_LIMITED');
    routes['GET /v1/ghii/dave%40node-1'] = () => ok({ display_name: '' });
    expect((await organism.people('o1'))[0].displayName).toBeUndefined();
    routes['GET /v1/ghii/erin%40node-1'] = () => ok({ display_name: 'Erin E' });
    expect((await organism.people('o1'))[0].displayName).toBe('Erin E');
    expect(calls.filter((c) => c.at.includes('dave'))).toHaveLength(1);
  });
});

describe('what stands on the screen', () => {
  it('the accounts panel empties at once and shows the next person\'s accounts', async () => {
    routes['GET /v1/connections'] = (_b, who) => ok({ connections: [{ id: 'c', provider: 'mastodon', accountLabel: 'account of ' + who, status: 'active' }] });
    routes['GET /v1/connections/providers'] = () => ok({ providers: [] });
    const h = host();
    const panel = await window.AIMEAT.connect.panel({ target: h });
    expect(h.textContent).toContain('account of ' + ALICE);
    const reads = calls.length;
    change(person(ALICE));
    await settle();
    expect(calls.length, 'the same person again changes nothing').toBe(reads);
    change(person(BOB));
    expect(h.textContent).not.toContain('account of');
    await settle();
    expect(h.textContent).toContain('account of ' + BOB);
    change(null);
    await settle();
    expect(h.textContent).not.toContain('account of');
    expect(h.textContent, 'a guest is asked to sign in, not told that the feature is off').toBe('Sign in to see your connected accounts.');
    panel.destroy();
    const n = calls.length;
    change(person(ALICE));
    await settle();
    expect([calls.length, h.children.length], 'a panel that was taken away reads nothing').toEqual([n, 0]);
  });

  it('an answer of the accounts panel that comes late is not drawn', async () => {
    routes['GET /v1/connections'] = (_b, who) => ok({ connections: [{ id: 'c', provider: 'mastodon', accountLabel: 'account of ' + who, status: 'active' }] });
    routes['GET /v1/connections/providers'] = () => ok({ providers: [] });
    const h = host();
    const open = hold();
    const mounted = window.AIMEAT.connect.panel({ target: h });
    await settle();
    change(null);
    open();
    const panel = await mounted;
    await settle();
    expect(h.textContent).not.toContain('account of');
    panel.destroy();
  });

  it('the wallet badge reads again and its open list closes', async () => {
    routes['GET /v1/wallet'] = (_b, who) => ok({ available: who === ALICE ? 900 : 7 });
    routes['GET /v1/wallet/transactions'] = () => ok({ transactions: [{ amount: 5, type: 'secret of alice' }] });
    const make = document.createElement;
    // The stub parses no markup, so a box answers a button of its own for its Close.
    document.createElement = (tag: string) => { const n = make.call(document, tag); if (tag === 'div') n.querySelector = () => make.call(document, 'button'); return n; };
    try {
      const h = host();
      const badge = window.AIMEAT.wallet.mountBadge(h);
      await settle();
      expect(h.textContent).toBe('900 morsels');
      h.children[0].dispatchEvent({ type: 'click' });
      await settle();
      const lists = () => document.body.children.filter((n: any) => String(n.innerHTML).includes('secret of alice'));
      expect(lists()).toHaveLength(1);
      change(person(ALICE));
      expect(lists(), 'the same person again closes nothing').toHaveLength(1);
      const open = hold();
      badge.refresh();
      h.children[0].dispatchEvent({ type: 'click' });
      await settle();
      change(person(BOB));
      expect([h.textContent, lists().length]).toEqual(['...', 0]);
      open();
      await settle();
      expect([h.textContent, lists().length]).toEqual(['7 morsels', 0]);
      badge.destroy();
      const n = calls.length;
      change(person(ALICE));
      await settle();
      expect(calls).toHaveLength(n);
    } finally { document.createElement = make; }
  });

  it('the refinery console empties, follows no batch of the previous person, and reads the next one\'s rows', async () => {
    const drawn: any = { items: [], figure: {} };
    const toasts: any[] = [];
    window.AIMEAT.atelier = {
      i18n: { t: (k: string) => k, use() {} },
      progressFigure: (s: any) => { drawn.figure = s; return { set: (p: any) => Object.assign(drawn.figure, p), destroy() {} }; },
      section: () => ({ body: {}, el: { remove() {} } }),
      list: () => ({ set: (p: any) => Object.assign(drawn, p) }),
      toast: (x: any) => toasts.push(x),
    };
    const { refineryConsole } = await import('../../src/static/sdk-libs/refinery/console.js' as string);
    let finish: (r: any) => void = () => {};
    let progress: (r: any) => void = () => {};
    const api = {
      definition: async () => ({ organismId: 'o', batchSize: 5 }),
      rows: async () => ({ rows: [{ messageId: 'm', subject: 'mail of ' + session.owner, klass: 'x', queue: 'selkea' }] }),
      rowIdOf: () => 'r',
      run: (_p: string, o: any) => { progress = o.onProgress; return new Promise((r) => { finish = r; }); },
    };
    const done = vi.fn();
    const con = refineryConsole(api, { target: host(), prefix: 'mail', onDone: done });
    await settle();
    expect(drawn.items[0].title).toBe('mail of alice');
    const batch = con.run();
    const running = { status: 'running', n: 3, i: 1, step: 'read', subject: 'invoice of alice', counts: { clear: 2 }, rows: [{ rowId: '1', subject: 'invoice of alice', klass: 'x', queue: 'selkea' }] };
    progress(running);
    expect(drawn.figure.now).toBe('invoice of alice');
    change(person(BOB));
    expect([drawn.items, drawn.figure.now, drawn.figure.counts[0].value, con.busy()]).toEqual([[], '', 0, false]);
    await settle();
    progress(running);
    finish({ ...running, status: 'done' });
    expect(await batch).toBeNull();
    expect(drawn.items.map((i: any) => i.title)).toEqual(['mail of bob']);
    expect([done.mock.calls.length, toasts.length]).toEqual([0, 0]);
    con.destroy();
    delete window.AIMEAT.atelier;
  });
});

describe('who the signed-in person is', () => {
  it('isPerson compares the full name, and an account name alone where there is no more', () => {
    const visitor = { owner: 'bob', ghii: 'bob@node-2' };
    const local = { owner: 'bob', ghii: 'bob@node-1' };
    expect([isPerson(visitor, 'bob'), isPerson(visitor, 'bob@node-1'), isPerson(visitor, 'bob@node-2')]).toEqual([false, false, true]);
    expect([isPerson(local, 'bob'), isPerson(local, 'bob@node-1'), isPerson(local, 'bob@node-2')]).toEqual([true, true, false]);
    expect([isPerson({ owner: 'bob' }, 'bob'), isPerson({ owner: 'bob' }, 'bob@node-1'), isPerson({ owner: 'bob' }, 'bob@node-2')]).toEqual([true, true, false]);
    expect([isPerson(null, 'bob'), isPerson(local, ''), isPerson(local, 'helper#bob@node-1'), isPerson({}, 'bob')]).toEqual([false, false, false, false]);
    expect([isPerson(local, 'bob', ''), isPerson(local, 'carol', '')]).toEqual([true, false]);
    expect([fullName('bob'), fullName('bob@node-2'), fullName('ext:quiz'), fullName('')]).toEqual(['bob@node-1', 'bob@node-2', 'ext:quiz', '']);
  });

  it('a visitor with the maker\'s name writes no face of the app', async () => {
    const ref = document.createElement('script');
    ref.id = 'aimeat-app-ref';
    ref.textContent = JSON.stringify({ owner: 'bob', app_id: 'shop.html', app: 'bob/shop.html', tools: [] });
    document.head.appendChild(ref);
    routes['POST /v1/memory'] = () => ok({ version: 1 });
    try {
      change(person('bob@node-2', 'bob'));
      expect((await window.AIMEAT.agentface.publish('# Shop\n', { app: 'shop.html' })).written).toBe(false);
      expect(calls).toEqual([]);
      change(person(BOB));
      expect((await window.AIMEAT.agentface.publish('# Shop\n', { app: 'shop.html' })).written).toBe(true);
    } finally { document.head.removeChild(ref); }
  });

  it('a visitor\'s organisms, their role and the names of the members are not those of the namesake', async () => {
    const { organism } = window.AIMEAT;
    const list = { organisms: [{ id: 'o1', name: 'One', owners: ['bob'], creatorGhii: 'bob' }, { id: 'o2', name: 'Two', owners: ['bob@node-2'], creatorGhii: 'carol' }] };
    routes['GET /v1/organisms'] = () => ok(list);
    routes['GET /v1/organisms/o1/members'] = () => ok({ members: [{ ghii: 'frank@node-1' }, { ghii: 'bob@node-2' }] });
    routes['GET /v1/ghii/frank%40node-1'] = () => ok({ display_name: 'Frank here' });
    routes['GET /v1/ghii/frank%40node-2'] = () => ok({ display_name: 'Frank there' });
    change(person('bob@node-2', 'bob'));
    expect((await organism.organisms()).map((o: any) => o.role)).toEqual(['member', 'owner']);
    await organism.list();
    expect(calls.map((c) => c.at)).toEqual(['GET /v1/organisms?member=bob%40node-2&per_page=100', 'GET /v1/organisms?member=bob%40node-2&per_page=100']);
    expect(await organism.people('o1')).toMatchObject([{ account: 'frank', displayName: 'Frank here' }, { account: 'bob@node-2' }]);
    calls = [];
    change(person(BOB));
    expect((await organism.organisms()).map((o: any) => o.role)).toEqual(['owner', 'member']);
    expect(calls[0]!.at).toContain('member=bob&');
  });
});

describe('agents.cancelTask() and cancelRun()', () => {
  const task = (status: string) => { routes['GET /v1/agents/helper/tasks/t1'] = () => ok({ task: { id: 't1', status } }); };

  it('answer marked: true when the node took the mark', async () => {
    task('active');
    routes['POST /v1/memory'] = () => ok({ version: 1 });
    routes['POST /v1/agents/helper/tasks/t1/pause'] = () => ok({});
    expect(await window.AIMEAT.agents.cancelTask('helper', 't1')).toEqual({ marked: true, native: 'paused' });
    expect(await window.AIMEAT.agents.cancelRun('r1', ['t1', 't2'])).toEqual({ marked: true, count: 2 });
    routes['POST /v1/agents/helper/tasks/t1/pause'] = () => refused('ACCESS_DENIED');
    expect(await window.AIMEAT.agents.cancelTask('helper', 't1')).toEqual({ marked: true, native: null });
  });

  it('say so when only the direct stop worked, and throw when nothing did', async () => {
    task('active');
    routes['POST /v1/memory'] = () => refused('INSUFFICIENT_SCOPE');
    routes['POST /v1/agents/helper/tasks/t1/pause'] = () => ok({});
    expect(await window.AIMEAT.agents.cancelTask('helper', 't1')).toEqual({ marked: false, native: 'paused', refused: 'INSUFFICIENT_SCOPE' });
    routes['POST /v1/agents/helper/tasks/t1/pause'] = () => refused('ACCESS_DENIED');
    await expect(window.AIMEAT.agents.cancelTask('helper', 't1')).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
    await expect(window.AIMEAT.agents.cancelRun('r1', ['t1'])).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
  });
});

describe('a workspace record named after a part of the language', () => {
  it('is a record of its own and changes no other object of the page', async () => {
    routes['GET /v1/organisms/o1/workspace'] = () => ok({
      manifest: { objectTypes: [{ name: 'note', namespace: 'note', schemaRef: 's@1' }, { name: 'constructor', namespace: 'c' }] },
      objects: { note: [{ id: '__proto__', title: 'Fake' }, { id: 'constructor', title: 'Second' }, { id: 'n1', title: 'Third' }] }, drafts: {},
    });
    try {
      const ws = await window.AIMEAT.organism.read('o1', 'w1');
      expect(({} as any).latest).toBeUndefined();
      expect(ws.spaces[0]).toMatchObject({ name: 'note', namespace: 'note', schemaRef: 's@1' });
      expect(ws.spaces[0].items.map((i: any) => [i.id, i.title, i.status])).toEqual([['__proto__', 'Fake', 'published'], ['constructor', 'Second', 'published'], ['n1', 'Third', 'published']]);
      expect(ws.spaces[1]).toMatchObject({ name: 'constructor', namespace: 'c', items: [] });
    } finally { for (const k of ['latest', 'draft', 'value', 'title', 'updatedAt', 'status']) delete (Object.prototype as any)[k]; }
  });
});

describe('refinery.teach() by domain', () => {
  const teach = async (row: any) => {
    let saved: any = null;
    routes['GET /v1/memory/mail.config'] = () => ok({ value: { connectionId: 'c', rules: [] } });
    routes['POST /v1/memory'] = (b) => { saved = b.value; return ok({}); };
    routes['POST /v1/refinery/runs'] = () => ok({ run: { id: 'r', status: 'done', rows: [], counts: {} } });
    await window.AIMEAT.refinery.teach('mail', { messageId: 'm1', ...row }, 'junk');
    return saved.rules[0];
  };
  it('learns what stands after the last @, and nothing from what is no address', async () => {
    expect(await teach({ sender: '"x@bank.example@y"@evil.example' })).toMatchObject({ match: 'domain', value: 'evil.example' });
    expect(await teach({ sender: 'billing@Supplier.example' })).toMatchObject({ value: 'supplier.example' });
    for (const sender of ['', 'mailer-daemon', 'x@', '@bank.example']) await expect(teach({ sender })).rejects.toThrow(/no sender to learn from/);
  });
});
