/**
 * @file app-news-closed.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The app-info mark's script (public/js/app-news.js) on a node that shows its content to its
 *   own accounts only: the mark's data says `closed`, and the script asks no visitor's stream there,
 *   which the gate refused with 401. The sign-in opens the stream, also when the app's sign-in library
 *   loaded after the script. On an open node a signed-out page still asks the visitor's stream.
 *   The script runs in node:vm with a small stand-in page: the test needs only what it asks for.
 *   An app a visitor without an account may not follow says `gated` (appInfoMarkFor, by the rule
 *   POST /v1/events/visitor-ticket asks), and the script asks no visitor's stream for it either.
 *   FIRST FAIL (gated): before the change appInfoMarkFor had no `gated` and the script asked the
 *   visitor's stream, which answered 404.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-news-closed.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-15 — `gated`: an app a visitor may not follow (seventh chat walk).
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovellus-suljetulla-paikalla-tietomerkin-skripti-pyyt-vierai).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { appInfoBadgeSnippet } from '../../src/utils/app-info-badge.js';
import { appInfoMarkFor, appStreamTopic } from '../../src/services/app/news.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AppRecord, Storage } from '../../src/storage/interface.js';

const SCRIPT = readFileSync(fileURLToPath(new URL('../../public/js/app-news.js', import.meta.url)), 'utf-8');

const WORDS = { draft: '', draftBy: '', draftSaved: '', draftStale: '', draftOpen: '', tuck: '', untuck: '', reloaded: '' };

function snippet(closed?: boolean, gated?: boolean): string {
  return appInfoBadgeSnippet({
    appId: 'alice/a.html', version: 2, tucked: false, moreUrl: '/v1/appcat?app=alice%2Fa.html',
    open: 'About', title: 'About', versionLine: 'Version 2', changesTitle: 'What changed', changes: [], more: 'More',
    words: WORDS, ...(closed === undefined ? {} : { closed }), ...(gated === undefined ? {} : { gated }),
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

describe('the app-info mark of an app a visitor may not follow (gated)', () => {
  it('asks no visitor stream for a gated app, and opens the signed stream at the sign-in', async () => {
    expect(dataOf(snippet(false, true)).gated).toBe(true);
    const p = page(dataOf(snippet(false, true)));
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
});

describe('appInfoMarkFor decides gated by the rule the ticket route asks', () => {
  const config = { baseUrl: 'https://node.example', contentAccess: 'public' } as unknown as AimeatConfig;
  const app = (over: Record<string, unknown> = {}) => ({
    ownerName: 'alice', ownerGaii: 'alice@node', filename: 'a.html', versionNumber: 2, createdAt: '2026-12-15T00:00:00.000Z',
    manifest: {}, accessCode: null, operatorHidden: false, access: 'anyone', ...over,
  }) as unknown as AppRecord;
  // The app is found by its owner and name; every other storage read answers nothing, so the news falls
  // back to the version alone.
  const storageWith = (a: AppRecord) => new Proxy({}, {
    get: (_t, name) => async (...args: unknown[]) => (name === 'getAppByOwnerName' && args[0] === 'alice' && args[1] === 'a.html' ? a : null),
  }) as unknown as Storage;

  it('says gated for an app that needs a sign-in, an access code or an operator hide, which the ticket route refuses a visitor', async () => {
    for (const over of [{ access: 'signed-in' }, { accessCode: 'x' }, { operatorHidden: true }]) {
      const a = app(over);
      const info = await appInfoMarkFor(storageWith(a), config, a, 'en');
      expect(info?.gated, JSON.stringify(over)).toBe(true);
      expect(await appStreamTopic(storageWith(a), config, null, 'alice/a.html'), JSON.stringify(over)).toBeNull();
    }
  });

  it('with public reports on, the panel names where to report the app, and the owner cannot take it away', async () => {
    const a = app({ manifest: { marks: { info: false, tucked: true } } });
    expect(await appInfoMarkFor(storageWith(a), config, a, 'en')).toBeUndefined();
    const info = await appInfoMarkFor(storageWith(a), { ...config, publicReports: true } as AimeatConfig, a, 'en');
    expect(info?.reportUrl).toBe('https://node.example/v1/report?url=https%3A%2F%2Fnode.example%2Fv1%2Fapps%2Falice%2Fa.html');
    expect(info?.tucked).toBe(false);
    const plain = app();
    expect(await appInfoMarkFor(storageWith(plain), config, plain, 'en')).not.toHaveProperty('reportUrl');
  });

  it('FAILURE: an app anyone can open is not gated, and the ticket route lets a visitor follow it', async () => {
    const a = app();
    const info = await appInfoMarkFor(storageWith(a), config, a, 'en');
    expect(info).toBeDefined();
    expect(info).not.toHaveProperty('gated');
    expect(await appStreamTopic(storageWith(a), config, null, 'alice/a.html')).toEqual({ id: 'alice/a.html', builder: false });
  });
});
