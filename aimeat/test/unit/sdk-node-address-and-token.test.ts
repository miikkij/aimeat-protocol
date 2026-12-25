/**
 * @file test/unit/sdk-node-address-and-token.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two served libraries that kept a copy of a fact another place owns. The site header
 *   (aimeat-header.js) takes the address of the node's own pages from the node's configuration, so its
 *   links are the node's also on an app's own domain. A portfolio on its own address
 *   (portfolio-standalone.js) reads each record with the token the session holds at that moment: the
 *   renewed one after a renewal, and none after a sign-out.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
import * as nav from '../../src/static/sdk-libs/header/nav.js';

const APEX = 'https://node.example';

describe('the header\'s links to the node\'s pages', () => {
  const href = (origin: string, apex = APEX) => (nav as any).nodeHref('/v1/home', origin, apex);

  it('are relative on the node, and the node\'s address on an app\'s subdomain and on its own domain', () => {
    expect(href(APEX)).toBe('/v1/home');
    expect(href('https://club.apps.node.example')).toBe('https://node.example/v1/home');
    expect(href('https://club.example')).toBe('https://node.example/v1/home');
    // A node whose app host does not begin with "apps." (AIMEAT_APP_HOST).
    expect(href('https://club.sovellukset.node.example')).toBe('https://node.example/v1/home');
  });

  it('take a node address with a slash at its end, and stay relative when the node gave none', () => {
    expect(href('https://club.example', APEX + '/')).toBe('https://node.example/v1/home');
    expect(href('https://club.example', '')).toBe('/v1/home');
  });

  it('a sign-in on an app\'s own domain stays in the app, and one on the node\'s front page goes home', () => {
    const target = nav.signInTarget as (origin: string, pathname: string, apex?: string) => string | null;
    expect(target('https://club.example', '/', APEX)).toBeNull();
    expect(target('https://club.apps.node.example', '/', APEX)).toBeNull();
    expect(target(APEX, '/', APEX)).toBe('/v1/home');
    expect(target(APEX, '/v1/portal', APEX)).toBeNull();
  });
});

describe('a portfolio on its own address', () => {
  const real: Record<string, unknown> = {};
  let session: { jwt: string } | null;
  let sent: Array<string | null>;
  let posted: any[];
  let handlers: Record<string, () => void>;
  let hear: (e: { source: unknown; data: unknown }) => void;

  beforeEach(async () => {
    vi.resetModules();
    const g = globalThis as any;
    for (const n of ['window', 'document', 'location', 'fetch']) real[n] = g[n];
    session = { jwt: 'first' };
    sent = [];
    posted = [];
    handlers = {};
    g.location = new URL('https://bob.portfolio.node.example/');
    g.document = { readyState: 'complete', querySelector: () => null, addEventListener() {} };
    g.window = {
      __AIMEAT_SDK_CFG__: { nodeId: 'node-here', baseUrl: APEX },
      location: g.location,
      postMessage: (m: unknown) => { posted.push(m); },
      addEventListener: (_t: string, fn: any) => { hear = fn; },
      AIMEAT: { auth: {
        login: async () => session, getSession: () => session,
        on: (e: string, fn: () => void) => { handlers[e] = fn; },
      } },
    };
    g.fetch = async (_url: string, opts?: any) => {
      sent.push(opts?.headers?.Authorization ?? null);
      return { ok: true, json: async () => ({ ok: true, data: { value: 'v' } }) };
    };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/portfolio-standalone/index.js');
    await settle();
  });
  afterEach(() => { const g = globalThis as any; for (const n of Object.keys(real)) g[n] = real[n]; });

  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  async function read() {
    hear({ source: (globalThis as any).window, data: { type: 'aimeat-portfolio-fetch', id: 1, gaii: 'bob@node-here', key: 'portfolio.links' } });
    await settle();
    return sent[sent.length - 1];
  }

  it('reads with the renewed token after a renewal', async () => {
    expect(await read()).toBe('Bearer first');
    session = { jwt: 'renewed' };
    expect(await read()).toBe('Bearer renewed');
  });

  it('reads with no token when the session is gone, and the public record is still answered', async () => {
    session = null;
    expect(await read()).toBeNull();
    expect(posted[posted.length - 1]).toMatchObject({ type: 'aimeat-portfolio-fetch-result', ok: true, value: 'v' });
  });

  it('says to the page who is signed in, at the start, after a sign-in and after a sign-out', async () => {
    expect(posted[0]).toEqual({ type: 'aimeat-portfolio-auth', loggedIn: true });
    session = null;
    handlers.logout();
    expect(posted[posted.length - 1]).toEqual({ type: 'aimeat-portfolio-auth', loggedIn: false });
    session = { jwt: 'second' };
    handlers.login();
    expect(posted[posted.length - 1]).toEqual({ type: 'aimeat-portfolio-auth', loggedIn: true });
  });
});
