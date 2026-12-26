/**
 * @file unsent-drafts-leave.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Unsent messages leave the browser when the person logs out and when they delete their
 *   account there (Jouni, 2026-12-26). Runs the page modules themselves (services/auth.js, the message
 *   composer, the delete-account section) on a browser store and a sign-in library the test speaks
 *   for. A session that only ended keeps the text, another person's text is never touched, and a save
 *   that comes late writes nothing back. The library's own part is in sdk-auth-session-person.test.ts,
 *   the app's sign-out in sign-out-of-node.test.ts, "Use another account" in use-another-account.test.ts.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/unsent-drafts-leave.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26). Every case with "gone", "nothing" or "takes" in its
 *     name failed before the change.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const api = vi.hoisted(() => ({ erase: (): any => ({ ok: true, data: {} }) }));
vi.mock('/js/api.js', async (importOriginal) => ({ ...(await importOriginal() as object), apiGet: async () => ({ ok: true, data: {} }), apiDelete: async () => api.erase() }));

const g = globalThis as any;
const store = new Map<string, string>();
let events: Record<string, Array<(data?: any) => void>> = {};
let tabEvents: Array<(e: any) => void> = [];
let live: any = null;

const DRAFT = 'aimeat.inbox.draft.c1';
const own = (person: string, base: string) => `aimeat.own|${person}@n1|${base}`;
const tell = (name: string, data?: any) => { for (const fn of events[name] ?? []) fn(data); };

function signIn(owner: string) {
  live = { owner, ghii: `${owner}@n1`, jwt: `jwt-${owner}-${Math.random()}` };
  store.set('aimeat_session', JSON.stringify(live));
  tell('login', live);
}
/** The end of the session as the library makes it: its state goes, then it says why. */
function ends(why?: object) {
  const was = live;
  live = null;
  store.delete('aimeat_session');
  tell('logout', why && { ghii: was?.ghii ?? null, owner: was?.owner ?? null, ...why });
}
const logOut = () => ends({ reason: 'signed_out' });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  store.clear(); events = {}; tabEvents = []; live = null;
  api.erase = () => ({ ok: true, data: {} });
  g.localStorage = {
    get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); },
  };
  g.addEventListener = (type: string, fn: any) => { if (type === 'storage') tabEvents.push(fn); };
  g.window = {
    addEventListener() {}, removeEventListener() {}, innerHeight: 800, location: { origin: 'https://node.test', href: 'https://node.test/v1/profile' },
    AIMEAT: { auth: { on: (n: string, fn: any) => { (events[n] ??= []).push(fn); }, getSession: () => live, logout: async () => { logOut(); } } },
  };
  g.getComputedStyle = () => ({ paddingTop: '0', paddingBottom: '0' });
  store.set(own('bob', DRAFT), 'Bob\'s unsent words');
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  await import('../../public/js/services/auth.js');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete g.addEventListener; delete g.window; });

/** The composer drawn once, with hooks that keep the first state and run no effect. */
async function composer(): Promise<{ value: string; type: (text: string) => void }> {
  vi.doMock('preact/hooks', () => ({
    useState: (v: any) => [typeof v === 'function' ? v() : v, () => {}], useRef: (v: any) => ({ current: v }), useEffect: () => {}, useMemo: (f: any) => f(), useCallback: (f: any) => f,
  }));
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  const { MessageComposer } = await import('../../public/components/MessageComposer.js');
  const tree: any = (MessageComposer as any)({ recipient: 'carol@n1', sendLabel: 'Send', onSend: () => {}, draftKey: DRAFT });
  const find = (n: any): any => {
    if (!n || typeof n !== 'object') return null;
    if (Array.isArray(n)) { for (const c of n) { const hit = find(c); if (hit) return hit; } return null; }
    return n.type === 'textarea' ? n : find(n.props?.children);
  };
  const field = find(tree);
  const target = (value: string) => ({ value, style: {}, scrollHeight: 20 });
  return { value: field.props.value, type: (text) => (field.props.onInput ?? field.props.onChange)({ target: target(text), currentTarget: target(text) }) };
}
const typed = async (text: string) => { const c = await composer(); c.type(text); vi.advanceTimersByTime(500); return c; };
const draftOf = (person: string) => store.get(own(person, DRAFT)) ?? null;

describe('Log out', () => {
  it('the draft is gone, and another person\'s stays', async () => {
    signIn('alice');
    await typed('Alice\'s unsent words');
    store.set(own('alice', 'aimeat.agents-hub.draft.claude'), 'Alice\'s task');
    expect(draftOf('alice')).toBe('Alice\'s unsent words');
    logOut();
    expect([...store.keys()]).toEqual([own('bob', DRAFT)]);
    expect(draftOf('bob')).toBe('Bob\'s unsent words');
    signIn('alice');
    expect((await composer()).value).toBe('');
  });

  it('a late save writes nothing', async () => {
    signIn('alice');
    (await composer()).type('Typed just before');
    logOut();
    vi.advanceTimersByTime(500);
    expect(draftOf('alice')).toBeNull();
  });

  it('the draft is gone also when the node had ended the session a moment before', async () => {
    signIn('alice');
    await typed('Alice\'s unsent words');
    ends({ reason: 'session_ended' });
    logOut();
    expect(draftOf('alice')).toBeNull();
  });

  it('the last opened list is gone; a sent broadcast keeps the way to its results and nothing of its words', async () => {
    signIn('alice');
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { recordRecent, listRecents } = await import('../../public/js/recents.js');
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { writeOwn, readOwn } = await import('../../public/js/person-copies.js');
    recordRecent({ type: 'workspace', id: 'o/w', label: 'Salary talks' });
    writeOwn('aimeat.inbox.broadcasts', JSON.stringify([{ id: 'b1', type: 'poll', title: 'Who gets the raise?', createdAt: '2026-12-01T10:00:00Z' }]));
    logOut();
    expect([...store.values()].join('\n')).not.toMatch(/Salary|raise/);
    signIn('alice');
    expect(listRecents()).toEqual([]);
    expect(JSON.parse(readOwn('aimeat.inbox.broadcasts'))).toEqual([{ id: 'b1', type: 'poll', createdAt: '2026-12-01T10:00:00Z' }]);
  });

  it('in another tab: a late save there writes nothing, and nothing names the person afterwards', async () => {
    signIn('alice');
    const field = await composer();
    // The other tab removed the session and the draft, and this tab still holds its own session.
    store.delete('aimeat_session');
    // The query makes it a second copy of the module, as another tab has one.
    const otherTab = new URL('../../public/js/leave-browser.js', import.meta.url).href + '?tab=2';
    const { leaveBrowser } = await import(/* @vite-ignore */ otherTab);
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const mine = await import('../../public/js/leave-browser.js');
    const written: Array<[string, string]> = [];
    const plain = g.localStorage.setItem;
    g.localStorage.setItem = (k: string, v: string) => { written.push([k, v]); plain(k, v); };
    const here = tabEvents.slice(0, 1);   // this page's own listener, not the other tab's
    leaveBrowser('alice@n1');
    g.localStorage.setItem = plain;
    expect(written.length).toBeGreaterThan(0);
    expect(mine.mayKeep('alice@n1'), 'this tab has not heard of it yet').toBe(true);
    for (const [key, newValue] of written) for (const fn of here) fn({ key, newValue });
    field.type('Typed in the tab that was left open');
    vi.advanceTimersByTime(500);
    expect(draftOf('alice')).toBeNull();
    expect([...store.keys()]).toEqual([own('bob', DRAFT)]);
  });
});

describe('a session that only ended', () => {
  it.each([
    ['the node ended it in the open page', { reason: 'session_ended' }],
    ['a page load found it ended', undefined],
    ['another person signed in', { reason: 'account_changed' }],
  ])('keeps the draft, and the save still on its way: %s', async (_name, why) => {
    signIn('alice');
    await typed('Alice\'s unsent');
    (await composer()).type('Alice\'s unsent words');
    ends(why);
    vi.advanceTimersByTime(500);
    expect(draftOf('alice')).toBe('Alice\'s unsent words');
    signIn('alice');
    expect((await composer()).value).toBe('Alice\'s unsent words');
  });

  it('keeps the draft of somebody who logged out and signed in again before it ended', async () => {
    signIn('alice');
    logOut();
    signIn('alice');
    (await composer()).type('Written after the new sign-in');
    ends({ reason: 'session_ended' });
    vi.advanceTimersByTime(500);
    expect(draftOf('alice')).toBe('Written after the new sign-in');
  });
});

describe('deleting the account', () => {
  /** The delete-account section with its plan read, and the person's yes to the question. */
  async function deleteAccount(): Promise<void> {
    const plan = { confirm: { with: 'password', two_step: false }, apps: [], stays: {}, goes: {} };
    let nth = 0;
    vi.doMock('preact/hooks', () => ({
      useState: (v: any) => [nth++ === 0 ? plan : v, () => {}], useRef: (v: any) => ({ current: v }), useEffect: () => {}, useMemo: (f: any) => f(), useCallback: (f: any) => f, useId: () => 'i', useLayoutEffect: () => {}, useContext: () => null, useReducer: (_r: any, v: any) => [v, () => {}],
    }));
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { useDeleteAccount } = await import('../../public/views/profile/data-wallet/delete-account.js');
    nth = 0;
    let run: () => Promise<void> = async () => {};
    const del = (useDeleteAccount as any)({ session: live, open: true, confirm: (_q: string, yes: any) => { run = yes; }, toast: () => {}, onAccountDeleted: () => {} });
    del.ask();
    await run();
  }
  const kept = () => {
    store.set(own('alice', DRAFT), 'Alice\'s unsent words');
    store.set(own('alice', 'aimeat.recents'), '[{"label":"Salary talks"}]');
    store.set(own('alice', 'aimeat.inbox.broadcasts'), '[{"id":"b1","title":"Alice\'s"}]');
  };

  it('takes everything kept under the person\'s name, and nobody else\'s', async () => {
    signIn('alice');
    kept();
    await deleteAccount();
    expect([...store.keys()]).toEqual([own('bob', DRAFT)]);
  });

  it('takes it also when the node ended the session before the page signed out', async () => {
    signIn('alice');
    kept();
    api.erase = () => { ends({ reason: 'session_ended' }); return { ok: true, data: {} }; };
    await deleteAccount();
    expect([...store.keys()]).toEqual([own('bob', DRAFT)]);
  });

  it('a refused deletion keeps the draft', async () => {
    signIn('alice');
    kept();
    api.erase = () => ({ ok: false, error: { code: 'WRONG_PASSWORD', message: 'no' } });
    await deleteAccount();
    expect(draftOf('alice')).toBe('Alice\'s unsent words');
  });
});
