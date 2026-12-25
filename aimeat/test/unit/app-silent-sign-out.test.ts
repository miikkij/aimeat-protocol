/**
 * @file app-silent-sign-out.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The sign-out bridge (src/static/app-silent.js, `?mode=logout`) without a browser. Any page
 *   of the app address families may frame it, so it takes the token the embedding app holds, from that
 *   app's own window and address only, and lets the node decide (security review portion 55,
 *   F-04c681c119). Opened in a window of its own it asks the person and signs out at the press; framed,
 *   it never shows that page. The module it loads is not reachable here, so the requests are those of
 *   its fallback; app-frame-core.js has its own test (sign-out-of-node.test.ts).
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/app-silent-sign-out.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. On app-silent.js v1.3.0 the first case failed: the session ended with no
 *     token asked.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const APP = 'https://x.apps.node.test';
const source = readFileSync(new URL('../../src/static/app-silent.js', import.meta.url), 'utf8');

function el(tag: string): any {
  const kids: any[] = [], heard: Record<string, () => void> = {};
  return {
    tag, kids, attrs: {} as Record<string, string>, dataset: {}, textContent: '', className: '', removed: false,
    setAttribute(k: string, v: string) { this.attrs[k] = v; },
    appendChild(c: any) { kids.push(c); return c; },
    addEventListener(t: string, fn: () => void) { heard[t] = fn; },
    press() { heard.click?.(); }, remove() { this.removed = true; },
  };
}
const all = (node: any): any[] => [node, ...node.kids.flatMap(all)];

/** Run the page. `framed` puts the app around it; the node answers a sign-out with `revoked`. */
function open(query: string, framed: boolean, revoked = true) {
  const posted: Array<{ data: any; to: string }> = [];
  const sent: any[] = [];
  const listeners: Array<(e: any) => void> = [];
  const parent = { postMessage: (data: any, to: string) => { posted.push({ data, to }); } };
  const document: any = { referrer: '', head: el('head'), body: el('body'), documentElement: el('html'), createElement: el, title: '' };
  const win: any = {
    document, URLSearchParams, URL, JSON, String, Object, Promise, console, setTimeout, clearTimeout, encodeURIComponent,
    navigator: { language: 'fi-FI' },
    location: { search: query, host: 'node.test', ancestorOrigins: framed ? [APP] : [] },
    localStorage: { getItem: () => null },
    addEventListener: (_t: string, fn: any) => { listeners.push(fn); },
    removeEventListener: (_t: string, fn: any) => { listeners.splice(listeners.indexOf(fn), 1); },
    fetch: async (url: string, init: any) => { sent.push({ url, body: init?.body ? JSON.parse(init.body) : undefined }); return { json: async () => ({ ok: true, data: { revoked } }) }; },
  };
  win.window = win;
  win.parent = framed ? parent : win;
  vm.runInContext(source, vm.createContext(win));
  return { posted, sent, document, say: (e: any) => listeners.slice().forEach(fn => fn(e)), parent };
}
const answers = (p: ReturnType<typeof open>) => p.posted.filter(m => m.data.type === 'aimeat_app_logout');

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the sign-out bridge in a frame', () => {
  it('ends nothing for an app that shows no token, and says the person has to confirm', async () => {
    vi.useFakeTimers();
    const p = open('?mode=logout', true);
    await vi.advanceTimersByTimeAsync(2500);
    expect(p.sent).toEqual([]);
    expect(answers(p)).toEqual([{ data: { type: 'aimeat_app_logout', result: { ok: false, error: 'confirm' } }, to: APP }]);
    expect(p.document.body.kids).toEqual([]);
  });

  it('takes a token from the embedding app\'s own window and address only', async () => {
    vi.useFakeTimers();
    const p = open('?mode=logout', true);
    p.say({ source: {}, origin: APP, data: { type: 'aimeat_app_logout_proof', token: 'other window' } });
    p.say({ source: p.parent, origin: 'https://y.apps.node.test', data: { type: 'aimeat_app_logout_proof', token: 'other address' } });
    await vi.advanceTimersByTimeAsync(2500);
    expect(p.sent).toEqual([]);
  });

  it.each([[true, { ok: true }], [false, { ok: false, error: 'confirm' }]])('hands the node the app\'s token; the node answers revoked %s', async (revoked, result) => {
    const p = open('?mode=logout', true, revoked);
    p.say({ source: p.parent, origin: APP, data: { type: 'aimeat_app_logout_proof', token: 'live' } });
    await vi.waitFor(() => expect(answers(p)).toHaveLength(1));
    expect(p.sent).toEqual([{ url: '/v1/auth/revoke', body: { for_app: { origin: APP, token: 'live' } } }]);
    expect(answers(p)[0].data.result).toEqual(result);
  });
});

describe('the sign-out page in a window of its own', () => {
  it('asks first, and signs out at the press, in the person\'s language', async () => {
    const p = open('?mode=logout', false);
    const button = all(p.document.body).find(e => e.tag === 'button');
    expect(button.textContent).toBe('Kirjaudu ulos');
    expect(p.sent).toEqual([]);
    button.press();
    await vi.waitFor(() => expect(all(p.document.body).find(e => e.tag === 'p').textContent).toContain('Olet kirjautunut ulos'));
    expect(p.sent).toEqual([{ url: '/v1/auth/revoke', body: undefined }]);
  });

  it('shows nothing for the silent sign-in', () => {
    const p = open('?scope=memory:read', false);
    expect(p.document.body.kids).toEqual([]);
    expect(p.sent).toEqual([]);
  });
});
