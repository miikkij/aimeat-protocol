/**
 * @file test/unit/ai-limits-conflict-page.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two screens that save the daily budget and the apps' daily limits (the AI models page
 *   and the older budget panel), run as they are against the real GET and POST /v1/ai/settings: a save made
 *   from settings that changed after the screen read them replaces nothing, the numbers the person typed
 *   stay, and the next press saves them.
 *
 *   The screens' hooks run on a small stand-in for preact/hooks (one component, no browser), and
 *   ai/page.js gives its context back, so the handlers under test are the ones the page calls.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ai-limits-conflict-page.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, round 6).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { aiRouter } from '../../src/routes/ai.js';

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
    /** One render of the component, then the effects it asked for. */
    draw: <T>(component: () => T): T => { at = 0; due = []; const out = component(); for (const run of due) run(); return out; },
    api: {
      useState: (init: unknown) => {
        const c = next(() => ({ v: typeof init === 'function' ? (init as () => unknown)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as (was: unknown) => unknown)(c.v) : v; }];
      },
      useRef: (init: unknown) => next(() => ({ v: { current: init } })).v,
      useCallback: (fn: () => unknown, deps?: unknown[]) => useMemo(() => fn, deps),
      useMemo, useEffect, useLayoutEffect: useEffect,
    },
  };
});
vi.mock('preact/hooks', () => hooks.api);

const EN = JSON.parse(readFileSync(fileURLToPath(new URL('../../locales/en.json', import.meta.url)), 'utf8')) as Record<string, unknown>;
const wordsAt = (key: string): string => String(EN[key] ?? key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], EN) ?? key);
vi.mock('/js/i18n.js', () => ({
  t: (k: string, v: Record<string, unknown> = {}) => Object.entries(v).reduce((s, [n, x]) => s.replaceAll(`{${n}}`, String(x)), wordsAt(k)),
  tOr: (_k: string, f: string) => f, tn: (k: string) => k, tEn: (k: string) => k, getLocale: () => 'en', onLocaleChange: () => () => {}, localText: (v: unknown) => v,
}));
vi.mock('/js/services/auth.js', () => ({ getSession: () => ({ jwt: 'owner-token' }), getNodeUrl: () => '' }));
vi.mock('/views/profile/ai/page.js', () => ({ renderPage: (ctx: unknown) => ctx }));

const live = new EventTarget();
const page = Object.assign(live, { location: { search: '', hash: '', hostname: 'node.test', pathname: '/', href: 'https://node.test/' }, localStorage: { getItem: () => null } });

let node: AiUnitNode;
let inFlight = 0;
let n = 0;
const realFetch = globalThis.fetch;
beforeEach(async () => {
  hooks.reset();
  vi.stubGlobal('window', page);
  vi.stubGlobal('localStorage', page.localStorage);
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    inFlight++;
    try {
      const r = await realFetch(url.startsWith('/') ? `${node.base}${url}` : url, init);
      // A route this small node does not have answers in the envelope, as the node does; the page asks
      // again after an answer that is no JSON.
      return r.headers.get('content-type')?.includes('json') ? r : Response.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, { status: 404 });
    } finally { inFlight--; }
  });
  node = await aiUnitNode({
    nodeId: `aimeat-limits-conflict-${n++}`, routers: (config, storage) => [aiRouter(config, storage)],
    settings: { daily_budget_usd: 5, app_quotas: { notes: { daily_usd: 1 }, mail: { daily_usd: 2 } } },
  });
});
afterEach(async () => { vi.unstubAllGlobals(); await node.close(); });

const stored = async () => (await node.storage.getMemory(node.owner, 'openrouter.settings'))!.value as Record<string, unknown>;
/** A save from a chat, a command or another window: the body carries no version. */
const elsewhere = async (body: Record<string, unknown>) => {
  const r = await realFetch(`${node.base}/v1/ai/settings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(r.status).toBe(200);
};

type VNode = { type?: unknown; props?: Record<string, unknown> & { children?: unknown } };
const nodesOf = (v: unknown): VNode[] => Array.isArray(v) ? v.flatMap(nodesOf)
  : v && typeof v === 'object' ? [v as VNode, ...nodesOf((v as VNode).props?.children)] : [];
const wordsOf = (v: unknown): string => Array.isArray(v) ? v.map(wordsOf).join('')
  : v && typeof v === 'object' ? wordsOf((v as VNode).props?.children) : v == null || v === false ? '' : String(v);

/** A screen as the person uses it. */
interface Screen {
  open(): Promise<void>;
  limits(): Record<string, string>; typeLimit(app: string, value: string): void; saveLimits(): Promise<void>; limitsSaid(): string;
  budget(): string; typeBudget(value: string): void; saveBudget(): Promise<void>; budgetSaid(): string;
}

/** Wait until the page's requests are answered and what they started is done. */
const settled = async () => {
  for (let quiet = 0; quiet < 3;) {
    await new Promise(r => { setTimeout(r, 5); });
    quiet = inFlight ? 0 : quiet + 1;
  }
};

// @ts-expect-error a browser module under public/ with no declaration file
const { default: AiSettingsTab } = await import('../../public/views/profile/ai-tab.js');
// @ts-expect-error a browser module under public/ with no declaration file
const { AiAppsBudgetPanel } = await import('../../public/views/profile/openrouter/budget-panel.js');

interface TabContext {
  caps: Record<string, string>; budgetDraft: string; capsMsg: { text: string } | null; budgetMsg: { text: string } | null;
  setCap(app: string, v: string): void; setBudgetDraft(v: string): void; saveCaps(): Promise<void>; saveBudget(): Promise<void>;
  setCapsEditing(on: boolean): void; setBudgetEditing(on: boolean): void;
}
const tab = (): TabContext => hooks.draw(() => AiSettingsTab({ navigate: () => {}, showToast: () => {} }) as TabContext);
const modelsPage: Screen = {
  open: async () => { tab(); await vi.waitFor(() => { expect(tab().budgetDraft).toBe('5'); }); await settled(); tab().setCapsEditing(true); tab().setBudgetEditing(true); },
  limits: () => tab().caps,
  typeLimit: (app, v) => tab().setCap(app, v),
  saveLimits: async () => { await tab().saveCaps(); await settled(); },
  limitsSaid: () => tab().capsMsg?.text ?? '',
  budget: () => tab().budgetDraft,
  typeBudget: (v) => tab().setBudgetDraft(v),
  saveBudget: async () => { await tab().saveBudget(); await settled(); },
  budgetSaid: () => tab().budgetMsg?.text ?? '',
};

const panel = (): VNode[] => nodesOf(hooks.draw(() => AiAppsBudgetPanel() as unknown));
const LIMIT = `${wordsAt('profile.openrouter.budget.colCap')}: `;
const field = (label: string) => panel().find(v => v.props?.ariaLabel === label)!.props as { value: string; onInput(v: string): void };
const press = async (label: string) => {
  const button = panel().find(v => typeof v.props?.onClick === 'function' && wordsOf(v).trim() === label);
  expect(button, label).toBeDefined();
  await (button!.props!.onClick as () => unknown)();
  await settled();
};
const said = () => panel().filter(v => v.props?.kind === 'message').map(wordsOf).join(' ');
const olderPanel: Screen = {
  open: async () => { panel(); await vi.waitFor(() => { expect(panel().length).toBeGreaterThan(0); }); await settled(); await press(wordsAt('profile.openrouter.budget.change')); },
  limits: () => Object.fromEntries(panel().filter(v => String(v.props?.ariaLabel ?? '').startsWith(LIMIT))
    .map(v => [String(v.props!.ariaLabel).slice(LIMIT.length), String(v.props!.value)])),
  typeLimit: (app, v) => field(`${LIMIT}${app}`).onInput(v),
  saveLimits: () => press(wordsAt('profile.openrouter.budget.saveCaps')),
  limitsSaid: said,
  budget: () => field(wordsAt('profile.openrouter.budget.title')).value,
  typeBudget: (v) => field(wordsAt('profile.openrouter.budget.title')).onInput(v),
  saveBudget: () => press(wordsAt('profile.openrouter.save')),
  budgetSaid: said,
};

describe.each<[string, Screen]>([['the AI models page', modelsPage], ['the older budget panel', olderPanel]])('%s', (_name, screen) => {
  it('a limit set elsewhere after the page read them stays; the typed number stays too, and the next press saves it', async () => {
    await screen.open();
    screen.typeLimit('notes', '3');
    const theirs = { notes: { daily_usd: 1 }, mail: { daily_usd: 0.5 }, maps: { daily_usd: 4 } };
    await elsewhere({ app_quotas: theirs });
    await screen.saveLimits();
    expect((await stored()).app_quotas).toEqual(theirs);
    expect(screen.limitsSaid()).toContain('Nothing was saved');
    expect(screen.limits()).toEqual({ notes: '3', mail: '0.5', maps: '4' });
    await screen.saveLimits();
    expect((await stored()).app_quotas).toEqual({ ...theirs, notes: { daily_usd: 3 } });
  });

  it('a budget set elsewhere after the page read it stays; the typed budget stays too, and the next press saves it', async () => {
    await screen.open();
    expect(screen.budget()).toBe('5');
    screen.typeBudget('7');
    await elsewhere({ daily_budget_usd: 2 });
    await screen.saveBudget();
    expect((await stored()).daily_budget_usd).toBe(2);
    expect(screen.budgetSaid()).toContain('Nothing was saved');
    expect(screen.budget()).toBe('7');
    await screen.saveBudget();
    expect((await stored()).daily_budget_usd).toBe(7);
  });

  it('use kept: with nothing changed elsewhere each save applies at the first press, one after the other', async () => {
    await screen.open();
    screen.typeLimit('notes', '3');
    screen.typeLimit('mail', '');
    await screen.saveLimits();
    expect((await stored()).app_quotas).toEqual({ notes: { daily_usd: 3 } });
    if (screen === modelsPage) tab().setBudgetEditing(true);
    screen.typeBudget('6');
    await screen.saveBudget();
    expect(await stored()).toMatchObject({ daily_budget_usd: 6, app_quotas: { notes: { daily_usd: 3 } } });
  });

  it('use kept: another part of the AI settings changed elsewhere, a model or an agent\'s limit, refuses nothing', async () => {
    await screen.open();
    screen.typeLimit('notes', '3');
    await node.record('openrouter.settings', { ...await stored(), model: 'openai/gpt-4o', agent_quotas: { scout: { daily_usd: 1 } } });
    await screen.saveLimits();
    expect(await stored()).toMatchObject({ model: 'openai/gpt-4o', agent_quotas: { scout: { daily_usd: 1 } }, app_quotas: { notes: { daily_usd: 3 }, mail: { daily_usd: 2 } } });
  });
});

describe('the AI models page, which reads the settings again at each live update', () => {
  const update = async () => { live.dispatchEvent(new Event('aimeat-live-update')); await settled(); };

  it('keeps what the person is typing, and shows the other numbers as they are now', async () => {
    await modelsPage.open();
    modelsPage.typeLimit('notes', '3');
    modelsPage.typeBudget('7');
    await elsewhere({ daily_budget_usd: 2, app_quotas: { notes: { daily_usd: 1 }, mail: { daily_usd: 0.5 } } });
    await update();
    expect(modelsPage.limits()).toEqual({ notes: '3', mail: '0.5' });
    expect(modelsPage.budget()).toBe('7');
    await modelsPage.saveLimits();
    expect((await stored()).app_quotas).toEqual({ notes: { daily_usd: 3 }, mail: { daily_usd: 0.5 } });
  });

  it('Cancel gives the typed numbers up', async () => {
    await modelsPage.open();
    modelsPage.typeLimit('notes', '3');
    modelsPage.typeBudget('7');
    tab().setCapsEditing(false);
    tab().setBudgetEditing(false);
    await update();
    expect({ limits: modelsPage.limits(), budget: modelsPage.budget() }).toEqual({ limits: { notes: '1', mail: '2' }, budget: '5' });
  });
});
