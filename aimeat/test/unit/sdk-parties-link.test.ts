/**
 * @file test/unit/sdk-parties-link.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The aimeat-parties library and a mailed sign-in link (security review portion 56,
 *   F-3c5988a471 and F-422b6e0361). A link somebody else sent does not sign the person in: the page names
 *   the app and the address and waits for a press. The browser that asked for the link goes on with no
 *   press, an app with its own screen and a program without one finish through openLink(), and a
 *   request never leaves the node with the person's sign-in.
 *
 *   FIRST FAIL: against the library before the change the first test finds the sender's session kept
 *   and no question on the page, and fetch('.evil.example/x') sends the sign-in to that host.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';
import { emailHashOf } from '../../src/services/app-parties/contract.js';

declare const document: any;
declare const window: any;

type Sent = { url: string; method: string; body: any; auth: string | null };
let restore: () => void;
let sent: Sent[];
let node: Record<string, (body: any) => { status: number; body: any }>;
let address: string;
let events: any[];
const nativeFetch = globalThis.fetch;
const APP = '/v1/apps/dave/club.html';
const LINK = 'https://club.apps.node.test/?aimeat_party_link=TOKEN&tab=2';
const ok = (data: any, status = 200) => ({ status, body: { ok: true, data } });
const no = (status: number, code: string) => ({ status, body: { ok: false, error: { code, message: code } } });
const preview = (over: any = {}) => ok({ app: 'club', party: { uid: 'p-mallory', email: 'm***@evil.example' }, first_sign_in: false, expires_at: '2026-12-25T12:00:00Z', asked: false, ...over });
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
const dialogs = () => document.body.children.filter((n: any) => n.tagName === 'DIALOG');
const button = (what: string) => dialogs()[0].getElementsByTagName('button').find((b: any) => b.getAttribute('data-party-link') === what);
const paths = () => sent.map((s) => s.url.replace('https://node.test' + APP, ''));

/** Open the app's page with the library, as a new tab does. */
async function openPage(href: string, o: { meta?: string; asked?: any; session?: string; lang?: string } = {}) {
  vi.resetModules();
  address = href;
  sent = [];
  events = [];
  restore = installGlobals({ nodeId: 'node-1', baseUrl: 'https://node.test', location: { href, protocol: 'https:', origin: 'https://club.apps.node.test', search: o.lang ? '?lang=' + o.lang : '', pathname: '/', hash: '' } });
  (globalThis as any).history = window.history = { state: null, replaceState: (_s: any, _t: string, url: string) => { address = url; } };
  window.dispatchEvent = (e: any) => { events.push(e.detail); return true; };
  (globalThis as any).fetch = async (url: string, init: any = {}) => {
    const s = { url, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers?.Authorization ?? null };
    sent.push(s);
    const h = node[s.method + ' ' + url.replace('https://node.test' + APP, '')];
    const a = h ? h(s.body) : no(404, 'NOT_FOUND');
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  };
  const ref = document.createElement('script');
  ref.id = 'aimeat-app-ref';
  ref.textContent = JSON.stringify({ owner: 'dave', app_id: 'club.html' });
  document.head.appendChild(ref);
  if (o.meta) { const m = document.createElement('meta'); m.setAttribute('name', 'aimeat-party-link'); m.setAttribute('content', o.meta); document.head.appendChild(m); }
  if (o.asked) localStorage.setItem('aimeat-party-asked:dave/club.html', JSON.stringify(o.asked));
  if (o.session) sessionStorage.setItem('aimeat-party-session', o.session);
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/parties/index.js');
  await settle();
  return window.AIMEAT.parties;
}
const session = () => sessionStorage.getItem('aimeat-party-session');
const verify = () => ok({ token: 'aimeat_party_M', party: { uid: 'p-mallory' }, role: 'member' });

afterEach(() => { restore(); globalThis.fetch = nativeFetch; });

describe('a link that this browser did not ask for', () => {
  it('signs in only at the press, after the page has named the app and the address', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': verify };
    const parties = await openPage(LINK);
    expect(session()).toBeNull();
    expect(paths()).toEqual(['/parties/verify/preview']);
    expect(sent[0]!.body).toEqual({ token: 'TOKEN' });
    expect(address).toBe('https://club.apps.node.test/?tab=2');
    expect(dialogs()).toHaveLength(1);
    expect(dialogs()[0].textContent).toContain('Sign in to club');
    expect(dialogs()[0].textContent).toContain('m***@evil.example');
    let ready = false;
    parties.ready().then(() => { ready = true; });
    await settle();
    expect(ready, 'the app waits behind the question').toBe(false);

    button('sign-in').click();
    await settle();
    expect([ready, session(), dialogs().length]).toEqual([true, 'aimeat_party_M', 0]);
    expect(events).toEqual([{ signedIn: true }]);
  });

  it('Not now leaves the person signed out and spends nothing', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': verify };
    const parties = await openPage(LINK);
    button('not-now').click();
    await parties.ready();
    expect([parties.signedIn(), paths(), dialogs().length]).toEqual([false, ['/parties/verify/preview'], 0]);
  });

  it('says who is signed in in this tab when it is another person, and keeps them until the press', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': verify, 'GET /parties/me': () => ok({ party: { uid: 'p-alice', email: 'alice@example.org' }, role: 'member', app: 'dave/club.html' }) };
    await openPage(LINK, { session: 'aimeat_party_A' });
    expect(dialogs()[0].textContent).toContain('alice@example.org');
    expect(session()).toBe('aimeat_party_A');
    button('not-now').click();
    await settle();
    expect(session()).toBe('aimeat_party_A');
  });

  it('asks in the reader\'s language', async () => {
    node = { 'POST /parties/verify/preview': () => preview() };
    await openPage(LINK, { lang: 'fi' });
    expect(dialogs()[0].textContent).toContain('Kirjaudu sovellukseen club');
  });

  it('a link that is used while the question stands says so and takes no second press', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': () => no(401, 'LINK_INVALID') };
    await openPage(LINK);
    button('sign-in').click();
    await settle();
    expect(dialogs()[0].textContent).toContain('This link has been used or has expired.');
    expect([button('sign-in').disabled, session()]).toEqual([true, null]);
  });

  it('a used link shows no question, and a node that could not be asked still lets the person decide', async () => {
    node = { 'POST /parties/verify/preview': () => no(401, 'LINK_INVALID') };
    const parties = await openPage(LINK);
    await parties.ready();
    expect([dialogs().length, await parties.waitingLink()]).toEqual([0, null]);
    restore();
    node = { 'POST /parties/verify/preview': () => no(429, 'RATE_LIMITED'), 'POST /parties/verify': verify };
    await openPage(LINK);
    expect(dialogs()[0].textContent).toContain('We could not check whose link this is.');
    button('sign-in').click();
    await settle();
    expect(session()).toBe('aimeat_party_M');
  });
});

describe('the ways that need no extra press', () => {
  it('the browser that asked for the link opens it at once, and the mark holds no address', async () => {
    node = { 'POST /parties/signin': () => ok({ sent: true, note: 'n' }, 202) };
    const first = await openPage('https://club.apps.node.test/');
    expect(await first.signIn(' Alice@example.org')).toEqual({ sent: true, note: 'n' });
    const kept = JSON.parse(localStorage.getItem('aimeat-party-asked:dave/club.html')!);
    const mark = emailHashOf('alice@example.org');
    expect(kept.mark, 'the hash the node compares with').toBe(mark);
    expect(JSON.stringify(kept)).not.toContain('alice');
    restore();
    node = { 'POST /parties/verify/preview': (b) => preview({ asked: b.asked === mark }), 'POST /parties/verify': verify };
    const parties = await openPage(LINK, { asked: kept });
    await parties.ready();
    expect([session(), dialogs().length]).toEqual(['aimeat_party_M', 0]);
    expect(localStorage.getItem('aimeat-party-asked:dave/club.html')).toBeNull();
  });

  it('a mark older than a link lives is not sent', async () => {
    node = { 'POST /parties/verify/preview': (b) => preview({ asked: !!b.asked }) };
    await openPage(LINK, { asked: { mark: 'MARK', at: Date.now() - 31 * 60 * 1000 } });
    expect(dialogs()).toHaveLength(1);
  });

  it('an app with its own screen gets the facts and opens the link itself', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': verify };
    const parties = await openPage(LINK, { meta: 'own' });
    await parties.ready();
    expect([dialogs().length, session()]).toEqual([0, null]);
    expect(await parties.waitingLink()).toEqual({ app: 'club', email: 'm***@evil.example', first_sign_in: false, expires_at: '2026-12-25T12:00:00Z' });
    const [one, two] = await Promise.all([parties.openLink(), parties.openLink()]);
    expect([one.role, two.role, session()]).toEqual(['member', 'member', 'aimeat_party_M']);
    expect(paths().filter((p) => p === '/parties/verify'), 'two presses open the link once').toHaveLength(1);
    expect(await parties.waitingLink()).toBeNull();
    await expect(parties.openLink()).rejects.toMatchObject({ code: 'NO_LINK' });
  });

  it('a program with no person at the screen finishes with openLink(), and the question goes', async () => {
    node = { 'POST /parties/verify/preview': () => preview(), 'POST /parties/verify': verify };
    const parties = await openPage(LINK);
    await parties.openLink();
    await parties.ready();
    expect([session(), dialogs().length]).toEqual(['aimeat_party_M', 0]);
  });
});

describe('where a request with the sign-in goes', () => {
  it('fetch() and data stay on the node', async () => {
    node = { 'GET /party-data/cart': () => ok({ key: 'cart', value: { items: [1] } }) };
    const parties = await openPage('https://club.apps.node.test/', { session: 'aimeat_party_A' });
    for (const path of ['.evil.example/x', '@evil.example/x', 'https://evil.example/x', APP + '/party-data/../parties/me', APP + '/party-data/%2e%2e']) {
      await expect(parties.fetch(path), path).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await expect(parties.data.get('..')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(parties.data.set('.', 1)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(parties.data.remove('..')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(sent).toEqual([]);
    expect(await parties.data.get('cart')).toEqual({ items: [1] });
    expect(await parties.fetch(APP + '/party-data/cart')).toMatchObject({ ok: true });
    expect(sent.map((s) => s.auth)).toEqual(['Bearer aimeat_party_A', 'Bearer aimeat_party_A']);
  });
});
