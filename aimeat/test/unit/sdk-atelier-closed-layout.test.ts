/**
 * @file test/unit/sdk-atelier-closed-layout.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a page finds its layout (atelier/mosaic-layout.js loadLayout). An open app asks the
 *   address, without a session. The page of a closed app carries the layout, so a visitor's page draws it with
 *   no request, and a signed-in person's page asks for the layout as it is now and keeps the page's own when
 *   the node does not answer it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-atelier-closed-layout.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';
import { appRefSnippet } from '../../src/utils/app-agent-discovery.js';

type AnyEl = any;
const IN_PAGE = { v: 1, blocks: [{ id: 'a', component: 'hero', props: { title: 'In the page' } }] };
const NOW = { v: 1, blocks: [{ id: 'a', component: 'hero', props: { title: 'As it is now' } }] };

let restore: any;
let doc: AnyEl;
let loadLayout: (owner: string, filename: string) => Promise<any>;
let calls: Array<{ url: string; auth: string | null }>;
let answer: () => Response;
let block: AnyEl;

const data = (d: unknown, status = 200) => new Response(JSON.stringify({ ok: status === 200, data: d }), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(async () => {
  restore = installGlobals({ motion: 'auto' });
  doc = restore.document;
  ({ loadLayout } = await import(new URL('../../src/static/sdk-libs/atelier/mosaic-layout.js', import.meta.url).href));
});
afterAll(() => { if (restore) restore(); });
beforeEach(() => {
  calls = [];
  answer = () => data({ layout: NOW, version: 2, source: 'stored' });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url, auth: new Headers(init?.headers).get('Authorization') });
    return answer();
  });
});
afterEach(() => {
  block?.remove();
  delete (globalThis as any).window.AIMEAT;
  vi.unstubAllGlobals();
});

function page(uiLayout?: unknown): void {
  block = doc.createElement('script');
  block.id = 'aimeat-app-ref';
  block.textContent = appRefSnippet({ owner: 'alice', filename: 'shop.html', baseUrl: 'https://node.test', uiLayout })
    .replace(/^<script[^>]*>/, '').replace(/<\/script>$/, '');
  doc.head.appendChild(block);
}
const signIn = (): void => { (globalThis as any).window.AIMEAT = { auth: { getSession: () => ({ jwt: 'tok' }) } }; };

describe('loadLayout', () => {
  it('an open app: asks the address without a session, signed in or not', async () => {
    page();
    signIn();
    expect(await loadLayout('alice', 'shop.html')).toEqual(NOW);
    expect(calls).toEqual([{ url: expect.stringContaining('/v1/apps/alice/shop.html/ui?catalogue=none'), auth: null }]);
  });

  it('a closed app, nobody signed in: draws the page\'s own layout and sends nothing', async () => {
    page(IN_PAGE);
    expect(await loadLayout('alice', 'shop.html')).toEqual(IN_PAGE);
    expect(calls).toEqual([]);
  });

  it('a closed app without a stored layout: null, and sends nothing', async () => {
    page(null);
    expect(await loadLayout('alice', 'shop.html')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('a closed app, signed in: asks with the session and draws what is stored now', async () => {
    page(IN_PAGE);
    signIn();
    expect(await loadLayout('alice', 'shop.html')).toEqual(NOW);
    expect(calls.map(c => c.auth)).toEqual(['Bearer tok']);
  });

  it('a closed app, signed in, whose owner removed the layout: null', async () => {
    page(IN_PAGE);
    signIn();
    answer = () => data({ layout: null, version: null, source: 'none' });
    expect(await loadLayout('alice', 'shop.html')).toBeNull();
  });

  it.each([
    ['answers as for an app that is not published', () => data({ layout: null, version: null, source: 'unpublished' })],
    ['refuses', () => data({}, 403)],
    ['cannot be reached', () => { throw new Error('offline'); }],
  ])('FAILURE: a closed app, signed in, and the node %s: keeps the page\'s own layout', async (_name, say) => {
    page(IN_PAGE);
    signIn();
    answer = say as () => Response;
    expect(await loadLayout('alice', 'shop.html')).toEqual(IN_PAGE);
  });

  it.each([['alice', 'shop'], ['alice@node.test', 'shop.html'], ['alice@node.test', 'shop']])('a closed app that names itself %s, %s: draws the page\'s own layout', async (owner, filename) => {
    page(IN_PAGE);
    expect(await loadLayout(owner, filename)).toEqual(IN_PAGE);
  });

  it.each([['alice', 'other.html'], ['alicea', 'shop.html'], ['alice', 'sho']])('the layout of another app (%s, %s) is asked from its address', async (owner, filename) => {
    page(IN_PAGE);
    expect(await loadLayout(owner, filename)).toEqual(NOW);
    expect(calls).toHaveLength(1);
  });
});
