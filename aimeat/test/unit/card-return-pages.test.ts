/**
 * @file test/unit/card-return-pages.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The three pages of the node that Stripe's card page returns to: the join page of an app,
 *   Get apps and the Packages page. The node often completes the checkout from Stripe's own notice before
 *   the page comes back, and answers the page that it is not open. Each page then says what the checkout
 *   holds: a purchase that was completed is said as paid, one that is being completed as such and with
 *   nothing on sale beside it, and one that was cancelled or lapsed with what became of the payment.
 *   The address is cleaned when the node has answered (public/js/services/packages.js finishCheckout).
 *
 *   The pages run on a small stand-in for preact/hooks, through the real service and the real words' keys.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 56).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Fn = (...a: any[]) => any;
const hooks = vi.hoisted(() => {
  let cells: any[] = [];
  let at = 0;
  let due: Array<() => void> = [];
  const same = (a: unknown[] | undefined, b: unknown[] | undefined) => !!a && !!b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const cell = (make: () => any) => { const i = at++; return (cells[i] ??= make()); };
  const useCallback = (fn: any, deps?: unknown[]) => {
    const c = cell(() => ({}));
    if (!same(c.deps, deps)) { c.fn = fn; c.deps = deps; }
    return c.fn;
  };
  return {
    reset: () => { cells = []; due = []; },
    /** One render, and then the effects whose dependencies changed. */
    render: (component: () => any) => { at = 0; due = []; const out = component(); for (const run of due) run(); return out; },
    api: {
      useState: (init: unknown) => {
        const c = cell(() => ({ v: typeof init === 'function' ? (init as any)() : init }));
        return [c.v, (v: unknown) => { c.v = typeof v === 'function' ? (v as any)(c.v) : v; }];
      },
      useRef: (v: unknown) => cell(() => ({ current: v })),
      useCallback,
      useMemo: (make: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.v = make(); c.deps = deps; } return c.v; },
      useEffect: (fn: any, deps?: unknown[]) => { const c = cell(() => ({})); if (!same(c.deps, deps)) { c.deps = deps; due.push(fn); } },
    },
  };
});
const node = vi.hoisted(() => ({ calls: [] as string[], routes: {} as Record<string, () => any> }));
const call = vi.hoisted(() => async (path: string, opts: { method?: string } = {}) => {
  const key = `${opts.method ?? 'GET'} ${path.split('?')[0]}`;
  node.calls.push(key);
  const answer = node.routes[key]?.() ?? { ok: false, status: 404, error: { code: 'NOT_FOUND', message: `no route ${key}` } };
  if (answer instanceof Error) throw answer;
  // As /js/api.js: a refusal is thrown with its code, its status and the envelope.
  if (!answer.ok) throw Object.assign(new Error('the words of the code'), { code: answer.error.code, status: answer.status, response: answer });
  return answer;
});
const session = vi.hoisted(() => ({ owner: 'alice', ghii: 'alice@node.test', roles: ['owner'] }));

vi.mock('preact/hooks', () => hooks.api);
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k, getLocale: () => 'en' }));
vi.mock('/js/api.js', () => ({
  api: call, apiGet: (p: string) => call(p), apiPost: (p: string) => call(p, { method: 'POST' }),
  apiPut: call, apiPatch: call, apiDelete: call,
}));
vi.mock('/js/services/auth.js', () => ({ showLoginModal: () => true, getSession: () => session, getNodeUrl: () => 'https://node.test', authHeaders: () => ({}) }));
vi.mock('/js/use-session.js', () => ({ useSession: () => session }));
vi.mock('/lib/live-updates.js', () => ({ onLiveUpdate: () => () => {} }));
vi.mock('/components/AskPage.js', () => ({ AskPage: 'ask' }));
vi.mock('/components/Action.js', () => ({ Action: 'action', Loud: 'loud' }));
vi.mock('/components/Note.js', () => ({ Note: 'note' }));
vi.mock('/components/TextField.js', () => ({ TextField: 'text', TextArea: 'area' }));
vi.mock('/components/Modal.js', () => ({ useConfirm: () => ({ confirm() {}, ConfirmUI: null }) }));
vi.mock('/views/profile/packages/page.js', () => ({ renderPage: () => null }));
vi.mock('../../public/views/profile/packages/page.js', () => ({ renderPage: () => null }));

const COMPLETE = 'POST /v1/commerce/checkout-sessions/cs-1/complete';
const READ = 'GET /v1/commerce/checkout-sessions/cs-1';
const MEMBERSHIP = 'GET /v1/apps/bob/club.html/membership';

/** The node says the checkout is not open; a read of it says `session`. */
function notOpen(held: Record<string, unknown>) {
  node.routes[COMPLETE] = () => ({ ok: false, status: 409, error: { code: 'SESSION_NOT_OPEN', message: `Checkout session is ${String(held.status)}. The words of the node.` } });
  node.routes[READ] = () => ({ ok: true, data: { session: { id: 'cs-1', ...held } } });
}
function at(href: string) {
  const url = new URL(href, 'https://node.test');   // A page may give the address without its origin.
  vi.stubGlobal('location', url);
  const win = { location: url, addEventListener() {}, removeEventListener() {}, history: { state: null, replaceState: (_s: unknown, _t: string, to: string) => { at(to); } } };
  vi.stubGlobal('window', win);
  vi.stubGlobal('history', win.history);
}
const here = () => (globalThis as { location?: URL }).location!.href;

/** Render until nothing more happens, and answer the last output. */
async function settle(component: () => unknown): Promise<unknown> {
  let out: unknown;
  for (let i = 0; i < 12; i++) {
    out = hooks.render(component);
    await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}
/** Every text and every component type in what a page answered. */
function read(x: unknown): string {
  if (x === null || x === undefined || typeof x === 'boolean') return '';
  if (Array.isArray(x)) return x.map(read).join(' ');
  if (typeof x !== 'object') return String(x);
  const v = x as { type?: unknown; props?: Record<string, unknown> };
  return `<${String(v.type)}> ${Object.values(v.props ?? {}).filter(p => typeof p !== 'function').map(read).join(' ')}`;
}

beforeEach(() => {
  hooks.reset();
  node.calls = [];
  node.routes = {
    [COMPLETE]: () => ({ ok: true, data: { session: { id: 'cs-1', status: 'completed' } } }),
    'GET /v1/package-catalogue': () => ({ ok: true, data: { packages: [] } }),
    'GET /v1/packages/tab': () => ({ ok: true, data: {} }),
    [MEMBERSHIP]: () => ({ ok: true, data: {
      name: 'Club', seller: { name: 'bob' }, for_sale: [{ role: 'member', amount: 4_900_000, currency: 'EUR', days: 30, renews: true, buy_here: true }],
      guest: { open: false }, me: { is_owner: false, member: null },
    } }),
  };
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the join page of an app', () => {
  const PAGE = 'https://node.test/v1/app-join?app=bob%2Fclub.html';
  const open = async (back = '&aimeat_checkout=cs-1&stripe_session=cs_test_1') => {
    at(PAGE + back);
    // @ts-expect-error a browser module under public/ with no declaration file
    const { default: AppJoin } = await import('../../public/views/app-join.js');
    return read(await settle(() => (AppJoin as Fn)()));
  };

  it('a purchase that is being completed says so and offers no second one', async () => {
    notOpen({ status: 'completing' });
    const page = await open();
    expect(page).toContain('Your payment is being completed.');
    expect(page).not.toContain('Buy membership');
    expect(here()).toBe(PAGE);
  });

  it('a purchase that lapsed says that the payment was returned, and the membership is still for sale', async () => {
    notOpen({ status: 'expired', returnedPayments: { pi_1: { at: 'x', outcome: 'refunded' } } });
    const page = await open();
    expect(page).toContain('checkoutReturn.refunded');
    expect(page).toContain('Buy membership');
  });

  it('a payment that did not go back is said in the words of the node, which name it', async () => {
    notOpen({ status: 'expired', returnedPayments: { pi_1: { at: 'x', outcome: 'failed' } } });
    expect(await open()).toContain('Checkout session is expired. The words of the node.');
  });

  it('a purchase the node completed itself shows the membership', async () => {
    notOpen({ status: 'completed' });
    node.routes[MEMBERSHIP] = () => ({ ok: true, data: { name: 'Club', me: { member: { role: 'member' } } } });
    const page = await open();
    expect(page).toContain('You are a member');
    expect(page).not.toContain('checkoutReturn');
  });

  it('with no connection the address stays, so the page completes the purchase when it opens again', async () => {
    node.routes[COMPLETE] = () => Object.assign(new Error('Failed to fetch'), { code: 'NETWORK_ERROR' });
    expect(await open()).toContain('Failed to fetch');
    expect(here()).toContain('aimeat_checkout=cs-1');
  });

  it('a page the card page did not open completes nothing and sells', async () => {
    expect(await open('')).toContain('Buy membership');
    expect(node.calls).toEqual([MEMBERSHIP]);
  });
});

describe.each([
  ['Get apps', '/v1/appcat?view=get&entry=grp-1', 'GET /v1/package-catalogue', async (said: string[]) => {
    // @ts-expect-error a browser module under public/ with no declaration file
    const { useGetApps } = await import('../../public/views/profile/packages/get-state.js');
    await settle(() => (useGetApps as Fn)({ active: true, me: session, say: (m: string, kind?: string) => said.push(`${kind ?? 'said'}: ${m}`) }));
  }],
  ['the Packages page', '/v1/profile?tab=packages', 'GET /v1/packages/tab', async (said: string[]) => {
    // @ts-expect-error a browser module under public/ with no declaration file
    const { default: PackagesTab } = await import('../../public/views/profile/packages-tab.js');
    await settle(() => (PackagesTab as Fn)({ session, showToast: (m: string, bad?: boolean) => said.push(`${bad ? 'error' : 'said'}: ${m}`) }));
  }],
])('%s', (_name, path, list, open) => {
  const PAGE = 'https://node.test' + path;
  let said: string[];
  const back = async () => { said = []; at(`${PAGE}&aimeat_checkout=cs-1&stripe_session=cs_test_1`); await open(said); };
  /** The list was read after the purchase was settled, so the page shows what the person owns. */
  const readAfter = (key: string) => node.calls.lastIndexOf(list) > node.calls.lastIndexOf(key);

  it('a purchase the node completed itself is said as paid, and the list is read again', async () => {
    notOpen({ status: 'completed' });
    await back();
    expect(said).toEqual(['said: pkpage.sale.paidToast']);
    expect(readAfter(READ)).toBe(true);
    expect(new URL(here()).searchParams.has('aimeat_checkout')).toBe(false);
  });

  it('a purchase that is being completed is said as such', async () => {
    notOpen({ status: 'completing' });
    await back();
    expect(said).toEqual(['said: pkpage.sale.completingToast']);
  });

  it('a purchase that was cancelled or lapsed is an error with what became of the payment, and the list is read again', async () => {
    notOpen({ status: 'cancelled', returnedPayments: { pi_1: { at: 'x', outcome: 'refunded' } } });
    await back();
    expect(said).toEqual(['error: checkoutReturn.refunded']);
    expect(readAfter(READ)).toBe(true);
    notOpen({ status: 'expired' });
    hooks.reset();
    await back();
    expect(said).toEqual(['error: checkoutReturn.ended']);
  });

  it('a purchase this page completes is said as paid, and the checkout is not read', async () => {
    await back();
    expect(said).toEqual(['said: pkpage.sale.paidToast']);
    expect(node.calls).not.toContain(READ);
    expect(new URL(here()).searchParams.has('stripe_session')).toBe(false);
  });

  it('Settings & Controls keeps the card page\'s parameters in the address until the Packages page has read them', async () => {
    // @ts-expect-error a page's JavaScript module, with no declaration file
    const { syncTabHistory } = await import('../../public/views/profile/landing-page.helpers.js');
    at('/v1/profile?tab=packages&aimeat_checkout=cs-1&stripe_session=st_1&other=x');
    syncTabHistory('packages', true);
    expect(here()).toBe('https://node.test/v1/profile?tab=packages&aimeat_checkout=cs-1&stripe_session=st_1');
    syncTabHistory('memory', true);
    expect(new URL(here()).searchParams.get('tab')).toBe('memory');
  });
});
