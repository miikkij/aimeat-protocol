/**
 * @file test/unit/atelier-next-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One open page with the kit's blocks, two people after each other (security review
 *   portion 84). What a block drew, read or kept for alice is not bob's: the content of requires(), the
 *   people in a personPicker, the filter in use in savedFilters, the read marks of notices({ from }), the
 *   member list of membersAdmin, joinRequest and accessState, and the workspace that the blocks without
 *   a picker follow. A language change and a renewed session of the same person change nothing on the page.
 *
 *   FIRST FAIL: against the kit before the change, bob sees what alice's session drew or read, and a block
 *   whose answer comes late is drawn twice.
 * @usage cd aimeat && pnpm exec vitest run test/unit/atelier-next-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

declare const document: any;
declare const window: any;
declare const localStorage: any;

const BLOCK = { app: 'lent-items', what: 'x', usedFor: 'y', kinds: {
  loan: { label: 'Loan', store: 'app', why: 'x', title: 'thing', fields: { thing: { type: 'text', label: 'Thing' }, due: { type: 'date', label: 'Due' } } },
} };
const LOANS = [{ id: 'a', thing: 'Tent', due: '2026-12-01' }, { id: 'b', thing: 'Boat', due: '2026-12-02' }];

let restore: () => void;
let kit: any;
let model: any;
let i18n: any;
let session: any;
/** What each person's own memory holds, by "who key". */
let memory: Map<string, any>;
let open: any[];
const handlers: Record<string, Array<() => void>> = {};
const emit = (name: string) => { for (const f of (handlers[name] || []).slice()) f(); };

const person = (name: string) => ({ owner: name, ghii: name + '@stub-node', jwt: 'j' });
const who = () => (session ? session.ghii : '');
/** As auth/session.js install() does it: another person's session ends and the new one starts in one turn. */
const signIn = (name: string) => {
  if (session && session.owner !== name) { session = null; emit('logout'); }
  session = person(name);
  emit('login');
};
const signOut = () => { session = null; emit('logout'); };

const all = (root: any): any[] => [root, ...(root.children || []).flatMap(all)];
const part = (root: any, name: string) => all(root).filter((n) => n.attrs && n.attrs['data-ak-part'] === name);
const texts = (nodes: any[]) => nodes.map((n) => n.textContent);
const click = (n: any) => n.dispatchEvent({ type: 'click', bubbles: true });
const type = (n: any, value: string) => { n.value = value; n.dispatchEvent({ type: 'input', bubbles: true }); };
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0)); };
const mount = () => { const h = document.createElement('div'); document.body.appendChild(h); return h; };
/** A promise the test answers when it wants. */
const later = () => { let go: (v?: any) => void = () => {}; const p = new Promise<any>((r) => { go = r; }); return { p, go }; };
const keep = <T>(h: T): T => { open.push(h); return h; };

// Node's own Event locks currentTarget, which the stub's bubbling sets.
const NativeEvent = (globalThis as any).Event;

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  (globalThis as any).Event = class { type: string; bubbles: boolean; constructor(t: string, init?: any) { this.type = t; this.bubbles = !!(init && init.bubbles); } };
  const find = document.getElementById.bind(document);
  document.getElementById = (id: string) => (id === 'aimeat-model' ? { textContent: JSON.stringify(BLOCK) } : find(id));
  session = null;
  window.AIMEAT = {
    auth: {
      getSession: () => session,
      on: (ev: string, fn: () => void) => { (handlers[ev] ||= []).push(fn); },
      off: (ev: string, fn: () => void) => { handlers[ev] = (handlers[ev] || []).filter((f) => f !== fn); },
    },
  };
  const lib = '../../src/static/sdk-libs/';
  const files = ['atelier/dialog.js', 'atelier/requires.js','atelier/person-picker.js', 'atelier/saved-filters.js', 'atelier/bound.js', 'atelier/members.js', 'atelier/workspace-team.js', 'atelier/workspace-picker.js', 'atelier/workspace-choice.js'];
  kit = Object.assign({}, ...(await Promise.all(files.map((f) => import(lib + f)))));
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { appModel } = await import('../../src/static/sdk-libs/data/model.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ i18n } = await import('../../src/static/sdk-libs/atelier/i18n.js'));
  model = appModel({}, { load: async () => ({ loan: LOANS.map((r) => ({ ...r })) }), save: async (_k: string, r: any) => r, remove: async () => {} });
  await model.loan.load();
});
afterAll(() => { (globalThis as any).Event = NativeEvent; delete (globalThis as any).AIMEAT; restore(); });

beforeEach(async () => {
  open = [];
  memory = new Map();
  localStorage.clear();
  i18n.setLang('en');
  const auth = window.AIMEAT.auth;
  window.AIMEAT = {
    auth,
    data: {
      getEntry: async (key: string) => { const at = who() + ' ' + key; return memory.has(at) ? { value: structuredClone(memory.get(at)), version: 1 } : null; },
      patch: async (key: string, patch: any) => { const at = who() + ' ' + key; memory.set(at, { items: { ...(memory.get(at)?.items || {}), ...patch.items } }); },
    },
  };
  signIn('alice');
  await settle();
});
afterEach(async () => {
  open.forEach((h) => h.destroy());
  for (const n of [...document.body.children]) document.body.removeChild(n);
  document.activeElement = document.body;
  signOut();
  await settle();
  vi.restoreAllMocks();
});

describe('requires()', () => {
  const area = (needs: string[], more = {}) => {
    const h = mount();
    const drawn: string[] = [];
    const r = keep(kit.requires({ target: h, needs, app: 'alice/notes.html', render: (el: any, ctx: any) => {
      const name = ctx.session ? ctx.session.owner : 'guest';
      drawn.push(name);
      el.appendChild(Object.assign(document.createElement('article'), { textContent: 'notes of ' + name }));
    }, ...more }));
    return { h, r, drawn, shows: () => texts(all(h).filter((n) => n.tagName === 'ARTICLE')) };
  };

  it.each([['session'], ['online'], ['member:use']])('draws the content again for the next person (%s)', async (need) => {
    const me = { isOwner: false, member: true };
    window.AIMEAT.iam = { me: () => me, init: async () => me, can: () => true };
    const a = area([need]);
    await settle();
    expect(a.shows()).toEqual(['notes of alice']);
    signIn('bob');
    await settle();
    expect(a.shows()).toEqual(['notes of bob']);
    expect(a.drawn).toEqual(['alice', 'bob']);
    expect(a.r.state()).toBe('ready');
  });

  it('takes the content away at once, also while a need is still being read', async () => {
    const wait = later();
    let answer: Promise<any> = Promise.resolve();
    window.AIMEAT.ai = { capabilities: async () => { await answer; return { capabilities: { text: { on: true } } }; } };
    const a = area(['ai']);
    await settle();
    expect(a.shows()).toEqual(['notes of alice']);
    answer = wait.p;
    signIn('bob');
    expect(a.shows()).toEqual([]);
    wait.go();
    await settle();
    expect(a.shows()).toEqual(['notes of bob']);
  });

  it('leaves the content alone for the same person, and for a guest who signs in', async () => {
    const a = area(['session']);
    await settle();
    signIn('alice');
    i18n.setLang('fi');
    await settle();
    expect(a.drawn).toEqual(['alice']);

    signOut();
    const b = area(['online']);
    await settle();
    expect(b.drawn).toEqual(['guest']);
    signIn('bob');
    await settle();
    expect(b.drawn).toEqual(['guest']);
  });
});

describe('personPicker', () => {
  let books: Record<string, any>;
  let reads: string[];
  beforeEach(() => {
    reads = [];
    books = {
      'alice@stub-node': [{ account: null, displayName: 'Pia Lind', email: 'pia@example.com' }],
      'bob@stub-node': [{ account: 'carol', displayName: 'Carol Aho', email: null }],
    };
    window.AIMEAT.iam = { people: async () => { reads.push(who()); return books[who()] || []; } };
  });
  const names = (p: any) => texts(part(p.el, 'pick'));

  it('lists the address book of the person who is signed in, and closes the list of the one before', async () => {
    const p = keep(kit.personPicker({ target: mount() }));
    p.input.focus();
    await settle();
    expect(names(p).join()).toContain('pia@example.com');
    signIn('bob');
    expect(names(p)).toEqual([]);
    expect(part(p.el, 'suggest')[0].hidden).toBe(true);
    p.input.focus();
    await settle();
    expect(names(p).length).toBe(1);
    expect(names(p)[0]).toContain('Carol Aho');
  });

  it('drops an answer that the session before asked for', async () => {
    const slow = later();
    books['alice@stub-node'] = slow.p;
    const p = keep(kit.personPicker({ target: mount() }));
    p.input.focus();
    await settle();
    signIn('bob');
    p.input.focus();
    slow.go([{ account: null, displayName: 'Pia Lind', email: 'pia@example.com' }]);
    await settle();
    expect(names(p).join()).toContain('Carol Aho');
    expect(names(p).join()).not.toContain('Pia');
  });

  it('takes a person picked from the list out of the field for the next person, and keeps what was typed', async () => {
    const heard: string[] = [];
    const p = keep(kit.personPicker({ target: mount(), onInput: (t: string) => heard.push(t) }));
    p.input.focus();
    await settle();
    click(part(p.el, 'pick')[0]);
    expect(p.value()).toBe('pia@example.com');
    signOut();
    signIn('alice');
    expect(p.value()).toBe('pia@example.com');
    signIn('bob');
    expect(p.value()).toBe('');
    expect(heard).toEqual(['pia@example.com', '']);
    type(p.input, 'dave');
    signIn('alice');
    expect(p.value()).toBe('dave');
  });

  it('reads nothing again for the same person, and stops listening in destroy()', async () => {
    const before = (handlers.login || []).length;
    const p = kit.personPicker({ target: mount() });
    p.input.focus();
    await settle();
    signIn('alice');
    p.input.dispatchEvent({ type: 'click', bubbles: true });
    type(p.input, 'pi');
    await settle();
    expect(names(p).length).toBe(1);
    expect(reads).toEqual(['alice@stub-node']);
    p.destroy();
    expect((handlers.login || []).length).toBe(before);
  });
});

describe('confirm()', () => {
  const asked = () => document.querySelectorAll('dialog').filter((d: any) => d.open !== false && d.isConnected);
  const ask = () => {
    const said: boolean[] = [];
    kit.confirm({ title: 'Remove Sam?', tone: 'danger' }).then((yes: boolean) => said.push(yes));
    return said;
  };

  it.each([['another person signs in', () => signIn('bob')], ['the person signs out', signOut]])('closes with "no" when %s', async (_when, change) => {
    const said = ask();
    expect(asked().length).toBe(1);
    change();
    expect(asked().length).toBe(0);
    await settle();
    expect(said).toEqual([false]);
  });

  it('stays open for the same person and for a guest who signs in, and takes the answer', async () => {
    signOut();
    const said = ask();
    signIn('alice');
    signIn('alice');
    i18n.setLang('fi');
    await settle();
    expect(asked().length).toBe(1);
    expect(said).toEqual([]);
    click(asked()[0].querySelector('[data-ak-action="confirm"]'));
    await settle();
    expect(said).toEqual([true]);
    expect(asked().length).toBe(0);
  });

  it('stops listening once it is answered', async () => {
    const before = handlers.login!.length;
    const said = ask();
    expect(handlers.login!.length).toBeGreaterThan(before);
    click(asked()[0].querySelector('[data-ak-action="cancel"]'));
    await settle();
    expect(said).toEqual([false]);
    expect(handlers.login!.length).toBe(before);
  });
});

describe('savedFilters', () => {
  const KEY = 'lent-items.filters.loan';
  const TENTS = { join: 'and', rules: [{ field: 'thing', op: 'contains', value: 'ten' }] };
  const BOATS = { join: 'and', rules: [{ field: 'thing', op: 'contains', value: 'boa' }] };
  const make = async (more = {}) => {
    const seen = model.loan.view();
    const s = keep(kit.savedFilters({ target: mount(), from: seen, ...more }));
    await settle();
    return { s, seen, ids: () => seen.items().map((r: any) => r.id) };
  };
  beforeEach(() => {
    memory.set('alice@stub-node ' + KEY, { items: { f1: { name: 'Tents of alice', rules: TENTS } } });
    memory.set('bob@stub-node ' + KEY, { items: { f2: { name: 'Boats of bob', rules: BOATS } } });
  });

  it('takes the filter in use away with the person, and lists the next one\'s own', async () => {
    const told: any[] = [];
    const { s, seen, ids } = await make({ onChange: (f: any) => told.push(f && f.name) });
    s.use('f1');
    expect(ids()).toEqual(['a']);
    signIn('bob');
    expect(s.value()).toBe(null);
    await settle();
    expect(s.value()).toBe(null);
    expect(seen.filtered).toBeFalsy();
    expect(ids()).toEqual(['a', 'b']);
    expect(told).toEqual(['Tents of alice', null]);
    expect(s.el.textContent).not.toContain('alice');
    s.use('f2');
    expect(ids()).toEqual(['b']);
  });

  it('closes the open editor, and does not list what the person before was still saving', async () => {
    let answer: Promise<any> = Promise.resolve();
    const lists: Record<string, any[]> = {};
    const store = { list: async () => { const mine = lists[who()] || []; await answer; return mine; }, save: async () => { await answer; }, remove: async () => {} };
    const { s } = await make({ store });
    const menu = () => { click(part(s.el, 'button')[0]); const box = document.querySelectorAll('.ak-menu').pop(); return { labels: texts(all(box).filter((n) => n.attrs?.role === 'menuitem')), pick: (id: string) => click(all(box).find((n) => n.attrs?.['data-ak-id'] === id)) }; };
    menu().pick('new');
    const box = document.querySelectorAll('dialog').pop();
    type(part(box, 'name-field')[0], 'Mine only');
    part(box, 'value').concat(all(box).filter((n) => n.tagName === 'INPUT')).slice(0, 1).forEach((n: any) => type(n, 'ten'));
    const slow = later();
    answer = slow.p;
    click(box.querySelector('[data-ak-action="save"]'));
    expect(s.value()?.name).toBe('Mine only');
    menu().pick('edit');
    expect(document.querySelectorAll('dialog').length).toBeGreaterThan(0);
    signIn('bob');
    expect(document.querySelectorAll('dialog').filter((d: any) => d.open !== false && d.isConnected).length).toBe(0);
    const listed = later();
    answer = listed.p;
    slow.go();
    await settle();
    expect(s.value()).toBe(null);
    expect(menu().labels.join()).not.toContain('Mine only');
    listed.go();
    await settle();
  });

  it('closes the question about a deletion for the next person, and keeps it for the same one', async () => {
    const { s } = await make();
    s.use('f1');
    const asked = () => document.querySelectorAll('dialog').filter((d: any) => d.open !== false && d.isConnected);
    const ask = () => { click(part(s.el, 'button')[0]); click(all(document.querySelectorAll('.ak-menu').pop()).find((n) => n.attrs?.['data-ak-id'] === 'delete')); };
    ask();
    await settle();
    expect(asked().length).toBe(1);
    signIn('alice');
    await settle();
    expect(asked().length).toBe(1);
    signIn('bob');
    expect(asked().length).toBe(0);
    await settle();
    expect(memory.get('alice@stub-node ' + KEY).items.f1.name).toBe('Tents of alice');
    // The next person's own deletion is asked and done.
    s.use('f2');
    ask();
    await settle();
    click(asked()[0].querySelector('[data-ak-action="confirm"]'));
    await settle();
    expect(memory.get('bob@stub-node ' + KEY).items.f2).toBeFalsy();
    expect(s.value()).toBe(null);
  });

  it('keeps the filter in use for the same person', async () => {
    const { s, ids } = await make();
    s.use('f1');
    signIn('alice');
    i18n.setLang('fi');
    await settle();
    expect(s.value()).toMatchObject({ id: 'f1', saved: true });
    s.use(BOATS);
    signIn('alice');
    await settle();
    expect(s.value()).toMatchObject({ id: null, rules: BOATS });
    expect(ids()).toEqual(['b']);
  });
});

describe('notices({ from })', () => {
  const list = () => { const h = mount(); return { h, n: keep(kit.notices({ target: h, from: [{ from: model.loan, at: 'due' }] })) }; };
  const unread = (h: any) => all(h).filter((n) => /ak-notices__item--/.test(n.attrs?.class || '') && /is-unread/.test(n.attrs.class)).length;
  const markAll = (h: any) => click(all(h).find((n) => /ak-notices__markall/.test(n.attrs?.class || '')));

  it('keeps what was read for the person who read it', async () => {
    const { h, n } = list();
    await settle();
    expect(unread(h)).toBe(2);
    markAll(h);
    expect(unread(h)).toBe(0);
    signIn('bob');
    await settle();
    expect(unread(h)).toBe(2);
    markAll(h);
    n.destroy();
    open = [];
    signIn('alice');
    await settle();
    const again = list();
    await settle();
    expect(unread(again.h)).toBe(0);
    signIn('carol');
    await settle();
    expect(unread(again.h)).toBe(2);
  });

  it('gives the marks from before to nobody, and takes them out of the browser', async () => {
    localStorage.setItem('ak.read.lent-items.notices', JSON.stringify(['loan/a/', 'loan/b/']));
    const { h } = list();
    await settle();
    expect(unread(h)).toBe(2);
    expect(localStorage.getItem('ak.read.lent-items.notices')).toBe(null);
  });

  it('keeps the marks over a renewed session and another language, and stops listening in destroy()', async () => {
    const before = (handlers.login || []).length;
    const { h, n } = list();
    await settle();
    markAll(h);
    signIn('alice');
    i18n.setLang('fi');
    await settle();
    expect(unread(h)).toBe(0);
    n.destroy();
    open = [];
    expect((handlers.login || []).length).toBe(before);
  });
});

describe('the members blocks', () => {
  let me: Record<string, any>;
  let state: () => Promise<any>;
  const STATE = {
    roles: { member: ['use'], admin: ['use', 'manage'] }, requests: [], seen: {}, invites: [],
    members: [{ owner: 'robin', displayName: 'Robin Aho', role: 'member' }],
  };
  beforeEach(() => {
    me = {
      'alice@stub-node': { isOwner: true, member: false, role: 'owner' },
      'bob@stub-node': { isOwner: false, member: true, role: 'member' },
      'carol@stub-node': { isOwner: false, member: true, role: 'admin', canManage: true },
    };
    state = async () => STATE;
    window.AIMEAT.iam = {
      me: () => me[who()] || null, init: async () => me[who()], can: () => !!me[who()],
      admin: async (op: string) => (op === 'state' ? state() : { ok: true }),
      invite: async () => ({ invited: true }), people: async () => [], suggestRole: () => 'member', request: async () => ({}),
    };
  });

  it('membersAdmin does not draw an answer that belongs to the person before', async () => {
    const slow = later();
    state = () => slow.p;
    const h = mount();
    keep(kit.members({ target: h, app: 'alice/club.html' }));
    await settle();
    signIn('bob');
    await settle();
    expect(h.textContent).toContain('Only the owner of this app manages its members.');
    slow.go(STATE);
    await settle();
    expect(h.textContent).not.toContain('Robin');
    expect(part(h, 'tabs')).toEqual([]);
  });

  it('membersAdmin draws one list when the language changes during the read', async () => {
    const slow = later();
    state = () => slow.p;
    const h = mount();
    keep(kit.members({ target: h, app: 'alice/club.html' }));
    i18n.setLang('fi');
    i18n.setLang('en');
    slow.go(STATE);
    await settle();
    expect(part(h, 'tabs').length).toBe(1);
    expect(part(h, 'roster').length).toBe(1);
  });

  it('membersAdmin does not tell a manager what the owner searched for or had just done', async () => {
    const h = mount();
    keep(kit.members({ target: h, app: 'alice/club.html' }));
    await settle();
    type(part(h, 'search')[0], 'robin');
    const slow = later();
    window.AIMEAT.iam.invite = () => slow.p;
    type(part(h, 'input')[0], 'pia@example.com');
    click(all(part(h, 'add')[0]).filter((n) => n.tagName === 'BUTTON')[0]);
    signIn('carol');
    await settle();
    expect(part(h, 'search')[0].value || part(h, 'search')[0].attrs.value || '').toBe('');
    slow.go({ invited: true });
    await settle();
    expect(part(h, 'tabs').length).toBe(1);
    expect(h.textContent).not.toContain('pia@example.com');
  });

  it('membersAdmin asks for nothing in the next person\'s name when they answer the question', async () => {
    const calls: string[] = [];
    const answer = later();
    window.AIMEAT.atelier = { confirm: () => answer.p };
    window.AIMEAT.iam.admin = async (op: string) => { if (op === 'state') return STATE; calls.push(who() + ' ' + op); return { ok: true }; };
    const h = mount();
    keep(kit.members({ target: h, app: 'alice/club.html' }));
    await settle();
    click(all(part(h, 'roster')[0]).filter((n) => n.tagName === 'BUTTON').pop());
    signIn('carol');
    await settle();
    answer.go(true);
    await settle();
    expect(calls).toEqual([]);
  });

  it('accessState and joinRequest are drawn once for the next person', async () => {
    const drawn: string[] = [];
    const area = mount();
    keep(kit.accessState({ target: area, app: 'alice/club.html', cap: 'use', render: () => drawn.push(who()) }));
    await settle();
    expect(drawn).toEqual(['alice@stub-node']);
    signIn('bob');
    await settle();
    expect(drawn).toEqual(['alice@stub-node', 'bob@stub-node']);

    const ask = mount();
    keep(kit.joinRequest({ target: ask, app: 'alice/club.html' }));
    await settle();
    signIn('dave');
    me['dave@stub-node'] = { isOwner: false, member: false };
    await settle();
    expect(part(ask, 'status').length).toBe(1);
    expect(part(ask, 'send').length).toBe(1);
  });

  it('joinRequest does not say to the next person that the one before is a member', async () => {
    const slow = later();
    let first = true;
    // The price list is read for everybody who is not a member yet.
    me['bob@stub-node'] = { isOwner: false, member: false, requested: { state: 'pending', at: '2026-12-20T08:00:00Z' } };
    me['dave@stub-node'] = { isOwner: false, member: false };
    window.AIMEAT.iam.membership = { finish: async () => null, status: async () => { if (first) { first = false; await slow.p; } return { for_sale: [] }; } };
    signIn('bob');
    const ask = mount();
    keep(kit.joinRequest({ target: ask, app: 'alice/club.html' }));
    await settle();
    signIn('dave');
    await settle();
    slow.go();
    await settle();
    expect(ask.textContent).not.toContain('2026-12-20');
    expect(part(ask, 'send').length).toBe(1);
  });
});

describe('workspaceTeam of one workspace', () => {
  let calls: string[];
  let reads: number;
  let slow: ReturnType<typeof later> | null;
  let h: any;
  const PEOPLE = { members: [{ account: 'sam', displayName: 'Sam Koski', role: 'viewer' }], requests: [] };
  const call = (name: string) => async (_org: string, ws: string, account: string) => { calls.push([who().split('@')[0], name, ws, account].join(' ')); if (slow) await slow.p; return {}; };
  const button = (label: string) => all(h).find((n) => n.tagName === 'BUTTON' && n.textContent === label);
  const openTab = async (label: string) => { click(all(h).find((n) => n.attrs?.role === 'tab' && n.textContent.startsWith(label))); await settle(); };
  const team = async (more = {}) => { h = mount(); keep(kit.workspaceTeam({ target: h, org: 'o', ws: 'w1', ...more })); await settle(); };
  beforeEach(() => {
    calls = [];
    reads = 0;
    slow = null;
    window.AIMEAT.organism = { access: async () => { reads++; return PEOPLE; }, grant: call('grant'), revoke: call('revoke'), decide: call('decide'), members: async () => [] };
  });

  it('says nothing of what the person before did, and does not draw again for it', async () => {
    await team();
    await openTab('Invite');
    type(part(h, 'input')[0], 'kim');
    slow = later();
    click(button('Add'));
    await settle();
    signIn('bob');
    await settle();
    const before = reads;
    slow.go();
    await settle();
    expect(calls).toEqual(['alice grant w1 kim']);
    expect(part(h, 'notice')).toEqual([]);
    expect(reads).toBe(before);
    expect(h.textContent).not.toContain('kim');
  });

  it('shows the next person no name that was typed, and opens on the first tab', async () => {
    await team();
    await openTab('Invite');
    type(part(h, 'input')[0], 'kim');
    slow = null;
    window.AIMEAT.organism.grant = async () => { throw new Error('refused'); };
    click(button('Add'));
    await settle();
    expect(part(h, 'input')[0].value).toBe('kim');
    signIn('bob');
    await settle();
    expect(part(h, 'people').length).toBe(1);
    await openTab('Invite');
    expect(part(h, 'input')[0].value || '').toBe('');
  });

  it('removes nobody in the next person\'s name when they answer the question', async () => {
    const answer = later();
    window.AIMEAT.atelier = { confirm: () => answer.p };
    await team();
    click(button('Remove'));
    signIn('bob');
    await settle();
    answer.go(true);
    await settle();
    expect(calls).toEqual([]);
  });

  it('gives no further role in the next person\'s name', async () => {
    await team({ inviteInto: 'w1:viewer:One, w2:viewer:Two' });
    await openTab('Invite');
    type(part(h, 'input')[0], 'kim');
    slow = later();
    click(part(h, 'inviteGo')[0]);
    await settle();
    signIn('bob');
    slow.go();
    await settle();
    expect(calls).toEqual(['alice grant w1 kim']);
  });

  it('goes on for the same person over a renewed session', async () => {
    const answer = later();
    window.AIMEAT.atelier = { confirm: () => answer.p };
    await team({ inviteInto: 'w1:viewer:One, w2:viewer:Two' });
    await openTab('Invite');
    type(part(h, 'input')[0], 'kim');
    slow = later();
    click(part(h, 'inviteGo')[0]);
    await settle();
    signIn('alice');
    slow.go();
    await settle();
    expect(calls).toEqual(['alice grant w1 kim', 'alice grant w2 kim']);
    expect(part(h, 'notice').length).toBe(1);
    await openTab('People');
    click(button('Remove'));
    signIn('alice');
    answer.go(true);
    await settle();
    expect(calls.pop()).toBe('alice revoke w1 sam');
  });
});

describe('a block that follows the app\'s workspace', () => {
  let chosen: Record<string, any>;
  let opened: string[];
  let seq = 0;
  let app = '';
  beforeEach(() => {
    app = 'next-person-app-' + (++seq);
    opened = [];
    chosen = { 'alice@stub-node': { orgId: 'org-1', wsId: 'ws-alice' }, 'bob@stub-node': { orgId: 'org-1', wsId: 'ws-bob' } };
    window.AIMEAT.organism = {
      recall: async (_app: string, o: any) => { const c = chosen[who()]; return c && c.private ? (o.private ? c : null) : c || null; },
      remember: async (_app: string, c: any) => { chosen[who()] = c; return c; },
      organisms: async () => [{ id: 'org-1', name: 'Shop team', role: 'member' }],
      findOrCreateWorkspace: async () => ({ orgId: 'org-1', wsId: 'ws-alice', name: 'CRM' }),
      workspaces: async () => [],
      access: async (_org: string, ws: string) => { opened.push(who() + ' ' + ws); return { members: [], requests: [] }; },
      grant: async () => ({}), revoke: async () => ({}), decide: async () => ({}),
    };
  });

  it('opens on the workspace the next person chose, not on the one before', async () => {
    keep(kit.workspaceTeam({ target: mount(), app }));
    await settle();
    expect(opened).toEqual(['alice@stub-node ws-alice']);
    signIn('bob');
    await settle();
    expect(opened).toEqual(['alice@stub-node ws-alice', 'bob@stub-node ws-bob']);
  });

  it('waits when the next person has chosen none, beside a picker and in a block made later', async () => {
    delete chosen['bob@stub-node'];
    const pick = mount();
    const h = mount();
    keep(kit.workspacePicker({ target: pick, app, name: 'CRM' }));
    keep(kit.workspaceTeam({ target: h, app }));
    await settle();
    expect(opened).toEqual(['alice@stub-node ws-alice']);
    signIn('bob');
    await settle();
    expect(part(h, 'wait').length).toBe(1);
    const second = mount();
    keep(kit.workspaceTeam({ target: second, app }));
    await settle();
    expect(part(second, 'wait').length).toBe(1);
    expect(opened).toEqual(['alice@stub-node ws-alice']);
    // The same workspace, chosen by bob himself, opens in both.
    click(part(part(pick, 'orgs')[0], 'use')[0]);
    await settle();
    expect(opened.slice(1)).toEqual(['bob@stub-node ws-alice', 'bob@stub-node ws-alice']);
  });

  it('does not say that the app is private because the person before chose that', async () => {
    chosen = { 'alice@stub-node': { private: true } };
    const h = mount();
    keep(kit.workspacePicker({ target: mount(), app, name: 'CRM', allowPrivate: true }));
    keep(kit.workspaceTeam({ target: h, app }));
    await settle();
    expect(part(h, 'private').length).toBe(1);
    signIn('bob');
    await settle();
    expect(part(h, 'private').length).toBe(0);
    expect(part(h, 'wait').length).toBe(1);
  });

  it('does not open on a choice that was read for the person before', async () => {
    const slow = later();
    chosen = { 'alice@stub-node': slow.p };
    const h = mount();
    keep(kit.workspaceTeam({ target: h, app }));
    await settle();
    signIn('bob');
    slow.go({ orgId: 'org-1', wsId: 'ws-alice' });
    await settle();
    expect(opened).toEqual([]);
    expect(part(h, 'wait').length).toBe(1);
  });

  it('stays as it is for the same person', async () => {
    const h = mount();
    keep(kit.workspaceTeam({ target: h, app }));
    await settle();
    const block = part(h, 'root')[0];
    signIn('alice');
    i18n.setLang('fi');
    await settle();
    expect(part(h, 'root')[0]).toBe(block);
  });

  it('the picker does not show the name that the person before had typed', async () => {
    chosen = {};
    const pick = mount();
    keep(kit.workspacePicker({ target: pick, app, name: 'CRM' }));
    await settle();
    window.AIMEAT.organism.findOrCreateWorkspace = async () => { throw new Error('refused'); };
    const field = () => all(part(pick, 'create')[0]).find((n) => n.tagName === 'INPUT');
    field().value = 'Alice and partners';
    click(part(pick, 'createGo')[0]);
    await settle();
    expect(field().value).toBe('Alice and partners');
    signIn('bob');
    await settle();
    expect(field().value).toBe('');
  });
});
