/**
 * @file test/unit/app-frame-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app in the node's isolated frame keeps in the browser belongs to one person
 *   (security review portion 55, F-50a91335fc). The page around the frame (src/static/app-frame.js), run
 *   as the browser module it is over a small DOM stub: whose data a frame starts with, when the frame is
 *   built anew for another person, what a sign-out leaves, what happens to data from before the areas had
 *   a name, and that the library's session is written nowhere.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/app-frame-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial. The cases marked "failed before the change" were red on app-frame.js v1.5.0.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const NODE = 'https://node.test';
const g = globalThis as any;
const listeners: Array<(e: any) => void> = [];
const opened: string[] = [];
const store = new Map<string, string>();
const tab = new Map<string, string>();
let frame: any;
let builds = 0;
let silent: () => any;
let token: (body: any) => any;
let status = 200;
const popup = { closed: false };

const storage = (map: Map<string, string>) => ({
    get length() { return map.size; }, key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, String(v)); }, removeItem: (k: string) => { map.delete(k); },
});
const el = (): any => ({
    attrs: {} as Record<string, string>, contentWindow: {},
    setAttribute(k: string, v: string) { this.attrs[k] = v; }, replaceWith(next: any) { frame = next; builds += 1; },
});
function jwt(owner: string, secondsLeft = 3600): string {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'none' })}.${b({ sub: `app-x#${owner}@n1`, owner, node: 'n1', roles: ['app'], exp: Math.floor(Date.now() / 1000) + secondsLeft })}.sig`;
}
/** The node's own stored session, as its pages write it. */
const signedIn = (owner: string, secondsLeft = 3600) => store.set('aimeat_session', JSON.stringify({ owner, ghii: `${owner}@n1`, jwt: jwt(owner, secondsLeft) }));

const ON_NODE = { path: '/v1/apps/bob/quiz.html', origin: NODE, dataset: {} };
const ON_SHARED = { path: '/bob/quiz.html', origin: 'https://apps.node.test', dataset: { aimeatApp: 'bob/quiz.html', aimeatNode: NODE } };
async function open(at: { path: string; origin: string; dataset: Record<string, string> } = ON_NODE): Promise<void> {
    vi.resetModules();
    listeners.length = 0; builds = 0;
    g.location = { origin: at.origin, pathname: at.path, search: '', hash: '' };
    g.document = { title: '', body: { dataset: at.dataset, appendChild(c: any) { frame = c; } }, createElement: el, getElementById: () => null };
    g.localStorage = storage(store);
    Object.defineProperty(g, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
    g.window = {
        localStorage: g.localStorage, sessionStorage: storage(tab), screen: {},
        addEventListener: (t: string, fn: any) => { if (t === 'message') listeners.push(fn); },
        removeEventListener: (_t: string, fn: any) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
        open: (url: string) => { opened.push(url); return popup; },
    };
    g.fetch = async (url: string, init: any = {}) => {
        if (String(url) === '/v1/app-grants/token') { const s = status; return { status: s, json: async () => token(JSON.parse(init.body)) }; }
        if (String(url) === '/v1/auth/revoke') return { status: 200, json: async () => ({ ok: true, data: { revoked: true } }) };
        return { status: 200, json: async () => ({ ok: true, data: silent() }) };
    };
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    await import('../../src/static/app-frame.js');
}
const boot = () => JSON.parse(frame.name.slice('aimeat-frame:'.length));
const tell = (e: any) => listeners.slice().forEach(fn => fn(e));
const write = (key: string, value: string, area = 'ls') => tell({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_store', area, action: 'set', key, value, secret: boot().secret } });
/** Ask the page; undefined when it gave no answer (the frame that asked was replaced). */
async function ask(op: string, extra: object = {}): Promise<any> {
    let said: any;
    tell({ source: frame.contentWindow, origin: 'null', ports: [{ postMessage: (m: any) => { said = m.result; } }], data: { type: 'aimeat_frame_req', id: 'r', op, secret: boot().secret, ...extra } });
    await vi.advanceTimersByTimeAsync(20);
    return said;
}
/** Sign `owner` in through the node's window. */
async function consent(owner: string): Promise<any> {
    token = () => ({ ok: true, data: { access_token: jwt(owner), refresh_token: `refresh-${owner}` } });
    let said: any;
    const before = opened.length;
    tell({ source: frame.contentWindow, origin: 'null', ports: [{ postMessage: (m: any) => { said = m.result; } }], data: { type: 'aimeat_frame_req', id: 'c', op: 'consent', secret: boot().secret } });
    // The PKCE digest is real work, outside the fake timers.
    while (opened.length === before) { await new Promise(r => setImmediate(r)); await vi.advanceTimersByTimeAsync(1); }
    const state = new URL(opened.at(-1)!, NODE).searchParams.get('state');
    tell({ origin: NODE, source: popup, data: { type: 'aimeat_app_grant', code: 'c', state } });
    await vi.advanceTimersByTimeAsync(20);
    return said;
}
const flushed = () => vi.advanceTimersByTimeAsync(300);
const all = () => JSON.stringify([...store, ...tab]);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    store.clear(); tab.clear(); opened.length = 0; status = 200;
    silent = () => ({ ok: false, error: 'login_required' });
    token = () => ({ ok: false, error: { code: 'INVALID_GRANT' } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('on the node\'s own address', () => {
    it('what alice\'s app kept is not in carol\'s frame, and alice finds it again (failed before the change)', async () => {
        signedIn('alice');
        await open();
        write('note', 'alice\'s'); write('step', '3', 'ss');
        await flushed();
        signedIn('carol');
        await open();
        expect(boot()).toMatchObject({ ls: {}, ss: {} });
        write('note', 'carol\'s');
        await flushed();
        signedIn('alice');
        await open();
        expect(boot()).toMatchObject({ ls: { note: 'alice\'s' }, ss: { step: '3' } });
    });

    it('the library\'s session is written nowhere, and a reload inside the frame still has it (failed before the change)', async () => {
        signedIn('alice');
        await open();
        write('aimeat_session', '{"jwt":"app-token"}');
        await flushed();
        store.delete('aimeat_session');
        expect(all()).not.toContain('app-token');
        tell({ source: frame.contentWindow, origin: 'null', data: { type: 'aimeat_frame_boot', path: ON_NODE.path } });
        expect(boot().ls.aimeat_session).toBe('{"jwt":"app-token"}');
    });

    it('a sign-out answers the app, then leaves a frame for nobody (failed before the change)', async () => {
        signedIn('alice');
        await open();
        write('note', 'alice\'s');
        expect(await ask('logout')).toEqual({ ok: true });
        expect(builds).toBe(0);
        await vi.advanceTimersByTimeAsync(1100);
        expect(builds).toBe(1);
        expect(boot()).toMatchObject({ ls: {} });
        expect(store.has('aimeat_session')).toBe(false);
        // The next person at the same open page gets their own, and alice hers later.
        silent = () => ({ ok: true, access_token: jwt('carol') });
        expect(await ask('login')).toMatchObject({ ok: true });
        write('note', 'carol\'s');
        await flushed();
        signedIn('alice');
        await open();
        expect(boot().ls.note).toBe('alice\'s');
    });

    it('a renewal that brings another person builds a new frame with their data, and gives the old document no token (failed before the change)', async () => {
        store.set('aimeat_frame_ls:bob/quiz.html|p:carol@n1', '{"note":"carol\'s"}');
        signedIn('alice');
        await open();
        write('note', 'alice\'s');
        silent = () => ({ ok: true, access_token: jwt('carol') });
        expect(await ask('login')).toBeUndefined();
        expect(builds).toBe(1);
        expect(boot().ls).toMatchObject({ note: 'carol\'s' });
        expect(await ask('login')).toMatchObject({ ok: true });
        expect(builds).toBe(1);
    });

    it('the same person\'s renewal changes nothing', async () => {
        signedIn('alice');
        await open();
        silent = () => ({ ok: true, access_token: jwt('alice') });
        expect(await ask('login')).toMatchObject({ ok: true });
        expect(builds).toBe(0);
    });

    it('a session that ran out, which the node confirms, does not name its person at the next open', async () => {
        signedIn('alice', -10);
        await open();
        expect(await ask('login')).toMatchObject({ error: 'login_required' });
        expect(builds).toBe(0);
        expect(store.has('aimeat_session')).toBe(false);
        // A session that still counts stays: a person of another node has no cookie here.
        signedIn('alice');
        await open();
        await ask('login');
        expect(store.has('aimeat_session')).toBe(true);
    });
});

describe('data from before the areas had a name', () => {
    const OLD = 'aimeat_frame_ls:bob/quiz.html';
    it('goes to the person its session names, once, without the session, for every app (failed before the change)', async () => {
        store.set(OLD, JSON.stringify({ aimeat_session: JSON.stringify({ owner: 'alice', ghii: 'alice@n1', jwt: 'secret-a' }), note: 'alice\'s' }));
        store.set('aimeat_frame_ls:bob/other.html', JSON.stringify({ aimeat_session: JSON.stringify({ owner: 'alice', jwt: jwt('alice') }), note: 'other' }));
        tab.set('aimeat_frame_ss:bob/quiz.html', '{"step":"2"}');
        signedIn('carol');
        await open();
        expect(boot()).toMatchObject({ ls: {}, ss: {} });
        expect(all()).not.toContain('secret-a');
        expect([...store.keys()].filter(k => k.startsWith('aimeat_frame_ls:')).sort()).toEqual(['aimeat_frame_ls:bob/other.html|p:alice@n1', `${OLD}|p:alice@n1`]);
        signedIn('alice');
        await open();
        expect(boot()).toMatchObject({ ls: { note: 'alice\'s' }, ss: { step: '2' } });
    });

    it('that names nobody is not shown to a person who is signed in, and stays for nobody', async () => {
        store.set(OLD, '{"note":"whose?"}');
        signedIn('alice');
        await open();
        expect(boot().ls).toEqual({});
        store.delete('aimeat_session');
        await open();
        expect(boot().ls).toEqual({ note: 'whose?' });
        // Someone signs in: they take what was written since the page opened, and nothing older.
        write('score', '7');
        silent = () => ({ ok: true, access_token: jwt('alice') });
        await ask('login');
        await flushed();
        expect(JSON.parse(store.get(`${OLD}|p:alice@n1`)!)).toEqual({ score: '7' });
        expect(JSON.parse(store.get(OLD)!)).toEqual({ note: 'whose?' });
    });
});

describe('on the address such apps share', () => {
    it('USE: what a visitor did before signing in goes along at the first sign-in, with no new frame', async () => {
        await open(ON_SHARED);
        write('score', '7');
        await flushed();
        await open(ON_SHARED);   // the next visit, still nobody
        expect(boot().ls).toEqual({ score: '7' });
        expect(await consent('alice')).toMatchObject({ access_token: expect.any(String) });
        expect(builds).toBe(0);
        await flushed();
        expect(JSON.parse(store.get('aimeat_frame_ls:bob/quiz.html|p:alice@n1')!)).toEqual({ score: '7' });
        expect(store.has('aimeat_frame_ls:bob/quiz.html')).toBe(false);
    });

    it('USE: a person who comes back gets their data and stays signed in in the new frame', async () => {
        store.set('aimeat_frame_ls:bob/quiz.html|p:alice@n1', '{"score":"9"}');
        await open(ON_SHARED);
        expect(await consent('alice')).toBeUndefined();
        expect(builds).toBe(1);
        expect(boot().ls).toEqual({ score: '9' });
        expect(await ask('login')).toMatchObject({ ok: true });
    });

    it('a lost connection, a rate limit or a restart of the node keeps the grant; its refusal ends it (failed before the change)', async () => {
        await open(ON_SHARED);
        await consent('alice');
        for (const [code, answer] of [[503, () => { throw new Error('no JSON'); }], [429, () => ({ ok: false, error: { code: 'RATE_LIMITED' } })]] as const) {
            status = code; token = answer;
            expect(await ask('login')).toEqual({ ok: false, error: 'failed' });
        }
        status = 200;
        token = body => ({ ok: true, data: { access_token: jwt('alice'), refresh_token: `after-${body.refresh_token}` } });
        expect(await ask('login')).toMatchObject({ ok: true });
        status = 400;
        token = () => ({ ok: false, error: { code: 'INVALID_GRANT' } });
        expect(await ask('login')).toMatchObject({ error: 'login_required' });
    });

    it('a sign-out there leaves a frame for nobody, though the node\'s own session is elsewhere', async () => {
        await open(ON_SHARED);
        await consent('alice');
        write('score', '7');
        expect(await ask('logout')).toMatchObject({ error: 'other_address' });
        await vi.advanceTimersByTimeAsync(1100);
        expect(builds).toBe(1);
        expect(boot().ls).toEqual({});
        expect(await ask('login')).toMatchObject({ error: 'login_required' });
    });
});
