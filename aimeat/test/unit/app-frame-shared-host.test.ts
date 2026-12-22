/**
 * @file test/unit/app-frame-shared-host.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The page that holds an app on the shared app host (src/static/app-frame.js), run as the
 *   browser module it is over a small DOM stub: an app whose own address the operator switched off
 *   (security review portion 30). The person signs in through the node's window, the grant they gave is
 *   renewed here, and the frame never holds the refresh token.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-frame-shared-host.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const NODE = 'https://node.test';
const HERE = 'https://apps.node.test';
const g = globalThis as any;

const listeners: Array<(e: any) => void> = [];
const opened: string[] = [];
const calls: Array<{ url: string; body: any }> = [];
const store = new Map<string, string>();
let frame: any;
let popup: any;
let tokenAnswer: (body: any) => any;

const el = (): any => ({
    attrs: {} as Record<string, string>, contentWindow: {},
    setAttribute(k: string, v: string) { this.attrs[k] = v; }, replaceWith(next: any) { frame = next; },
});

/** Load the page's script anew at `path`; the node wrote `dataset` on its <body>. */
async function open(path: string, dataset: Record<string, string>): Promise<void> {
    vi.resetModules();
    listeners.length = 0;
    const u = new URL(path, HERE);
    g.location = { origin: HERE, pathname: u.pathname, search: u.search, hash: '' };
    g.document = { title: '', body: { dataset, appendChild(c: any) { frame = c; } }, createElement: el, getElementById: () => null };
    g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    g.window = {
        localStorage: g.localStorage, sessionStorage: { getItem: () => null, setItem() {} }, screen: {},
        addEventListener: (t: string, fn: any) => { if (t === 'message') listeners.push(fn); },
        removeEventListener: (_t: string, fn: any) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
        open: (url: string) => { opened.push(url); return popup; },
    };
    g.fetch = async (url: string, init: any = {}) => {
        const body = init.body ? JSON.parse(init.body) : null;
        calls.push({ url: String(url), body });
        const answer = String(url) === '/v1/app-grants/token' ? tokenAnswer(body) : { ok: true, data: { ok: false, error: 'login_required', app: 'alice/quiet.html' } };
        return { json: async () => answer };
    };
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    await import('../../src/static/app-frame.js');
}
const secret = () => JSON.parse(frame.name.slice('aimeat-frame:'.length)).secret as string;
const tell = (e: any) => listeners.slice().forEach(fn => fn(e));
/** What the library in the frame asks its page, answered on the request's own port. */
function ask(op: string, extra: object = {}): Promise<any> {
    return new Promise((resolve) => {
        tell({ source: frame.contentWindow, origin: 'null', ports: [{ postMessage: (m: any) => resolve(m.result) }],
            data: { type: 'aimeat_frame_req', id: `r${Math.random()}`, op, secret: secret(), ...extra } });
    });
}
const SHARED = { aimeatApp: 'alice/quiet.html', aimeatNode: NODE, aimeatHolder: 'mark1' };
const GRANT = { access_token: 'token-1', refresh_token: 'refresh-1', app: 'alice/quiet.html', own: true, display_name: 'Alice' };
async function signIn(from: { origin?: string; source?: any } = {}): Promise<any> {
    const answer = ask('consent', { scope: 'memory:read' });
    await vi.waitFor(() => expect(opened.length).toBeGreaterThan(0));
    const state = new URL(opened[opened.length - 1]!, HERE).searchParams.get('state');
    await new Promise(r => setTimeout(r, 0));
    tell({ origin: from.origin ?? NODE, source: from.source ?? popup, data: { type: 'aimeat_app_grant', code: 'agc-1', state } });
    return answer;
}

beforeEach(() => {
    opened.length = 0; calls.length = 0; store.clear();
    popup = { closed: false };
    tokenAnswer = (body) => ({ ok: true, data: body.grant_type === 'refresh_token' ? { access_token: 'token-2', refresh_token: 'refresh-2' } : GRANT });
});

describe('the page around an app on the shared app host', () => {
    it('holds the app the node named, opaque, at this page\'s own address', async () => {
        await open('/alice/quiet?x=1', SHARED);
        expect(frame.src).toBe('/alice/quiet?x=1&mode=frame');
        expect(frame.attrs.sandbox).toContain('allow-scripts');
        expect(frame.attrs.sandbox).not.toContain('allow-same-origin');
        expect(g.document.title).toBe('quiet.html');
    });

    it('a press opens the node\'s window for the app\'s own address, and the frame gets the grant without its refresh token', async () => {
        await open('/alice/quiet', SHARED);
        expect(await ask('login', { scope: 'memory:read' })).toMatchObject({ ok: false, error: 'login_required', app: 'alice/quiet.html' });
        const got = await signIn();
        const url = new URL(opened[0]!);
        expect(url.origin + url.pathname).toBe(`${NODE}/v1/app-grants/authorize`);
        expect(url.searchParams.get('app')).toBe('alice/quiet.html');
        expect(url.searchParams.get('redirect_uri')).toBe(`${HERE}/alice/quiet.html`);
        expect(url.searchParams.has('bytes')).toBe(false);
        expect(got).toMatchObject({ access_token: 'token-1', own: true });
        expect(got).not.toHaveProperty('refresh_token');
    });

    it('renews the grant the person gave without asking them again, until they sign out', async () => {
        await open('/alice/quiet.html', SHARED);
        await signIn();
        const renewed = await ask('login', { scope: 'memory:read' });
        expect(renewed).toMatchObject({ ok: true, access_token: 'token-2', app: 'alice/quiet.html', display_name: 'Alice' });
        expect(renewed).not.toHaveProperty('refresh_token');
        await ask('login');
        expect(calls.filter(c => c.body?.grant_type === 'refresh_token').map(c => c.body.refresh_token)).toEqual(['refresh-1', 'refresh-2']);
        expect(await ask('logout')).toMatchObject({ ok: false });
        expect(await ask('login')).toMatchObject({ error: 'login_required' });
        expect(JSON.stringify([...store])).not.toContain('refresh');
    });

    it('a grant the node ended is gone: the person is asked again', async () => {
        await open('/alice/quiet.html', SHARED);
        await signIn();
        tokenAnswer = () => ({ ok: false, error: { code: 'INVALID_GRANT' } });
        expect(await ask('login')).toMatchObject({ ok: false, error: 'login_required' });
    });

    it('takes a code only from the node\'s own window', async () => {
        await open('/alice/quiet.html', SHARED);
        for (const from of [{ origin: HERE }, { origin: 'https://evil.test' }, { source: {} }]) {
            opened.length = 0;
            popup = { closed: false };
            const answer = signIn(from);
            await vi.waitFor(() => expect(opened).toHaveLength(1));
            await new Promise(r => setTimeout(r, 5));
            popup.closed = true;
            expect(await answer).toBeNull();
        }
        expect(calls.filter(c => c.url.endsWith('/token'))).toEqual([]);
    });

    it('a draft says so in the window and at each renewal', async () => {
        await open('/alice/quiet.html?preview=tok', SHARED);
        await signIn();
        expect(new URL(opened[0]!).searchParams.get('bytes')).toBe('unpublished');
        await ask('login');
        expect(calls.find(c => c.body?.grant_type === 'refresh_token')?.body.bytes).toBe('unpublished');
    });

    it('keeps the app\'s data under the account behind the name', async () => {
        store.set('aimeat_frame_ls:alice/quiet.html|mark1', '{"note":"mine"}');
        await open('/alice/quiet.html', SHARED);
        expect(JSON.parse(frame.name.slice('aimeat-frame:'.length)).ls).toEqual({ note: 'mine' });
        await open('/alice/quiet.html', { ...SHARED, aimeatHolder: 'mark2' });
        expect(JSON.parse(frame.name.slice('aimeat-frame:'.length)).ls).toEqual({});
    });

    it('USE: on the node\'s own address the page reads the app from the path, asks silently and opens its own window', async () => {
        store.set('aimeat_frame_ls:alice/quiet.html', '{"note":"kept"}');
        await open('/v1/apps/alice/quiet.html?mode=inline', {});
        expect(JSON.parse(frame.name.slice('aimeat-frame:'.length)).ls).toEqual({ note: 'kept' });
        const got = await signIn({ origin: HERE });
        expect(opened[0]).toMatch(/^\/v1\/app-grants\/authorize\?/);
        expect(new URL(opened[0]!, HERE).searchParams.get('redirect_uri')).toBe(`${HERE}/v1/apps/alice/quiet.html`);
        expect(got).toMatchObject({ access_token: 'token-1' });
        await ask('login', { scope: 'memory:read' });
        expect(calls.at(-1)?.url).toContain('/v1/auth/app-grant-silent?app=alice%2Fquiet.html');
    });
});
