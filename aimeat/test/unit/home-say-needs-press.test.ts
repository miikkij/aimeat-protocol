/**
 * @file test/unit/home-say-needs-press.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home's three pages that ask an AI model from one sentence: a new goal
 *   (`?new-goal=1&say=`), a new agent (`?new-agent=1&say=`) and an agent's app (`?agent=&new-app=1&say=`).
 *   A model call uses the reader's own AI allowance, so it starts from a press: the home's own buttons, or
 *   the button of the page. An address alone, which anybody can send, opens the page with the sentence
 *   filled in and calls nothing.
 *
 *   The pages run on a small stand-in for preact/hooks, through the real services; the calls to the node
 *   are what the test reads.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 81).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Any = any;
const hooks = vi.hoisted(() => {
  let cells: any[] = [];
  let at = 0;
  let due: Array<() => void> = [];
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const cell = (make: () => any) => { const i = at++; return (cells[i] ??= make()); };
  return {
    reset: () => { cells = []; due = []; },
    render: (component: () => any) => { at = 0; due = []; const out = component(); for (const run of due) run(); return out; },
    api: {
      useState: (init: unknown) => {
        const c = cell(() => ({ v: typeof init === 'function' ? (init as any)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as any)(c.v) : v; }];
      },
      useRef: (v: unknown) => cell(() => ({ current: v })),
      useCallback: (fn: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.fn = fn; c.deps = deps; } return c.fn; },
      useMemo: (make: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.v = make(); c.deps = deps; } return c.v; },
      useEffect: (fn: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; due.push(fn); } },
      useContext: () => null, useReducer: () => [null, () => {}], useLayoutEffect: () => {}, useErrorBoundary: () => [null, () => {}],
      useId: () => 'id', useImperativeHandle: () => {}, useDebugValue: () => {},
    },
  };
});
const node = vi.hoisted(() => ({ asked: [] as string[], session: { owner: 'alice', ghii: 'alice@node.test' } as object | null }));
const call = vi.hoisted(() => async (path: string, opts: { body?: unknown } = {}) => {
  const p = path.split('?')[0];
  if (p === '/v1/ai/complete') {
    node.asked.push(typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    throw Object.assign(new Error('no model'), { code: 'NO_AI' });
  }
  if (p === '/v1/home/agents') return { ok: true, data: { workers: [{ name: 'watcher', display_name: 'Watcher' }], connectors: [], connected: [] } };
  if (p === '/v1/agents') return { ok: true, data: { agents: [] } };
  return { ok: true, data: {} };
});

vi.mock('preact/hooks', () => hooks.api);
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k, tOr: (_k: string, f: string) => f, getLocale: () => 'en', getLang: () => 'en' }));
vi.mock('/js/api.js', () => ({ api: call, apiGet: call, apiPost: (p: string, body: unknown) => call(p, { body }), apiPut: call, apiPatch: call, apiDelete: call }));
vi.mock('/js/services/auth.js', () => ({ openSignIn: () => {}, hasSession: () => true, getSession: () => node.session, getNodeUrl: () => 'https://node.test', authHeaders: () => ({}) }));
vi.mock('/js/use-session.js', () => ({ useSession: () => node.session }));

/** Every element of a page's answer. */
function all(x: Any, out: Any[] = []): Any[] {
  if (Array.isArray(x)) for (const y of x) all(y, out);
  else if (x && typeof x === 'object' && x.props) { out.push(x); for (const v of Object.values(x.props)) if (typeof v === 'object') all(v, out); }
  return out;
}
const textOf = (x: Any): string => (Array.isArray(x) ? x.map(textOf).join('') : x && typeof x === 'object' ? textOf(x.props?.children) : typeof x === 'string' ? x : '');
const button = (page: Any, words: string) => all(page).find((e) => e.props.onClick && textOf(e.props.children).trim() === words);
/** The sentence as the page's own box has it, undefined when the page shows no box. */
const boxed = (page: Any) => all(page).find((e) => e.props.onInput && e.props.rows)?.props.value;

function at(path: string) {
  const url = new URL(path, 'https://node.test');
  vi.stubGlobal('location', url);
  vi.stubGlobal('window', { location: url, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} });
}
async function settle(view: (p: Any) => unknown): Promise<Any> {
  let out: unknown;
  for (let i = 0; i < 14; i++) { out = hooks.render(() => view({ navigate: () => {} })); await new Promise((r) => setTimeout(r, 0)); }
  return out;
}
async function open(file: string, path: string) {
  at(path);
  hooks.reset();
  const mod = await import(`../../public/views/home/${file}.js`);
  return { view: mod.default as (p: Any) => unknown, page: await settle(mod.default) };
}

const SAY = 'Compare our three biggest competitors by Monday';
const q = encodeURIComponent(SAY);
const PAGES: Array<[string, string, string]> = [
  ['goal-new', `/v1/home?new-goal=1&say=${q}`, 'Plan'],
  ['agent-new', `/v1/home?new-agent=1&say=${q}`, 'Show the agent'],
  ['agent-app', `/v1/home?agent=watcher&new-app=1&say=${q}`, 'Show the options'],
];
// @ts-expect-error a browser module under public/ with no declaration file
const press = () => import('/js/services/pressed-sentence.js') as Promise<Any>;

beforeEach(() => { node.asked = []; node.session = { owner: 'alice', ghii: 'alice@node.test' }; });
afterEach(() => { vi.unstubAllGlobals(); });

describe.each(PAGES)('%s', (file, path, words) => {
  it('an address alone fills the box and asks no model; the page\'s own button asks it', async () => {
    const { view, page } = await open(file, path);
    expect(node.asked).toEqual([]);
    expect(boxed(page)).toBe(SAY);
    await button(page, words)!.props.onClick({ preventDefault() {} });
    await settle(view);
    expect(node.asked).toHaveLength(1);
    expect(node.asked[0]).toContain(SAY);
  });

  it('a press on the home asks it at once, one time, and a later link with the same words does not', async () => {
    const { navigateWith } = await press();
    navigateWith((p: string) => at(p), path, SAY);
    await open(file, path);
    expect(node.asked).toHaveLength(1);
    await open(file, path);
    expect(node.asked).toHaveLength(1);
  });

  it('a press for other words does not start the words of the address', async () => {
    const { navigateWith } = await press();
    navigateWith(() => {}, '/v1/home?new-goal=1&say=mine', 'mine');
    const { page } = await open(file, path);
    expect(node.asked).toEqual([]);
    expect(boxed(page)).toBe(SAY);
  });

  it('a person who signs in on the opened page still presses', async () => {
    node.session = null;
    const { view } = await open(file, path);
    node.session = { owner: 'alice', ghii: 'alice@node.test' };
    const page = await settle(view);
    expect(node.asked).toEqual([]);
    expect(boxed(page)).toBe(SAY);
  });
});

it('agent-app: "Suggest" on the agent\'s own page asks with no sentence, and the same address alone does not', async () => {
  const path = '/v1/home?agent=watcher&new-app=1&say=';
  const alone = await open('agent-app', path);
  expect(node.asked).toEqual([]);
  expect(boxed(alone.page)).toBe('');
  const { navigateWith } = await press();
  navigateWith((p: string) => at(p), path, '');
  await open('agent-app', path);
  expect(node.asked).toHaveLength(1);
});
