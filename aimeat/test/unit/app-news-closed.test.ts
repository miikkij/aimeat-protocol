/**
 * @file app-news-closed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app-info mark's script (public/js/app-news.js) on a node that shows its content to its
 *   own accounts only: the mark's data says `closed`, and the script asks no visitor's stream there,
 *   which the gate refused with 401. The sign-in opens the stream, also when the app's sign-in library
 *   loaded after the script. On an open node a signed-out page still asks the visitor's stream.
 *   The script runs in node:vm with a small stand-in page: the test needs only what it asks for.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-news-closed.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovellus-suljetulla-paikalla-tietomerkin-skripti-pyyt-vierai).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { appInfoBadgeSnippet } from '../../src/utils/app-info-badge.js';

const SCRIPT = readFileSync(fileURLToPath(new URL('../../public/js/app-news.js', import.meta.url)), 'utf-8');

const WORDS = { draft: '', draftBy: '', draftSaved: '', draftStale: '', draftOpen: '', tuck: '', untuck: '', reloaded: '' };

function snippet(closed?: boolean): string {
  return appInfoBadgeSnippet({
    appId: 'alice/a.html', version: 2, tucked: false, moreUrl: '/v1/appcat?app=alice%2Fa.html',
    open: 'About', title: 'About', versionLine: 'Version 2', changesTitle: 'What changed', changes: [], more: 'More',
    words: WORDS, ...(closed === undefined ? {} : { closed }),
  });
}

/** The JSON the snippet hands the script. */
function dataOf(html: string): Record<string, unknown> {
  const m = /<script type="application\/json" id="aimeat-app-info-data">(.*?)<\/script>/.exec(html);
  return JSON.parse(m![1]);
}

type Listener = (...args: unknown[]) => void;

/** A stand-in page for the script, with the app's sign-in library as `auth` (or none). */
function page(data: Record<string, unknown>) {
  const fetches: string[] = [];
  const streams: string[] = [];
  const loginListeners: Listener[] = [];
  let sessionNow: null | { fetch: (url: string) => Promise<unknown> } = null;
  const classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  const el = { addEventListener() {}, querySelector: () => null, contains: () => false };
  const loadListeners: Listener[] = [];
  const auth = {
    getSession: () => sessionNow,
    on: (evt: string, fn: Listener) => { if (evt === 'login') loginListeners.push(fn); },
  };
  const win: Record<string, unknown> = {
    addEventListener: (evt: string, fn: Listener) => { if (evt === 'load') loadListeners.push(fn); },
    innerHeight: 800,
  };
  const ctx = {
    window: win,
    document: {
      readyState: 'loading',
      hidden: false,
      documentElement: { classList, lang: 'en' },
      getElementById: (id: string) => id === 'aimeat-app-info' ? el
        : id === 'aimeat-app-info-data' ? { textContent: JSON.stringify(data) } : null,
      addEventListener() {},
      querySelectorAll: () => [],
    },
    location: { origin: 'https://a.node.example', reload() {} },
    navigator: { language: 'en' },
    fetch: (url: string) => {
      fetches.push(url);
      return Promise.resolve({ status: 401, ok: false, json: () => Promise.resolve({}) });
    },
    EventSource: class { constructor(url: string) { streams.push(url); } close() {} },
    setTimeout, clearTimeout, console, JSON, Promise, Date, Number, String, Math, Intl,
  };
  vm.createContext(ctx);
  return {
    fetches, streams,
    run() { vm.runInContext(SCRIPT, ctx); },
    loadAuth() { win.AIMEAT = { auth }; },
    load() { ctx.document.readyState = 'complete'; loadListeners.forEach((fn) => fn()); },
    signIn() {
      sessionNow = {
        fetch: (url: string) => { fetches.push('signed:' + url); return Promise.resolve({ ok: true, data: { ticket: 't1' } }); },
      };
      loginListeners.forEach((fn) => fn(sessionNow));
    },
    listeners: () => loginListeners.length,
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the app-info mark on a closed node', () => {
  it('says closed in the data on a closed node, and nothing on an open one', () => {
    expect(dataOf(snippet(true)).closed).toBe(true);
    expect(dataOf(snippet(false))).not.toHaveProperty('closed');
    expect(dataOf(snippet())).not.toHaveProperty('closed');
  });

  it('asks no visitor stream on a closed node, and opens the signed stream at the sign-in', async () => {
    const p = page(dataOf(snippet(true)));
    p.loadAuth();
    p.run();
    p.load();
    await settle();
    expect(p.fetches.filter((u) => u.includes('visitor-ticket'))).toEqual([]);
    expect(p.streams).toEqual([]);
    p.signIn();
    await settle();
    expect(p.fetches).toContain('signed:/v1/events/ticket');
    expect(p.streams).toEqual(['/v1/events?ticket=t1']);
  });

  it('hears the sign-in also when the app loads its sign-in library after the script', async () => {
    const p = page(dataOf(snippet(true)));
    p.run();
    p.loadAuth();
    p.load();
    await settle();
    expect(p.listeners()).toBe(1);
    p.signIn();
    await settle();
    expect(p.streams).toEqual(['/v1/events?ticket=t1']);
  });

  it('FAILURE: an open node still asks a visitor stream for a signed-out page', async () => {
    const p = page(dataOf(snippet(false)));
    p.loadAuth();
    p.run();
    p.load();
    await settle();
    expect(p.fetches).toContain('/v1/events/visitor-ticket');
  });
});
