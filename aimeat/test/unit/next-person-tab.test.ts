/**
 * @file test/unit/next-person-tab.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one person leaves in a browser is not the next person's (security review portion 82):
 *   the tab's own store (an unsent wish, the open place, the password token of a shared page), the memory
 *   page's collection, the hidden link cards of the messages and what the drawn view holds. Runs the page
 *   modules themselves (services/auth.js, leave-browser.js, person-copies.js, cart-store.js) on browser
 *   stores and a sign-in library the test speaks for. A visitor's wish still reaches the account they make,
 *   and the first person finds their part again when they come back without a Log out between.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/next-person-tab.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82; Jouni, 2026-12-26).
 */
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('/js/api.js', () => ({ apiGet: async () => ({ ok: true, data: {} }), apiDelete: async () => ({ ok: true, data: {} }) }));

const g = globalThis as any;
const kept = new Map<string, string>();
const tab = new Map<string, string>();
let events: Record<string, Array<(data?: any) => void>> = {};
let tabEvents: Array<(e: any) => void> = [];
let live: any = null;

const storeOf = (m: Map<string, string>) => ({
  get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null,
  getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, String(v)); }, removeItem: (k: string) => { m.delete(k); },
});
const tell = (name: string, data?: any) => { for (const fn of events[name] ?? []) fn(data); };
function signIn(owner: string) {
  live = { owner, ghii: `${owner}@n1`, jwt: `jwt-${owner}` };
  kept.set('aimeat_session', JSON.stringify(live));
  tell('login', live);
}
/** The end of the session as the library makes it: its state goes, then it says why. */
function ends(reason: string) {
  const was = live;
  live = null;
  kept.delete('aimeat_session');
  tell('logout', { reason, ghii: was?.ghii ?? null, owner: was?.owner ?? null });
}

/** Everything a tab holds that opens something or shows words of the person. */
const OPEN = {
  'aimeat.wish': 'Help me resign', 'aimeat.pwv.st.org1.ws1': 'share-token', 'aimeat.ws.openId': 'org1', 'aimeat.ws.org1.ws1.search': 'salary',
  'aimeat.landing.builder': '{"idea":"x"}', 'aimeat.agents.open': 'claude', 'aimeat.inbox.open': 'c1', 'aimeat-profile-tab': '{"tabId":"memory"}', 'aimeat.home-task.alice': 't1',
};
const fill = () => { for (const [k, v] of Object.entries(OPEN)) tab.set(k, v); };
const opened = () => Object.fromEntries([...tab].filter(([k]) => k in OPEN));

beforeEach(async () => {
  vi.resetModules();
  kept.clear(); tab.clear(); events = {}; tabEvents = []; live = null;
  g.localStorage = storeOf(kept);
  g.sessionStorage = storeOf(tab);
  g.addEventListener = (type: string, fn: any) => { if (type === 'storage') tabEvents.push(fn); };
  g.window = {
    addEventListener() {}, removeEventListener() {}, location: { origin: 'https://node.test', href: 'https://node.test/' },
    AIMEAT: { auth: { on: (n: string, fn: any) => { (events[n] ??= []).push(fn); }, getSession: () => live } },
  };
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  await import('../../public/js/services/auth.js');
});
afterEach(() => { delete g.addEventListener; delete g.window; delete g.sessionStorage; });

describe('this tab', () => {
  it('holds nothing of the person after a Log out', () => {
    signIn('alice');
    fill();
    tab.set('aimeat.projector', 'stays');
    ends('signed_out');
    expect(opened()).toEqual({});
    signIn('bob');
    expect(opened()).toEqual({});
    expect([...tab.values()].join()).not.toContain('resign');
    expect(tab.get('aimeat.projector')).toBe('stays');
  });

  it('gives nothing to another person who signs in with no Log out before, and all of it back to the first', () => {
    signIn('alice');
    fill();
    ends('account_changed');
    signIn('bob');
    expect(opened()).toEqual({});
    tab.set('aimeat.wish', 'Bob\'s wish');
    ends('session_ended');
    signIn('alice');
    expect(opened()).toEqual(OPEN);
    ends('session_ended');
    signIn('bob');
    expect(opened()).toEqual({ 'aimeat.wish': 'Bob\'s wish' });
  });

  it('a visitor\'s wish goes on to the account they sign in to, also over a token renewal', () => {
    tab.set('aimeat.wish', 'A shop for my drums');
    signIn('carol');
    expect(tab.get('aimeat.wish')).toBe('A shop for my drums');
    live = { ...live, jwt: 'jwt-2' };
    tell('session-updated', live);
    expect(tab.get('aimeat.wish')).toBe('A shop for my drums');
  });

  it('what a person made since is not replaced by what was put away', () => {
    signIn('alice');
    tab.set('aimeat.wish', 'old');
    ends('session_ended');
    tab.set('aimeat.wish', 'new');
    signIn('alice');
    expect(tab.get('aimeat.wish')).toBe('new');
    expect([...tab.values()]).not.toContain('old');
  });

  it('follows a Log out in another tab, and leaves the tab of somebody else alone', () => {
    signIn('alice');
    fill();
    kept.delete('aimeat_session');
    for (const fn of tabEvents) fn({ key: 'aimeat.left', newValue: JSON.stringify({ person: 'bob@n1' }) });
    expect(opened()).toEqual(OPEN);
    for (const fn of tabEvents) fn({ key: 'aimeat.left', newValue: JSON.stringify({ person: 'alice@n1' }) });
    expect(opened()).toEqual({});
  });
});

describe('the keys that name the account', () => {
  const NAMES = ['aimeat-agent-order:al', 'aimeat-agent-seen:al', 'aimeat-agent-groups-collapsed:al', 'aimeat-agent-fold:al:card', 'aimeat.home.initialized.al'];
  it('how the agents page looks stays at a Log out and goes with the account, and a longer name keeps its own', async () => {
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { leaveBrowser } = await import('../../public/js/leave-browser.js');
    for (const k of NAMES) { kept.set(k, '["claude"]'); kept.set(k.replace(/([:.])al(?=:|$)/, '$1alice'), '["helper"]'); }
    kept.set('aimeat.mem.cart.al', '[1]');
    leaveBrowser('al@n1');
    expect(kept.has('aimeat.mem.cart.al')).toBe(false);
    expect(NAMES.every((k) => kept.has(k))).toBe(true);
    leaveBrowser('al@n1', { account: true });
    expect(NAMES.some((k) => kept.has(k))).toBe(false);
    expect([...kept.keys()].filter((k) => k.includes('alice'))).toHaveLength(NAMES.length);
  });
});

describe('the memory page\'s collection', () => {
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  const cart = () => import('../../public/views/profile/memory-tab/cart-store.js');
  const ITEM = [{ kind: 'memory', key: 'salary.2026' }];

  it('is there after a reload, not for the next person, and gone after a Log out', async () => {
    signIn('alice');
    const { cartKey, loadCart, saveCart } = await cart();
    const key = cartKey();
    saveCart(key, ITEM);
    expect(loadCart('alice')).toEqual(ITEM);
    ends('session_ended');
    signIn('bob');
    expect(loadCart('bob')).toEqual([]);
    ends('session_ended');
    signIn('alice');
    ends('signed_out');
    saveCart(key, ITEM);
    expect([...kept.values()].join()).not.toContain('salary');
  });

  it('takes over what was kept under the old key once, and keeps nothing for nobody', async () => {
    kept.set('aimeat.mem.cart.alice', JSON.stringify(ITEM));
    const { cartKey, loadCart, saveCart } = await cart();
    expect(loadCart(undefined)).toEqual([]);
    saveCart(cartKey(), ITEM);
    expect(kept.size).toBe(1);
    signIn('alice');
    expect(loadCart('alice')).toEqual(ITEM);
    expect(kept.has('aimeat.mem.cart.alice')).toBe(false);
  });
});

describe('the hidden link cards of the messages', () => {
  it('are kept under the person\'s own key, an old list for whom the browser is', async () => {
    kept.set('aimeat.inbox.linkcard.dismissed', '["m1::https://clinic.example/alice"]');
    kept.set('aimeat_session', JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: 'j' }));
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { readOwn } = await import('../../public/js/person-copies.js');
    expect(kept.has('aimeat.inbox.linkcard.dismissed')).toBe(false);
    signIn('alice');
    expect(readOwn('aimeat.inbox.linkcard.dismissed')).toContain('clinic.example');
    ends('signed_out');
    expect([...kept.values()].join()).not.toContain('clinic.example');
  });
});

describe('the drawn view', () => {
  it('starts anew for another person, and stays for the same one', async () => {
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { nextTurn } = await import('../../public/js/use-session.js');
    const turns = (people: string[]) => people.reduce((all: any[], p) => [...all, nextTurn(all.at(-1), p)], [{ person: '', turn: 0 }]).slice(1).map((x) => x.turn);
    expect(turns(['', 'alice@n1', 'alice@n1', '', 'alice@n1'])).toEqual([0, 0, 0, 0, 0]);
    expect(turns(['alice@n1', '', 'bob@n1', 'bob@n1', 'alice@n1'])).toEqual([0, 0, 1, 1, 2]);
  });
});
