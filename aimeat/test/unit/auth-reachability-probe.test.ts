/**
 * @file auth-reachability-probe.test.ts
 * @description The sign-in library's check whether the node answers (src/static/sdk-libs/auth/
 *   last-identity.js nodeUnreachable, and the pill's restore on an app origin in pill.js). It asked
 *   with a GET in no-cors mode whose opaque body was never read, and a signed-out page load asked
 *   twice (once beside the bridge, once more in settleNoSession), so Chrome kept two requests open
 *   and an app page never reached network idle. The check is now one HEAD request per restore.
 * @usage cd aimeat && pnpm exec vitest run test/unit/auth-reachability-probe.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-14 — Initial. Four cases failed on the library before the change (GET, two
 *     requests from a page load, two from calls made during one probe, a probe answer read as down);
 *     the offline case passed there too and holds that behaviour.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const bridge = vi.hoisted(() => ({ release: (_s: unknown) => {}, appOrigin: true }));
vi.mock('../../src/static/sdk-libs/auth/session.js', async (importOriginal) => {
  const real: any = await importOriginal();
  return {
    ...real,
    isAppOrigin: () => bridge.appOrigin,
    // The silent bridge answers when the test says, as it does after the probe in a browser.
    restoreSessionFromAppOrigin: () => new Promise((resolve) => { bridge.release = resolve; }),
  };
});

const NODE = 'https://node.test';
const g = globalThis as any;
const store = new Map<string, string>();
const world = { reachable: true, asked: [] as Array<{ url: string; init: any }> };
const heard: string[] = [];
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const probes = () => world.asked.filter((a) => a.url.endsWith('/v1/build'));

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
let identity: typeof import('../../src/static/sdk-libs/auth/last-identity.js');
let events: any;
let mountPill: any;

let current: any = null;

/** A container that hands out one element for each id in its markup (as in sdk-auth-pill.test.ts). */
function container(): any {
  const els = new Map<string, any>();
  current = {
    nodeType: 1, html: '',
    set innerHTML(v: string) { this.html = v; els.clear(); },
    get innerHTML() { return this.html; },
    querySelector: () => null, querySelectorAll: () => [],
    byId(id: string) {
      if (!this.html.includes(`id="${id}"`)) return null;
      if (!els.has(id)) els.set(id, { id, addEventListener() {}, setAttribute() {} });
      return els.get(id);
    },
  };
  return current;
}

function fakeAuth(): any {
  return { getSession: () => null, login: vi.fn(async () => null), signIn: vi.fn(), logout: vi.fn(), manageGrant: vi.fn(), on: events.on, off: events.off, _restore: vi.fn(async () => null) };
}

beforeAll(async () => {
  g.location = { origin: 'https://app.apps.node.test', protocol: 'https:', host: 'app.apps.node.test', hostname: 'app.apps.node.test', pathname: '/', search: '', hash: '', href: 'https://app.apps.node.test/' };
  Object.defineProperty(g, 'navigator', { configurable: true, writable: true, value: { language: 'en-US', onLine: true } });
  g.localStorage = { getItem: (k: string) => (store.has(k) ? store.get(k) : null), setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); } };
  g.document = {
    documentElement: { dataset: {}, getAttribute: () => null, setAttribute() {}, removeAttribute() {} },
    head: { appendChild() {} }, body: { appendChild() {} },
    cookie: '', readyState: 'complete',
    querySelector: () => null, querySelectorAll: () => [], getElementById: (id: string) => current?.byId(id) ?? null,
    createElement: () => ({ style: {}, textContent: '', id: '', innerHTML: '' }),
    addEventListener() {}, removeEventListener() {},
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: NODE },
    __AIMEAT_AUTH_CFG__: { providers: [] },
    location: g.location,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {},
    matchMedia: () => ({ matches: false }),
  };
  g.fetch = async (url: string, init: any) => {
    world.asked.push({ url: String(url), init: init || {} });
    if (!world.reachable) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, type: 'opaque', json: async () => ({ ok: true, data: {} }) };
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  identity = await import('../../src/static/sdk-libs/auth/last-identity.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  events = await import('../../src/static/sdk-libs/auth/events.js');
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  ({ mountPill } = await import('../../src/static/sdk-libs/auth/pill.js'));
  for (const name of ['logout', 'offline']) events.on(name, () => { heard.push(name); });
});

beforeEach(() => {
  store.clear(); heard.length = 0; world.asked.length = 0; world.reachable = true; bridge.appOrigin = true;
  identity.forgetLastIdentity();
});

describe('the check whether the node answers', () => {
  it('is a HEAD request with no credentials, so the response has no body to leave open', async () => {
    expect(await identity.nodeUnreachable()).toBe(false);
    expect(probes()).toHaveLength(1);
    expect(probes()[0].init).toMatchObject({ method: 'HEAD', mode: 'no-cors', credentials: 'omit', cache: 'no-store' });
  });

  it('calls made while a probe is in flight share it', async () => {
    const a = identity.nodeUnreachable();
    const b = identity.nodeUnreachable();
    expect(await a).toBe(false);
    expect(await b).toBe(false);
    expect(probes()).toHaveLength(1);
    // A later question is a new probe.
    await identity.nodeUnreachable();
    expect(probes()).toHaveLength(2);
  });

  it('settleNoSession reads a probe the caller already started instead of asking again', async () => {
    const probe = identity.nodeUnreachable();
    await probe;
    expect(await identity.settleNoSession(() => undefined, probe)).toBe(false);
    expect(probes()).toHaveLength(1);
    world.reachable = false;
    const down = identity.nodeUnreachable();
    expect(await identity.settleNoSession(() => undefined, down)).toBe(true);
    expect(probes()).toHaveLength(2);
  });
});

describe('a signed-out page load on an app origin', () => {
  it('asks the node once while it answers, and the person is signed out', async () => {
    store.set('aimeat_session', JSON.stringify({ owner: 'alice' }));
    mountPill(fakeAuth(), container(), {});
    await settle();
    bridge.release(null);
    await settle();
    expect(probes()).toHaveLength(1);
    expect(probes()[0].init.method).toBe('HEAD');
    expect(heard).toEqual(['logout']);
    expect(store.has('aimeat_session')).toBe(false);
  });

  it('asks the node once while it gives no answer, and the kept person is offline', async () => {
    events.emit('login', { owner: 'alice', ghii: 'alice@n1', jwt: 't' });
    heard.length = 0;
    world.reachable = false;
    mountPill(fakeAuth(), container(), {});
    await settle();
    bridge.release(null);
    await settle();
    expect(probes()).toHaveLength(1);
    expect(heard).toEqual(['offline']);
  });
});
