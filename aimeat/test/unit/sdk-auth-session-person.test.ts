/**
 * @file sdk-auth-session-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A session belongs to one person, from its start to its end (security review portion 55).
 *   The aimeat-auth session core (src/static/sdk-libs/auth/session.js) run as the browser ESM it is,
 *   with a node and a sign-in bridge the test answers for:
 *   - a renewed token that names another person ends the old session ('logout') and starts a new one
 *     ('login'), and the request that waited is not sent again as that person;
 *   - a session the node has ended ends in the open page too, and signIn() asks again; a lost
 *     connection, a rate limit or a deploy ends nothing;
 *   - an answer that arrives after Log out writes no session back, and its token is revoked.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-auth-session-person.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — What the node's pages kept for the person leaves at Log out, and only then
 *     (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55). Every case that says so in its name
 *     failed on session.js v1.14.0.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const modal = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../src/static/sdk-libs/auth/modal.js', () => ({
  showLoginModal: (_o: any, _r: any, onClosed: any) => { modal.calls += 1; setTimeout(() => onClosed?.(), 0); },
}));

const APEX = 'https://node.test';
const APP_ORIGIN = 'https://x.apps.node.test';
const OWN_DOMAIN = 'https://app.other.test';

const g = globalThis as any;
const store = new Map<string, string>();
const winListeners: Record<string, Array<(e: any) => void>> = {};
type Call = { url: string; init: any };
const calls: Call[] = [];
const heard: Array<[string, any]> = [];
/** What the node answers; a test replaces one of them. */
const node: { refresh: () => any; other: (url: string, init: any) => any; bridge: () => any; signOut: () => any; bridgeDelay: number } = {
  refresh: () => null, other: () => null, bridge: () => null, signOut: () => ({ ok: true }), bridgeDelay: 0,
};
/** What the library told the bridge's frame. */
const proofs: Array<{ data: any; to: string }> = [];

let serial = 0;
/** A token of this node for `owner`, with its own text each time. */
function jwt(owner: string, more: Record<string, unknown> = {}, secondsLeft = 3600): string {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b({ alg: 'none' })}.${b({ sub: `${owner}@n1`, owner, node: 'n1', roles: ['owner'], exp: Math.floor(Date.now() / 1000) + secondsLeft, n: ++serial, ...more })}.sig`;
}
const appJwt = (owner: string, secondsLeft = 3600, scopes = ['memory:read']) => jwt(owner, { roles: ['app'], scopes, app: 'bob/x.html' }, secondsLeft);
const answer = (status: number, body: any) => ({ ok: status < 400, status, json: async () => body });
const refused = (code: string, status = 401) => answer(status, { ok: false, error: { code, message: code } });

function el(tag: string): any {
  return {
    tagName: tag.toUpperCase(), style: {}, attrs: {} as Record<string, string>, parentNode: null, textContent: '',
    setAttribute(k: string, v: string) { this.attrs[k] = v; }, getAttribute(k: string) { return this.attrs[k] ?? null; },
    addEventListener() {}, removeEventListener() {},
    appendChild(c: any) {
      c.parentNode = this;
      if (c.tagName === 'IFRAME' && String(c.src).includes('/app-silent.html')) {
        const out = String(c.src).includes('mode=logout');
        const result = out ? node.signOut() : node.bridge();
        // The bridge says it runs, and takes the app's proof when it signs out (app-silent.js).
        c.contentWindow = { postMessage: (data: any, to: string) => { proofs.push({ data, to }); } };
        (winListeners.message ?? []).slice().forEach(fn => fn({ origin: APEX, source: c.contentWindow, data: { type: 'aimeat_app_bridge' } }));
        setTimeout(() => (winListeners.message ?? []).slice().forEach(fn =>
          fn({ origin: APEX, data: { type: out ? 'aimeat_app_logout' : 'aimeat_app_login', result } })), out ? 0 : node.bridgeDelay);
      }
      return c;
    },
    removeChild(c: any) { c.parentNode = null; },
  };
}

function fakeIndexedDb() {
  const later = (fn: () => void) => { setTimeout(fn, 0); };
  const tx = () => {
    const t: any = {};
    t.objectStore = () => ({
      get: () => { const r: any = {}; later(() => r.onsuccess?.()); return r; },
      put: () => { later(() => t.oncomplete?.()); }, delete: () => { later(() => t.oncomplete?.()); },
    });
    return t;
  };
  return { open: () => { const req: any = { result: { transaction: tx, close() {}, createObjectStore() {} } }; later(() => req.onsuccess?.()); return req; } };
}

let auth: any;

beforeAll(async () => {
  g.location = { origin: APEX, protocol: 'https:', host: 'node.test', hostname: 'node.test', search: '', href: `${APEX}/` };
  g.localStorage = {
    get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); },
  };
  g.indexedDB = fakeIndexedDb();
  g.document = {
    documentElement: el('html'), head: el('head'), body: el('body'), cookie: '', readyState: 'complete',
    querySelector: (q: string) => (q.includes('aimeat-scopes') ? { getAttribute: () => 'memory:read memory:write', content: 'memory:read memory:write' } : null),
    querySelectorAll: () => [], getElementById: () => null, createElement: el, addEventListener() {}, removeEventListener() {},
  };
  g.window = {
    __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: APEX }, __AIMEAT_AUTH_CFG__: { providers: [] }, location: g.location,
    addEventListener: (t: string, fn: any) => { (winListeners[t] ??= []).push(fn); },
    removeEventListener: (t: string, fn: any) => { winListeners[t] = (winListeners[t] ?? []).filter(f => f !== fn); },
    dispatchEvent() {}, open: () => null, matchMedia: () => ({ matches: false }),
  };
  g.window.parent = g.window;
  g.fetch = async (url: string, init: any) => {
    calls.push({ url: String(url), init });
    const given = String(url).endsWith('/v1/auth/refresh') ? await node.refresh() : await node.other(String(url), init);
    if (given) return given;
    if (String(url).endsWith('/v1/ghii/login')) {
      const { username } = JSON.parse(init.body);
      return answer(200, { ok: true, data: { token: jwt(username), ghii: { ghii: `${username}@n1`, display_name: username }, owner: { name: username } } });
    }
    return answer(200, { ok: true, data: {} });
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  auth = (await import('../../src/static/sdk-libs/auth/auth.js')).auth;
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const events = await import('../../src/static/sdk-libs/auth/events.js');
  for (const name of ['login', 'logout', 'expired', 'refreshed']) events.on(name, (data: any) => { heard.push([name, data]); });
});

function onAddress(origin: string) {
  const at = new URL(origin);
  Object.assign(g.location, { origin, host: at.host, hostname: at.hostname, href: `${origin}/` });
}

beforeEach(() => {
  node.refresh = () => answer(200, { ok: true, data: { token: jwt('alice') } });
  node.other = () => null;
  node.bridge = () => ({ ok: false, error: 'login_required', app: 'bob/x.html' });
  node.signOut = () => ({ ok: true });
  node.bridgeDelay = 0;
  proofs.length = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  calls.length = 0; heard.length = 0; modal.calls = 0;
});

afterEach(async () => {
  node.refresh = () => refused('AUTH_REQUIRED');
  await auth.logout();
  store.clear();
  onAddress(APEX);
  vi.restoreAllMocks();
});

const names = () => heard.map(h => h[0]);
const asked = (path: string) => calls.filter(c => c.url.endsWith(path));
const stored = () => JSON.parse(store.get('aimeat_session') ?? 'null');
const settle = () => new Promise(r => setTimeout(r, 20));

/** Sign alice in to the app on `origin` through the bridge, with `token`. */
async function aliceInApp(origin = APP_ORIGIN, token = appJwt('alice')) {
  onAddress(origin);
  node.bridge = () => ({ ok: true, access_token: token, app: 'bob/x.html', own: false, display_name: 'Alice' });
  const s = await auth.login();
  expect(s?.owner).toBe('alice');
  heard.length = 0; calls.length = 0;
  return s;
}

describe('a renewed token that names another person', () => {
  it('in an app: ends the old session, starts the new one, and the waiting request is not sent (failed before the change)', async () => {
    const s = await aliceInApp(APP_ORIGIN, appJwt('alice', 30));   // about to end: the next request renews it
    node.bridge = () => ({ ok: true, access_token: appJwt('carol'), app: 'bob/x.html', own: false, display_name: 'Carol' });
    await expect(s.fetch('/v1/memory', { method: 'POST', body: '{"note":"alice\'s"}' })).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    expect(asked('/v1/memory')).toHaveLength(0);
    expect(names()).toEqual(['logout', 'login']);
    expect(auth.getSession()).toMatchObject({ owner: 'carol', ghii: 'carol@n1', displayName: 'Carol' });
    expect(stored()).toMatchObject({ owner: 'carol' });
    expect(s.owner).toBe('alice');
  });

  it('in the repair of a refused call: the call is not repeated as the other person (failed before the change)', async () => {
    const s = await aliceInApp();
    node.other = (url) => (url.endsWith('/v1/memory') ? refused('SCOPE_DENIED', 403) : null);
    node.bridge = () => ({ ok: true, access_token: appJwt('carol', 3600, ['memory:read', 'memory:write']), app: 'bob/x.html', own: false });
    const got = await s.fetch('/v1/memory', { method: 'POST', body: '{}' });
    expect(got).toMatchObject({ ok: false, error: { code: 'SCOPE_DENIED' } });
    expect(asked('/v1/memory')).toHaveLength(1);
    expect(names()).toEqual(['logout', 'login']);
    expect(auth.getSession().owner).toBe('carol');
  });

  it('on the node\'s own page: a cookie that now signs another person in ends the open session (failed before the change)', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    heard.length = 0;
    node.refresh = () => answer(200, { ok: true, data: { token: jwt('carol'), display_name: 'Carol' } });
    await expect(s.refresh()).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    expect(names()).toEqual(['logout', 'login']);
    expect(auth.getSession()).toMatchObject({ owner: 'carol', ghii: 'carol@n1' });
    expect(s.owner).toBe('alice');
  });

  it('on page load: a stored session of another person ends before the new one starts (failed before the change)', async () => {
    store.set('aimeat_session', JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: jwt('alice') }));
    node.refresh = () => answer(200, { ok: true, data: { token: jwt('carol'), display_name: 'Carol' } });
    const s = await auth.login();
    expect(s).toMatchObject({ owner: 'carol' });
    expect(auth.getSession()).toBe(s);
    expect(names()).toEqual(['logout', 'login']);
  });

  it('the same person\'s renewed token changes nothing but the token, and the request goes out once', async () => {
    const s = await aliceInApp(APP_ORIGIN, appJwt('alice', 30));
    const next = appJwt('alice');
    node.bridge = () => ({ ok: true, access_token: next, app: 'bob/x.html', own: false });
    await s.fetch('/v1/memory', { method: 'POST', body: '{}' });
    expect(asked('/v1/memory')).toHaveLength(1);
    expect(new Headers(asked('/v1/memory')[0]!.init.headers).get('authorization')).toBe(`Bearer ${next}`);
    expect(names()).toEqual([]);
    expect(auth.getSession()).toBe(s);
  });

  it('a repair for the same person still repeats the call once', async () => {
    const s = await aliceInApp();
    let first = true;
    node.other = (url) => { if (!url.endsWith('/v1/memory') || !first) return null; first = false; return refused('SCOPE_DENIED', 403); };
    node.bridge = () => ({ ok: true, access_token: appJwt('alice', 3600, ['memory:read', 'memory:write']), app: 'bob/x.html', own: false });
    expect(await s.fetch('/v1/memory', { method: 'POST', body: '{}' })).toMatchObject({ ok: true });
    expect(asked('/v1/memory')).toHaveLength(2);
    expect(names()).toEqual([]);
  });
});

describe('a session the node has ended', () => {
  it('ends in the open page on the node\'s refusal, and signIn() asks again (failed before the change)', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    heard.length = 0;
    node.refresh = () => refused('SESSION_REVOKED');
    await expect(s.refresh()).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    expect(names()).toEqual(['expired', 'logout']);
    expect(auth.getSession()).toBeNull();
    expect(stored()).toBeNull();
    await expect(auth.signIn()).resolves.toBeNull();
    expect(modal.calls).toBe(1);
  });

  it('ends an app\'s session when the node says nobody is signed in, or the grant is gone (failed before the change)', async () => {
    for (const said of [{ ok: false, error: 'login_required' }, { ok: false, error: 'consent_required', scope: 'memory:read' }]) {
      const s = await aliceInApp();
      node.bridge = () => said;
      await expect(s.refresh()).rejects.toThrow();
      expect(names(), said.error).toEqual(['expired', 'logout']);
      expect(auth.getSession()).toBeNull();
      expect(stored()).toBeNull();
    }
  });

  it('a call the node answers with a dead token makes the page ask, and the session ends (failed before the change)', async () => {
    const s = await aliceInApp();
    node.other = (url) => (url.endsWith('/v1/memory') ? refused('AUTH_REQUIRED') : null);
    node.bridge = () => ({ ok: false, error: 'login_required' });
    expect(await s.fetch('/v1/memory')).toMatchObject({ ok: false, error: { code: 'AUTH_REQUIRED' } });
    for (let i = 0; i < 40 && names().length < 2; i++) await settle();
    expect(names()).toEqual(['expired', 'logout']);
    expect(auth.getSession()).toBeNull();
  });

  it('stays signed in through a lost connection, a rate limit, a deploy, a silent bridge and an updated app that asks for more', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    heard.length = 0;
    const down = [() => { throw new TypeError('Failed to fetch'); }, () => refused('RATE_LIMITED', 429),
      () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('<'); } }), () => refused('INTERNAL', 500)];
    for (const give of down) {
      node.refresh = give;
      await expect(s.refresh()).rejects.toThrow();
      expect(auth.getSession()).toBe(s);
    }
    expect(names()).toEqual([]);
    await auth.logout();
    const a = await aliceInApp();
    for (const said of [null, { ok: false, error: 'failed' }, { ok: false, error: 'bad_caller' },
      { ok: false, error: 'consent_required', reason: 'app_updated', added: 'memory:write' }]) {
      node.bridge = () => said;
      await expect(a.refresh()).rejects.toThrow();
      expect(auth.getSession(), JSON.stringify(said)).toBe(a);
      expect(stored()?.owner).toBe('alice');
    }
    expect(names()).toEqual([]);
  });

  it('on an address outside the node\'s site the bridge cannot see the sign-in: the session lasts as long as its token', async () => {
    const s = await aliceInApp(OWN_DOMAIN);
    node.bridge = () => ({ ok: false, error: 'login_required' });
    await expect(s.refresh()).rejects.toThrow();
    expect(auth.getSession()).toBe(s);
    s.jwt = appJwt('alice', -120);
    await expect(s.refresh()).rejects.toThrow();
    expect(auth.getSession()).toBeNull();
    expect(names()).toEqual(['expired', 'logout']);
  });
});

describe('an answer that arrives after Log out', () => {
  const revoked = () => asked('/v1/auth/revoke').map(c => new Headers(c.init.headers).get('authorization'));

  it('a renewal under way writes no session back, and its token is revoked (failed before the change)', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    const late = jwt('alice');
    let give: (v: any) => void = () => {};
    node.refresh = () => new Promise(r => { give = r; });
    const renewing = s.refresh().catch((e: any) => e);
    await auth.logout();
    heard.length = 0;
    give(answer(200, { ok: true, data: { token: late } }));
    expect(await renewing).toMatchObject({ code: 'SIGNED_OUT' });
    await settle();
    expect(stored()).toBeNull();
    expect(auth.getSession()).toBeNull();
    expect(names()).toEqual([]);
    expect(revoked()).toContain(`Bearer ${late}`);
  });

  it('a restore under way signs nobody in: from the cookie and in an app (failed before the change)', async () => {
    const late = jwt('alice');
    let give: (v: any) => void = () => {};
    node.refresh = () => new Promise(r => { give = r; });
    store.set('aimeat_session', JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: jwt('alice') }));
    const restoring = auth.login();
    await settle();
    await auth.logout();
    give(answer(200, { ok: true, data: { token: late } }));
    expect(await restoring).toBeNull();
    await settle();
    expect(stored()).toBeNull();
    expect(names()).not.toContain('login');
    expect(revoked()).toContain(`Bearer ${late}`);

    onAddress(APP_ORIGIN);
    const lateApp = appJwt('alice');
    node.bridge = () => ({ ok: true, access_token: lateApp, app: 'bob/x.html' });
    node.bridgeDelay = 60;
    const inApp = auth.login();
    await auth.logout();
    expect(await inApp).toBeNull();
    await settle();
    expect(auth.getSession()).toBeNull();
    expect(stored()).toBeNull();
    expect(revoked()).toContain(`Bearer ${lateApp}`);
  });

  it('a sign-in after the Log out works, and the late answer of the old session does not touch it', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    const late = jwt('alice');
    let give: (v: any) => void = () => {};
    node.refresh = () => new Promise(r => { give = r; });
    const renewing = s.refresh().catch((e: any) => e);
    await auth.logout();
    const c = await auth.loginWithPassword('carol', 'pw');
    give(answer(200, { ok: true, data: { token: late } }));
    await renewing;
    await settle();
    expect(auth.getSession()).toBe(c);
    expect(stored()).toMatchObject({ owner: 'carol' });
    // carol's own cookie is not sent with the late token's revoke.
    const sent = asked('/v1/auth/revoke').find(x => new Headers(x.init.headers).get('authorization') === `Bearer ${late}`);
    expect(sent?.init.credentials).toBe('omit');
  });
});

describe('what the node\'s pages kept for the person (Jouni, 2026-12-26)', () => {
  const draft = (who: string) => `aimeat.own|${who}@n1|aimeat.inbox.draft.c1`;
  const keep = () => { store.set(draft('alice'), 'hers'); store.set(draft('bob'), 'his'); store.set('aimeat.private.inbox-overview.alice@n1', '{}'); };
  const left = () => [...store.keys()].filter(k => /^aimeat\.(own|private)/.test(k));

  it('Log out takes the person\'s unsent message before anybody is told, on a page that loads the library alone (failed before the change)', async () => {
    await auth.loginWithPassword('alice', 'pw');
    keep();
    heard.length = 0;
    const out = auth.logout();
    expect(left()).toEqual([draft('bob')]);
    expect(heard).toEqual([['logout', { reason: 'signed_out', ghii: 'alice@n1', owner: 'alice' }]]);
    await out;
    expect(store.has('aimeat.left')).toBe(false);
  });

  it('Log out on a page that had not restored the session yet takes it too (failed before the change)', async () => {
    store.set('aimeat_session', JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: jwt('alice') }));
    keep();
    await auth.logout();
    expect(left()).toEqual([draft('bob')]);
  });

  it('a session the node ended, and one a page load finds ended, keep it', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    keep();
    node.refresh = () => refused('SESSION_REVOKED');
    await expect(s.refresh()).rejects.toMatchObject({ code: 'SESSION_REVOKED' });
    store.set('aimeat_session', JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: jwt('alice', {}, -120) }));
    expect(await auth.login().catch(() => null)).toBeNull();
    expect(store.get(draft('alice'))).toBe('hers');
  });

  it('another person\'s sign-in in this browser keeps it', async () => {
    const s = await auth.loginWithPassword('alice', 'pw');
    keep();
    node.refresh = () => answer(200, { ok: true, data: { token: jwt('carol') } });
    await expect(s.refresh()).rejects.toMatchObject({ code: 'ACCOUNT_CHANGED' });
    expect(store.get(draft('alice'))).toBe('hers');
  });

  it('Log out in an app leaves the app\'s own storage as it is: the node\'s page removes its own', async () => {
    await aliceInApp();
    keep();
    await auth.logout();
    expect(left()).toHaveLength(3);
  });
});

describe('Log out in an app', () => {
  const bars: any[] = [];
  const revoked = () => asked('/v1/auth/revoke').map(c => new Headers(c.init.headers).get('authorization'));
  beforeEach(() => {
    bars.length = 0;
    const add = g.document.body.appendChild;
    vi.spyOn(g.document.body, 'appendChild').mockImplementation(function (this: any, c: any) { if (c.attrs?.['data-aimeat-sign-in-notice']) bars.push(c); return add.call(g.document.body, c); } as any);
  });

  it('shows the node the token this app holds, before that token is revoked, and asks nothing more (failed before the change)', async () => {
    const mine = appJwt('alice');
    await aliceInApp(APP_ORIGIN, mine);
    let revokedAtProof = -1;
    node.signOut = () => { revokedAtProof = revoked().length; return { ok: true }; };
    await auth.logout();
    expect(proofs).toEqual([{ data: { type: 'aimeat_app_logout_proof', token: mine }, to: APEX }]);
    expect(revokedAtProof).toBe(0);
    expect(revoked()).toContain(`Bearer ${mine}`);
    expect(bars).toHaveLength(0);
  });

  it('a token that ran out is replaced by the same person\'s before it is shown', async () => {
    await aliceInApp(APP_ORIGIN, appJwt('alice', 30));
    const fresh = appJwt('alice');
    node.bridge = () => ({ ok: true, access_token: fresh, app: 'bob/x.html' });
    await auth.logout();
    await settle();
    expect(proofs.map(p => p.data.token)).toEqual([fresh]);
    expect(revoked()).toContain(`Bearer ${fresh}`);
    expect(auth.getSession()).toBeNull();
  });

  it('when the node asks for a press of its own, the app is signed out and a bar says so', async () => {
    await aliceInApp();
    node.signOut = () => ({ ok: false, error: 'confirm' });
    await auth.logout();
    expect(auth.getSession()).toBeNull();
    expect(bars.map(b => b.attrs['data-aimeat-sign-in-notice'])).toEqual(['still']);
  });
});
