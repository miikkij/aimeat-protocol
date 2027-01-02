/**
 * @file test/unit/sdk-webmcp-expose-once.test.ts
 * @description The WebMCP bridge's `?expose=app` start (sdk-libs/webmcp/index.js) asks the app's tool
 *   listing once, and only where its answer can be read.
 *
 *   It asks as the page loads and, when that fails on a signed-in-only node, again at the auth lib's
 *   'login' event. It used to ask again on an open node too, where a sign-in does not change the
 *   answer, so a listing that answers 404 drew a second 404 in the console (fifth package walk,
 *   2026-12-14). A signed-in-only node's read without a session is answered by publicFetch itself and
 *   never sent (_core/public-fetch.js v1.3.0). The browser half is test/e2e-webmcp-probe-browser.ts.
 * @structure open node: one request, none more at the sign-in · signed-in-only node: none without a
 *   session, one with it at the sign-in, one at once when the session is there · no auth lib: none
 * @usage pnpm exec vitest run test/unit/sdk-webmcp-expose-once.test.ts
 * @version-history
 *   v1.1.0 — 2027-01-02 — An app that needs a sign-in on an open node: asked with the session only.
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

type Call = { url: string; auth: string | null };
const notFound = () => new Response(JSON.stringify({ ok: false, error: { code: 'APP_NOT_FOUND', message: 'x' } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
const listing = () => new Response(JSON.stringify({ tools: [], app_surface: { name: 'B' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** A stand-in for aimeat-auth.js: a session that can arrive later, with its 'login' event. */
function fakeAuth(jwt: string | null) {
  const handlers: Array<() => void> = [];
  let current = jwt;
  return {
    handlers,
    getSession: () => (current ? { jwt: current } : null),
    on: (_e: string, fn: () => void) => { handlers.push(fn); },
    off: (_e: string, fn: () => void) => { const i = handlers.indexOf(fn); if (i >= 0) handlers.splice(i, 1); },
    signIn(t: string) { current = t; handlers.slice().forEach((fn) => fn()); },
  };
}

/** Load the bridge as the node serves it into an app page: the script tag names the app. */
async function loadBridge(opts: {
  signedInOnly: boolean; auth: ReturnType<typeof fakeAuth> | null; answer: (c: Call) => Response;
  /** The `#aimeat-app-ref` block of the page, when the test needs one. */
  ref?: Record<string, unknown>;
}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const c = { url, auth: new Headers(init?.headers).get('Authorization') };
    calls.push(c);
    return opts.answer(c);
  });
  const script = { src: 'http://b.apps.n/v1/libs/aimeat-webmcp.js?expose=app', dataset: { owner: 'alice', app: 'b.html' } };
  vi.stubGlobal('document', { currentScript: script, querySelector: () => null, getElementById: (id: string) => (opts.ref && id === 'aimeat-app-ref' ? { textContent: JSON.stringify(opts.ref) } : null) });
  vi.stubGlobal('location', { protocol: 'http:', origin: 'http://b.apps.n', href: 'http://b.apps.n/', search: '' });
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('window', {
    AIMEAT: opts.auth ? { auth: opts.auth } : {},
    location: { search: '' },
    __AIMEAT_SDK_CFG__: { nodeId: 'n', baseUrl: 'http://n', ...(opts.signedInOnly ? { signedInOnly: true } : {}) },
  });
  vi.resetModules();
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/webmcp/index.js');
  await settle();
  return calls;
}
const settle = () => new Promise((r) => setTimeout(r, 20));

describe('the WebMCP bridge asks the listing once, where its answer can be read', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('on an open node it asks once, and a sign-in after a 404 asks nothing more', async () => {
    const auth = fakeAuth(null);
    const calls = await loadBridge({ signedInOnly: false, auth, answer: () => notFound() });
    expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: null }]);
    auth.signIn('tok');
    await settle();
    expect(calls).toHaveLength(1);
    expect(auth.handlers).toHaveLength(0);
  });

  it('on a signed-in-only node it asks nothing without a session, then once with it at the sign-in', async () => {
    const auth = fakeAuth(null);
    const calls = await loadBridge({ signedInOnly: true, auth, answer: (c) => (c.auth ? listing() : notFound()) });
    expect(calls).toHaveLength(0);
    auth.signIn('tok');
    await settle();
    expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: 'Bearer tok' }]);
    expect(auth.handlers).toHaveLength(0);
  });

  it('on a signed-in-only node with the session already made it asks once, at once, with the session', async () => {
    const auth = fakeAuth('tok');
    const calls = await loadBridge({ signedInOnly: true, auth, answer: () => listing() });
    expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: 'Bearer tok' }]);
  });

  it('FAILURE: on a signed-in-only node a page without the auth lib asks nothing it cannot read', async () => {
    const calls = await loadBridge({ signedInOnly: true, auth: null, answer: () => notFound() });
    expect(calls).toHaveLength(0);
  });
});

describe('an app that needs a sign-in, on an open node', () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const closed = { owner: 'alice', app_id: 'b.html', sign_in: true };
  const refused = () => new Response(JSON.stringify({ ok: false, error: { code: 'SIGN_IN_REQUIRED', message: 'x' } }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  const gated = (c: Call) => (c.auth ? listing() : refused());

  it('asks nothing without a session, then once with it at the sign-in', async () => {
    const auth = fakeAuth(null);
    const calls = await loadBridge({ signedInOnly: false, auth, ref: closed, answer: gated });
    expect(calls).toHaveLength(0);
    auth.signIn('tok');
    await settle();
    expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: 'Bearer tok' }]);
    expect(auth.handlers).toHaveLength(0);
  });

  it('asks once, at once, when the session is there', async () => {
    const calls = await loadBridge({ signedInOnly: false, auth: fakeAuth('tok'), ref: closed, answer: gated });
    expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: 'Bearer tok' }]);
  });

  it('EDGE: an open app keeps its one request without a session, and so does a page whose block names another app', async () => {
    for (const ref of [{ owner: 'alice', app_id: 'b.html' }, { owner: 'alice', app_id: 'other.html', sign_in: true }]) {
      const calls = await loadBridge({ signedInOnly: false, auth: fakeAuth('tok'), ref, answer: () => listing() });
      expect(calls).toEqual([{ url: 'http://n/v1/apps/alice/b.html/webmcp', auth: null }]);
      vi.unstubAllGlobals();
    }
  });
});
