/**
 * @file test/unit/import-notes-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person reads after importing a workspace or a whole shared place in the browser:
 *   what became of the permission to use AI and of the classifications, in the words of locales/en.json,
 *   in a dialog the person closes. With nothing to tell the page says "imported" and opens the place, as
 *   it always did. public/views/profile/organisms/import-notes.js, drawn by workspace-list.js and
 *   organisms-tab.js.
 * @structure hooks and node stubs · importing through each page · the two pages · the sentences
 * @usage cd aimeat && pnpm exec vitest run test/unit/import-notes-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => {
  type Cell = { v?: unknown; deps?: unknown[] };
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
    reset: () => { cells = []; },
    /** One render of the page, then the effects it asked for. */
    draw: <T>(component: () => T): T => {
      at = 0; due = [];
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

// The same flatten + interpolation contract as public/js/i18n.js, over the real en.json.
vi.mock('/js/i18n.js', async () => {
  const { readFileSync } = await import('node:fs');
  const flatten = (obj: Record<string, unknown>, prefix = ''): Record<string, string> => Object.entries(obj).reduce<Record<string, string>>((out, [k, v]) => {
    const key = prefix ? `${prefix}.${k}` : k;
    return Object.assign(out, v && typeof v === 'object' && !Array.isArray(v) ? flatten(v as Record<string, unknown>, key) : { [key]: String(v) });
  }, {});
  const dict = flatten(JSON.parse(readFileSync(new URL('../../locales/en.json', import.meta.url), 'utf-8')));
  const t = (key: string, vars: Record<string, unknown> = {}) => Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), dict[key] ?? key);
  return { t, tOr: (k: string, f: string) => dict[k] ?? f, tn: (k: string) => k, tEn: t, getLocale: () => 'en', onLocaleChange: () => () => {}, localText: (v: unknown) => v };
});
vi.mock('/js/api.js', async (importOriginal) => ({
  ...(await importOriginal() as object),
  authHeaders: () => ({}),
  // The person's shared places, the imported one among them.
  apiGet: async (path: string) => ({ ok: true, data: path === '/v1/organisms/tab' ? { mine: [{ id: 'org-new', name: 'Harbour', members: ['alice'], creatorGhii: 'alice' }], public: [] } : {} }),
  apiPost: async () => ({ ok: true, data: {} }), apiPut: async () => ({ ok: true, data: {} }),
}));

vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} });
vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });

let answer: { status: number; body: unknown };
beforeEach(() => {
  hooks.reset();
  vi.stubGlobal('localStorage', { length: 0, key: () => null, getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem() {}, removeItem() {} });
  vi.stubGlobal('window', Object.assign(new EventTarget(), {
    location: { search: '', hash: '', hostname: 'node.test', pathname: '/', href: 'https://node.test/' }, localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), setTimeout, clearTimeout,
  }));
  vi.stubGlobal('document', { addEventListener() {}, removeEventListener() {}, documentElement: { lang: 'en' } });
  vi.stubGlobal('fetch', async (url: string) => {
    const mine = /\/import$/.test(url);
    return { ok: !mine || answer.status < 400, status: mine ? answer.status : 200, headers: new Headers(), json: async () => (mine ? answer.body : { ok: true, data: {} }), text: async () => '{}' };
  });
});
afterEach(() => vi.unstubAllGlobals());

// @ts-expect-error a browser module under public/ with no declaration file
const { WorkspaceList } = await import('../../public/views/profile/organisms/workspace-list.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { default: OrganismsTab } = await import('../../public/views/profile/organisms-tab.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { ImportNotes } = await import('../../public/views/profile/organisms/import-notes.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { FileDrop } = await import('../../public/components/FileDrop.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { Modal } = await import('../../public/components/Modal.js');

type VNode = { type?: unknown; props?: Record<string, any> };
/** Every node of what was drawn, also those handed over in a prop (a dialog's footer). */
const nodesOf = (v: unknown): VNode[] => Array.isArray(v) ? v.flatMap(nodesOf)
  : v && typeof v === 'object' ? [v as VNode, ...Object.values((v as VNode).props ?? {}).flatMap(p => (p && typeof p === 'object' ? nodesOf(p) : []))] : [];
/** The words a person reads: every child that is text, and the names of the boxes. */
const wordsOf = (v: unknown): string => {
  if (Array.isArray(v)) return v.map(wordsOf).filter(Boolean).join(' ');
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  const p = (v as VNode | null)?.props;
  return p ? [p.title, p.name, p.children, p.footer].map(wordsOf).filter(Boolean).join(' ') : '';
};
const settled = async () => { for (let i = 0; i < 8; i++) await new Promise(r => { setImmediate(r); }); };

let toasts: string[] = [];
let opened: string[] = [];
/** One page with an import in it: how it is drawn, and which place is open after it. */
const PAGES = {
  'a workspace': {
    draw: () => hooks.draw(() => WorkspaceList({ org: { id: 'org1', name: 'Harbour' }, showToast: (m: string) => toasts.push(m), onOpen: (ws: string) => opened.push(ws), onCount: () => {}, creating: false, onCreating: () => {} })),
    made: { ws: 'ws-new' }, id: 'ws-new', said: 'Workspace imported',
    isOpen: () => opened.includes('ws-new'),
  },
  'a shared place': {
    draw: () => hooks.draw(() => OrganismsTab({ session: { owner: 'alice', ghii: 'alice@n' }, showToast: (m: string) => toasts.push(m), onStats: () => {} })),
    made: { organism_id: 'org-new' }, id: 'org-new', said: 'Shared place imported',
    // The list with its import field gives way to the place.
    isOpen: () => !nodesOf(PAGES['a shared place'].draw()).some(v => v.type === FileDrop),
  },
} as const;
type Page = (typeof PAGES)[keyof typeof PAGES];

const importOn = async (page: Page, carried?: unknown[]) => {
  toasts = []; opened = [];
  answer = { status: 201, body: { ok: true, data: { ...page.made, ...(carried ? { carried } : {}) } } };
  page.draw();
  await settled();
  const { onFiles, onChange } = nodesOf(page.draw()).find(v => v.type === FileDrop)!.props!;
  const files = [{ name: 'backup.zip' }];
  if (onFiles) onFiles(files); else onChange({ target: { files, value: 'backup.zip' } });
  await settled();
};
/** The dialog as the page draws it now, or null. */
const dialogOn = (page: Page) => {
  const notes = nodesOf(page.draw()).find(v => v.type === ImportNotes);
  const drawn = notes ? ImportNotes(notes.props) : null;
  return nodesOf(drawn).find(v => v.type === Modal && v.props!.open) ?? null;
};
const NONE = { allow: 'none', programs: [], given_by: 'Erin Buyer', until: null, ended: false };
const told = { ws: 'ws-new', name: 'Offers', permission: { state: 'set', rule: NONE } };

describe.each(Object.entries(PAGES))('importing %s', (_what, page) => {
  it('shows what became of the permission, and opens the place when the person says so', async () => {
    await importOn(page, [told]);
    const dialog = dialogOn(page)!;
    expect(dialog).not.toBeNull();
    expect(wordsOf(dialog)).toContain(page.said);
    expect(wordsOf(dialog)).toContain('Offers');
    expect(wordsOf(dialog)).toContain('No AI may have the material.');
    expect(page.isOpen()).toBe(false);
    nodesOf(dialog.props!.footer).find(v => v.props?.onClick)!.props!.onClick();
    expect(dialogOn(page)).toBeNull();
    expect(page.isOpen()).toBe(true);
  });

  it('closes without opening the place', async () => {
    await importOn(page, [told]);
    dialogOn(page)!.props!.onClose();
    expect(dialogOn(page)).toBeNull();
    expect(page.isOpen()).toBe(false);
  });

  it('with nothing to tell says that it was imported and opens the place at once', async () => {
    await importOn(page);
    expect(dialogOn(page)).toBeNull();
    expect(toasts).toContain(page.said);
    expect(page.isOpen()).toBe(true);
  });
});

describe('the sentences', () => {
  const read = (...carried: unknown[]) => wordsOf(ImportNotes({ title: 'Imported', carried, onOpen: () => {}, onClose: () => {} }));
  const permission = (p: Record<string, unknown>) => read({ ws: 'w', name: 'Offers', permission: p });

  it('a permission that came along: who gave it, and its last day', () => {
    const words = permission({ state: 'set', rule: { ...NONE, allow: 'named', programs: ['claude-code'], until: '2099-06-30' } });
    expect(words).toContain('claude-code');
    expect(words).toContain('Erin Buyer');
    expect(words).toContain('2099');
  });

  it('one that allows less than the backup says so', () => {
    expect(permission({ state: 'narrowed', rule: NONE })).toContain('less than in the backup');
    expect(permission({ state: 'set', rule: NONE })).not.toContain('less than in the backup');
  });

  it('where the whole place\'s permission holds, both are told', () => {
    const words = permission({ state: 'place_holds', rule: { ...NONE, allow: 'approved' }, here: NONE });
    expect(words).toContain('No AI may have the material.');
    expect(words).toContain('has approved may have the material');
  });

  it('one the person may not write down: what the backup said, what holds here and whom to ask', () => {
    const words = permission({ state: 'not_set', rule: NONE, here: null, ask: ['dave', 'erin'] });
    expect(words).toContain('No AI may have the material.');
    expect(words).toContain('dave, erin');
    expect(words).toMatch(/nothing (here )?limits/i);
    expect(permission({ state: 'not_set', rule: NONE, here: { ...NONE, allow: 'local' }, ask: ['dave'] })).toContain('own machine');
  });

  it('an ended one says that no AI gets the material', () => {
    expect(permission({ state: 'set', rule: { ...NONE, allow: 'approved', until: '2020-01-31', ended: true } })).toMatch(/ended on .*2020/);
  });

  it('the classifications: how many had one, and that they stayed behind', () => {
    const words = read({ ws: 'w', name: 'Offers', labels: { items: 7, workspace: false } });
    expect(words).toContain('7');
    expect(words).toMatch(/classif/i);
    expect(read({ ws: 'w', name: 'Offers', labels: { items: 0, workspace: true } })).not.toContain('0');
  });

  it('several places each have their own name', () => {
    const words = read(told, { ws: 'w2', name: 'Decisions', labels: { items: 2, workspace: false } });
    expect(words).toContain('Offers');
    expect(words).toContain('Decisions');
  });
});
