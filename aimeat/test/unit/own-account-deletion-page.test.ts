/**
 * @file test/unit/own-account-deletion-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The section "Delete my account" of the Data Wallet page, run as it is (its hook, its rows and
 *   the contact picker in them) on a small stand-in for preact/hooks, with no browser:
 *   - who an app is given to is sent as the person chose or typed it, so an address of another server or an
 *     email address never becomes the account here with the same first part;
 *   - the question names who gets each app;
 *   - a choice for an app that is gone is not sent;
 *   - what a deletion does is read one read at a time, also while live events come.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-account-deletion-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => {
  type Cell = { v?: unknown; deps?: unknown[] };
  /** The state of each component drawn, by the name the test gives it. */
  const all = new Map<string, Cell[]>();
  let cells: Cell[] = [];
  let at = 0;
  let due: (() => unknown)[] = [];
  const next = (first: () => Cell): Cell => { const i = at++; return (cells[i] ??= first()); };
  const moved = (c: Cell, deps?: unknown[]): boolean => {
    const same = !!c.deps && !!deps && deps.every((d, i) => Object.is(d, c.deps![i]));
    c.deps = deps ?? undefined;
    return !same;
  };
  const useMemo = (make: () => unknown, deps?: unknown[]) => { const c = next(() => ({})); if (moved(c, deps)) c.v = make(); return c.v; };
  const useEffect = (run: () => unknown, deps?: unknown[]) => { if (moved(next(() => ({})), deps)) due.push(run); };
  return {
    reset: () => { all.clear(); },
    /** One render of the component `name`, then the effects it asked for. */
    draw: <T>(name: string, component: () => T): T => {
      if (!all.has(name)) all.set(name, []);
      cells = all.get(name)!; at = 0; due = [];
      const out = component();
      for (const run of due) run();
      return out;
    },
    api: {
      useState: (init: unknown) => {
        const c = next(() => ({ v: typeof init === 'function' ? (init as () => unknown)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as (was: unknown) => unknown)(c.v) : v; }];
      },
      useRef: (init: unknown) => next(() => ({ v: { current: init } })).v,
      useCallback: (fn: () => unknown, deps?: unknown[]) => useMemo(() => fn, deps),
      useMemo, useEffect, useLayoutEffect: useEffect, useId: () => 'i', useContext: () => null,
      useReducer: (_r: unknown, v: unknown) => [v, () => {}],
    },
  };
});
vi.mock('preact/hooks', () => hooks.api);

const EN = JSON.parse(readFileSync(fileURLToPath(new URL('../../locales/en.json', import.meta.url)), 'utf8')) as Record<string, string>;
vi.mock('/js/i18n.js', () => ({
  t: (k: string, v: Record<string, unknown> = {}) => Object.entries(v).reduce((s, [n, x]) => s.replaceAll(`{${n}}`, String(x)), EN[k] ?? k),
  tOr: (_k: string, f: string) => f, tn: (k: string) => k, tEn: (k: string) => k, getLocale: () => 'en', onLocaleChange: () => () => {}, localText: (v: unknown) => v,
}));

const api = vi.hoisted(() => ({
  get: [] as string[], deleted: [] as Array<Record<string, any>>,
  answer: async (_path: string): Promise<any> => ({ ok: true, data: {} }),
  erase: (): any => ({ ok: true, data: {} }),
}));
vi.mock('/js/api.js', async (importOriginal) => ({
  ...(await importOriginal() as object),
  apiGet: (path: string) => { api.get.push(path); return api.answer(path); },
  apiDelete: async (_path: string, body: Record<string, any>) => { api.deleted.push(body); return api.erase(); },
}));

const row = (filename: string) => ({ app_id: `id-${filename}`, filename, will: 'delete', chosen: false, other_users: { any: false }, why: '' });
const planOf = (...files: string[]) => ({
  owner: 'alice', apps: files.map(row), organisms_handed_on: [], legal_records: 'keep', only_operator: false, export: null,
  goes: { memory_records: 1, files: 0, agents: 0, organism_memberships: 0 }, stays: { places: [], other: [] }, confirm: { with: 'password', two_step: false },
});
const CONTACTS = [{ contact_id: 'bob@other-node', kind: 'ghii', display_name: 'Bob' }, { contact_id: 'carol@this-node', kind: 'ghii', display_name: 'Carol' }];
const PREVIEW = '/v1/owners/alice/erasure';
const previews = () => api.get.filter(p => p === PREVIEW).length;

let live = new EventTarget();
let plan = planOf('notes.html', 'memo.html');
beforeEach(() => {
  hooks.reset();
  live = new EventTarget();
  vi.stubGlobal('window', Object.assign(live, {
    location: { search: '', hash: '', hostname: 'node.test', pathname: '/', href: 'https://node.test/' }, localStorage: { getItem: () => null },
    setTimeout, clearTimeout,
  }));
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} });
  api.get = []; api.deleted = [];
  plan = planOf('notes.html', 'memo.html');
  api.answer = async (path) => ({ ok: true, data: path === PREVIEW ? plan : path.startsWith('/v1/contacts') ? { contacts: CONTACTS } : {} });
  api.erase = () => ({ ok: false, error: { code: 'WRONG_PASSWORD', message: 'no' } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

// @ts-expect-error a browser module under public/ with no declaration file
const { useDeleteAccount, secDeleteAccount } = await import('../../public/views/profile/data-wallet/delete-account.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { ContactPicker } = await import('../../public/components/ContactPicker.js');

type VNode = { type?: unknown; props?: Record<string, any> & { children?: unknown } };
/** Every node of what was drawn, also those handed over in a prop (a row's `below`). */
const nodesOf = (v: unknown): VNode[] => Array.isArray(v) ? v.flatMap(nodesOf)
  : v && typeof v === 'object' ? [v as VNode, ...Object.values((v as VNode).props ?? {}).flatMap(p => (p && typeof p === 'object' ? nodesOf(p) : []))] : [];

/** Let what the page started finish: nothing here waits for a network or a disk. */
const settled = async () => { for (let i = 0; i < 5; i++) await new Promise(r => { setImmediate(r); }); };

let asked: { question: string; yes: () => Promise<void> } | null = null;
const section = () => hooks.draw('section', () => useDeleteAccount({
  session: { owner: 'alice' }, open: true, toast: () => {}, onAccountDeleted: () => {},
  confirm: (question: unknown, yes: () => Promise<void>) => { asked = { question: String(question), yes }; },
})) as Record<string, any>;
const opened = async () => { asked = null; section(); await settled(); expect(section().plan).not.toBeNull(); };
/** Press "Delete my account" and yes: what the page sent, or null when it asked nothing. */
const pressDelete = async () => { section().ask(); if (!asked) return null; await asked.yes(); return api.deleted.at(-1)!; };

/** The picker of the one app that is given, drawn with the props the section gives it. */
const picker = () => {
  const page = nodesOf(secDeleteAccount({ del: section(), folds: { 'dw-delete': true }, toggleFold: () => {}, goToPart: () => {} }, '07'));
  const found = page.filter(v => v.type === ContactPicker);
  expect(found).toHaveLength(1);
  return hooks.draw('picker', () => nodesOf(ContactPicker(found[0]!.props)));
};
const field = () => picker().find(v => v.type === 'input')!.props!;

describe('who an app is given to', () => {
  it.each([['bob@other-node', 'a contact on another server'], ['carol@this-node', 'a contact here']])('%s picked from the contacts (%s) is sent whole', async (id) => {
    await opened();
    section().choose('notes.html', { will: 'give' });
    field().onFocus();
    await settled();
    const suggestion = picker().find(v => v.type === 'button' && nodesOf(v).some(c => c.props?.children === id));
    expect(suggestion).toBeDefined();
    suggestion!.props!.onMouseDown({ preventDefault() {} });
    expect((await pressDelete())?.apps).toEqual({ 'notes.html': { give: id } });
  });

  it.each(['bob@example.com', 'bob@other-node', 'bob'])('%s typed is sent as typed', async (typed) => {
    await opened();
    section().choose('notes.html', { will: 'give' });
    field().onInput({ target: { value: ` ${typed} ` } });
    expect((await pressDelete())?.apps).toEqual({ 'notes.html': { give: typed } });
  });

  it('the question names who gets each app, and only the account when none is given', async () => {
    await opened();
    section().ask();
    expect(asked!.question).toBe('Delete the account alice now? This cannot be undone.');
    section().choose('notes.html', { will: 'give', to: 'bob@this-node' });
    section().choose('memo.html', { will: 'operator' });
    section().ask();
    expect(asked!.question).toContain('Delete the account alice now?');
    expect(asked!.question).toContain('New owner of notes.html: bob@this-node');
    expect(asked!.question).not.toContain('memo.html');
  });

  it('with nobody chosen nothing is asked and the page says which app', async () => {
    await opened();
    section().choose('notes.html', { will: 'give', to: ' ' });
    expect(await pressDelete()).toBeNull();
    expect(section().msg).toContain('notes.html');
  });
});

describe('a choice for an app that is gone', () => {
  it('is not sent, and the choice for the app that is left is', async () => {
    await opened();
    section().choose('notes.html', { will: 'operator' });
    section().choose('memo.html', { will: 'operator' });
    plan = planOf('memo.html');
    api.erase = () => ({ ok: false, error: { code: 'APP_NOT_FOUND', message: 'no such app' } });
    await pressDelete();
    // The server named an app that is gone: the page reads the list again by itself.
    await settled();
    expect(section().plan.apps).toHaveLength(1);
    expect((await pressDelete())?.apps).toEqual({ 'memo.html': 'operator' });
  });
});

describe('what a deletion does, read again after live events', () => {
  const event = () => live.dispatchEvent(new CustomEvent('aimeat-live-update', { detail: { domains: new Set(['apps']) } }));

  it('events while the first answer is waiting give one more read, after it, with what is there then', async () => {
    vi.useFakeTimers();
    let open = 0, most = 0;
    api.answer = async () => {
      open++; most = Math.max(most, open);
      const now = plan;
      await new Promise(r => { setTimeout(r, 5000); });
      open--;
      return { ok: true, data: now };
    };
    section();
    await vi.advanceTimersByTimeAsync(100);
    for (let i = 0; i < 3; i++) { event(); await vi.advanceTimersByTimeAsync(1000); }
    plan = planOf('notes.html', 'memo.html', 'new.html');
    await vi.advanceTimersByTimeAsync(120_000);
    expect({ reads: previews(), most }).toEqual({ reads: 2, most: 1 });
    expect(section().plan.apps.map((a: { filename: string }) => a.filename)).toContain('new.html');
  });

  it('on a busy server it reads at most twice a minute, and the first event is answered at once', async () => {
    vi.useFakeTimers();
    section();
    await vi.advanceTimersByTimeAsync(10);
    event();
    await vi.advanceTimersByTimeAsync(3000);
    expect(previews()).toBe(2);
    for (let i = 0; i < 60; i++) { event(); await vi.advanceTimersByTimeAsync(1000); }
    expect(previews()).toBeLessThanOrEqual(4);
  });
});
