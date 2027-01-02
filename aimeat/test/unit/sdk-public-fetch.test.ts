/**
 * @file test/unit/sdk-public-fetch.test.ts
 * @description The SDK libs' public read (sdk-libs/_core/public-fetch.js) works on a node that shows
 *   its content to its own signed-in accounts only, and changes nothing on an open node.
 *
 *   On such a node a read without a session answers 401 SIGN_IN_REQUIRED, so an app opened by a
 *   signed-in person lost its config (AIMEAT.data.appConfig) and its WebMCP tools (signed-in browser
 *   audit, 2026-10-19). The read is sent again with the page's session, and later reads send it first.
 * @structure open node: one plain request · signed-in-only node: refusal, then the session · no session: the refusal stands · other 401s are not retried
 * @usage pnpm exec vitest run test/unit/sdk-public-fetch.test.ts
 * @version-history
 *   v1.4.0 — 2027-01-02 — A page whose app needs a sign-in on an open node.
 *   v1.3.0 — 2026-12-16 — mayBeOpen: a route that may stay open (an opened app's intake form) is sent
 *     without waiting for a sign-in, with the session when there is one.
 *   v1.2.0 — 2026-12-14 — The node's prelude says it is signed-in only; a read known to need a session
 *     and without one is not sent.
 *   v1.1.0 — 2026-12-12 — A page with an app grant waits for its session before the first read.
 *   v1.0.0 — 2026-10-19 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Call = { url: string; auth: string | null };
const refusal = (code: string) => new Response(JSON.stringify({ ok: false, error: { code, message: 'x' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
const fine = () => new Response(JSON.stringify({ ok: true, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });

let calls: Call[];
function stubFetch(answer: (c: Call) => Response) {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const c = { url, auth: new Headers(init?.headers).get('Authorization') };
    calls.push(c);
    return answer(c);
  });
}
function stubSession(jwt: string | null) {
  vi.stubGlobal('window', { AIMEAT: { auth: { getSession: () => (jwt ? { jwt } : null) } } });
}
/** A fresh module each test: the "node refuses reads without a session" flag is module state. */
async function load() {
  vi.resetModules();
  return import('../../src/static/sdk-libs/_core/public-fetch.js');
}

describe('publicFetch', () => {
  beforeEach(() => { calls = []; });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('on an open node sends one plain request, session or not', async () => {
    stubSession('tok');
    stubFetch(() => fine());
    const { publicFetch } = await load();
    const r = await publicFetch('/v1/apps/a/b.html/config');
    expect(r.status).toBe(200);
    expect(calls).toEqual([{ url: '/v1/apps/a/b.html/config', auth: null }]);
  });

  it('on a signed-in-only node sends the read again with the session, and the session first from then on', async () => {
    stubSession('tok');
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/apps/a/b.html/webmcp')).status).toBe(200);
    expect((await publicFetch('/v1/commerce/feed', { headers: { Accept: 'application/json' } })).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual([null, 'Bearer tok', 'Bearer tok']);
  });

  it('FAILURE: with nobody signed in the refusal stands, and nothing is retried', async () => {
    stubSession(null);
    stubFetch(() => refusal('SIGN_IN_REQUIRED'));
    const { publicFetch } = await load();
    const r = await publicFetch('/v1/apps/a/b.html/config');
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).error.code).toBe('SIGN_IN_REQUIRED');
    expect(calls).toHaveLength(1);
  });

  it('what one lib learned, a second copy of the module knows: the session goes first', async () => {
    stubSession('tok');
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const first = await load();
    expect((await first.publicFetch('/v1/apps/a/b.html/webmcp')).status).toBe(200);
    const second = await load();
    expect((await second.publicFetch('/v1/memory/a@n/k?soft=1')).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual([null, 'Bearer tok', 'Bearer tok']);
  });

  it('a page whose address carries an app grant sends the session from its first read', async () => {
    vi.stubGlobal('window', { AIMEAT: { auth: { getSession: () => ({ jwt: 'tok' }) } }, location: { search: '?mode=inline&access=g' } });
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/apps/a/b.html/webmcp')).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok']);
  });

  it('a page with an app grant whose session is not made yet waits for the sign-in, then reads once with it', async () => {
    let jwt: string | null = null;
    const handlers: Array<() => void> = [];
    const auth = {
      getSession: () => (jwt ? { jwt } : null),
      on: (_e: string, fn: () => void) => { handlers.push(fn); },
      off: (_e: string, fn: () => void) => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); },
    };
    vi.stubGlobal('window', { AIMEAT: { auth }, location: { search: '?mode=frame&access=g' } });
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    const pending = publicFetch('/v1/apps/a/b.html/webmcp');
    await Promise.resolve();
    expect(calls).toHaveLength(0);
    jwt = 'tok';
    handlers.slice().forEach(fn => fn());
    expect((await pending).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok']);
    expect(handlers).toHaveLength(0);
  });

  it('FAILURE: when no sign-in comes, the wait ends with the node\'s refusal and no request is sent', async () => {
    vi.useFakeTimers();
    try {
      const auth = { getSession: () => null, on: () => {}, off: () => {} };
      vi.stubGlobal('window', { AIMEAT: { auth }, location: { search: '?access=g' } });
      stubFetch(() => refusal('SIGN_IN_REQUIRED'));
      const { publicFetch } = await load();
      const pending = publicFetch('/v1/apps/a/b.html/webmcp');
      await vi.advanceTimersByTimeAsync(4000);
      const r = await pending;
      expect(r.status).toBe(401);
      expect(((await r.json()) as any).error.code).toBe('SIGN_IN_REQUIRED');
      expect(calls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  // An app origin moves `access=` into a cookie with its first answer, so the page there never sees
  // the mark; the node says it in the served prelude instead (routes/libs/sdk-serve.ts).
  it('the node\'s own prelude (signedInOnly) makes the first read carry the session', async () => {
    vi.stubGlobal('window', {
      __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'https://n', signedInOnly: true },
      AIMEAT: { auth: { getSession: () => ({ jwt: 'tok' }) } }, location: { search: '' },
    });
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/apps/a/b.html/webmcp')).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok']);
  });

  it('FAILURE: on such a node a page with no session and no auth lib sends nothing and gets the refusal', async () => {
    vi.stubGlobal('window', { __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'https://n', signedInOnly: true }, location: { search: '' } });
    stubFetch(() => refusal('SIGN_IN_REQUIRED'));
    const { publicFetch } = await load();
    const r = await publicFetch('/v1/apps/a/b.html/webmcp');
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).error.code).toBe('SIGN_IN_REQUIRED');
    expect(calls).toEqual([]);
  });

  it('the served prelude says signedInOnly on a signed-in-only node, and nothing on an open one', async () => {
    const { configPrelude } = await import('../../src/routes/libs/sdk-serve.js');
    const cfg = (access: string) => ({ nodeId: 'n', baseUrl: 'https://n', contentAccess: access, siteLinks: {} }) as never;
    const read = (src: string) => JSON.parse(src.replace(/^window\.__AIMEAT_SDK_CFG__=/, '').replace(/;\n$/, ''));
    expect(read(configPrelude(cfg('signed-in'))).signedInOnly).toBe(true);
    expect(read(configPrelude(cfg('open'))).signedInOnly).toBeUndefined();
  });

  // mayBeOpen (2026-12-16): an intake form of an app opened to the internet stays open on such a node
  // (middleware/content-access-gate.ts), so its visitor's request is sent without waiting for a sign-in.
  it('mayBeOpen: on a signed-in-only node a visitor with no session is sent at once and gets the node\'s own answer', async () => {
    const auth = { getSession: () => null, on: vi.fn(), off: vi.fn() };
    vi.stubGlobal('window', { __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'https://n', signedInOnly: true }, AIMEAT: { auth }, location: { search: '' } });
    stubFetch(() => fine());
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/intake/o/w/f', {}, { mayBeOpen: true })).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual([null]);
    expect(auth.on).not.toHaveBeenCalled();
  });

  it('mayBeOpen: a signed-in member\'s request carries the session from the first send', async () => {
    vi.stubGlobal('window', { __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'https://n', signedInOnly: true }, AIMEAT: { auth: { getSession: () => ({ jwt: 'tok' }) } }, location: { search: '' } });
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/intake/o/w/f', { method: 'POST', body: '{}' }, { mayBeOpen: true })).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok']);
  });

  it('mayBeOpen: on a node not yet known to be signed-in only, a refused request goes again with the session', async () => {
    stubSession('tok');
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/intake/o/w/f', {}, { mayBeOpen: true })).status).toBe(200);
    expect(calls.map(c => c.auth)).toEqual([null, 'Bearer tok']);
  });

  // The page of an app that needs a sign-in says so in its `#aimeat-app-ref` block (app-ref.js isClosedPageApp).
  const stubBlock = (block: unknown) => vi.stubGlobal('document', { getElementById: () => ({ textContent: typeof block === 'string' ? block : JSON.stringify(block) }) });
  const closed = { owner: 'a', app_id: 'b.html', sign_in: true };

  it('on an open node, a read about the page\'s own closed app carries the session from its first request', async () => {
    stubSession('tok');
    stubBlock(closed);
    stubFetch((c) => (c.auth ? fine() : refusal('SIGN_IN_REQUIRED')));
    const { publicFetch } = await load();
    for (const url of ['https://n/v1/apps/a/b.html/webmcp', '/v1/apps/a/b.html/config', '/v1/apps/a@n/b.html/config', '/v1/apps/a%40n/b/config', '/v1/apps/a/b.html?x=1']) {
      expect((await publicFetch(url)).status).toBe(200);
    }
    expect(calls.map(c => c.auth)).toEqual(Array(5).fill('Bearer tok'));
  });

  it('EDGE: the session goes to no other address of an open node, and not when the page names no closed app', async () => {
    stubSession('tok');
    stubFetch(() => fine());
    stubBlock(closed);
    const { publicFetch } = await load();
    for (const url of ['/v1/apps/a/other.html/config', '/v1/apps/ab/b.html/config', '/v1/memory/a@n/k?soft=1', '/v1/commerce/feed']) await publicFetch(url);
    for (const block of [{ owner: 'a', app_id: 'b.html' }, { owner: 'a', app_id: 'b.html', sign_in: 'yes' }, 'not json']) {
      stubBlock(block);
      await publicFetch('/v1/apps/a/b.html/config');
    }
    expect(calls.map(c => c.auth)).toEqual(Array(7).fill(null));
  });

  it('FAILURE: with nobody signed in, a read about the page\'s closed app is not sent and gets the refusal', async () => {
    vi.stubGlobal('window', { location: { search: '' } });
    stubBlock(closed);
    stubFetch(() => fine());
    const { publicFetch } = await load();
    const r = await publicFetch('/v1/apps/a/b.html/webmcp');
    expect(r.status).toBe(401);
    expect(((await r.json()) as any).error.code).toBe('SIGN_IN_REQUIRED');
    expect(calls).toEqual([]);
  });

  it('FAILURE: another 401 (an expired token) is not retried with the session', async () => {
    stubSession('tok');
    stubFetch(() => refusal('UNAUTHORIZED'));
    const { publicFetch } = await load();
    expect((await publicFetch('/v1/memory/a/k')).status).toBe(401);
    expect(calls).toHaveLength(1);
  });
});
