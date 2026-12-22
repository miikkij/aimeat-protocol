/**
 * @file test/unit/sdk-auth-visible-sign-in.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A press on Sign In in an app always shows something (security review portion 30). The
 *   aimeat-auth library is the real one (src/static/sdk-libs/auth/), over a small DOM stub in which the
 *   test decides what the node's bridge frame does: answer, say it runs and answer late, or load and say
 *   nothing, as a frame the browser refused does. Before this change a bridge with no answer ended the
 *   press with no window and no message, and so did a press while the page's own restore was running.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-auth-visible-sign-in.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-22 — The browser's language is English here: on a Finnish machine the bar spoke Finnish.
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const APEX = 'https://node.test';
const APP_ORIGIN = 'https://x.apps.node.test';
const g = globalThis as any;

const store = new Map<string, string>();
const winListeners: Record<string, Array<(e: any) => void>> = {};
const opened: string[] = [];
const frames: any[] = [];
/** What the bridge frame does when it is put on the page. */
let bridge: (frame: any) => void = () => {};
/** The window window.open gives, or null for a browser that blocks it. */
let popup: any = null;
let exchange: () => any = () => ({ ok: false });

const post = (data: unknown, origin = APEX) => (winListeners.message ?? []).slice().forEach(fn => fn({ origin, data }));
const answers = (result: unknown) => () => { setTimeout(() => { post({ type: 'aimeat_app_bridge' }); post({ type: 'aimeat_app_login', result }); }, 0); };
/** A frame the browser refused: it loads an error page, and no message ever comes. */
const refusedFrame = (frame: any) => { setTimeout(() => frame.onload?.(), 0); };

function el(tag: string): any {
    const listeners: Record<string, Array<() => void>> = {};
    const e: any = {
        tagName: tag.toUpperCase(), style: {}, attrs: {} as Record<string, string>, children: [] as any[], parentNode: null, textContent: '',
        setAttribute(k: string, v: string) { this.attrs[k] = v; },
        getAttribute(k: string) { return this.attrs[k] ?? null; },
        // As in a browser, the property and the attribute are one value.
        get lang() { return this.attrs.lang ?? ''; },
        addEventListener(t: string, fn: () => void) { (listeners[t] ??= []).push(fn); },
        removeEventListener() {},
        click() { (listeners.click ?? []).forEach(fn => fn()); },
        appendChild(c: any) {
            c.parentNode = this;
            this.children.push(c);
            if (c.tagName === 'IFRAME') { frames.push(c); bridge(c); }
            return c;
        },
        removeChild(c: any) { c.parentNode = null; this.children = this.children.filter((x: any) => x !== c); return c; },
    };
    return e;
}
const jwt = (owner = 'alice') => {
    const b = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    return `${b({ alg: 'none' })}.${b({ sub: owner, owner, roles: ['app'], exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
};
const later = (fn: () => void) => { setTimeout(fn, 0); };
const fakeDb = () => ({
    transaction: () => {
        const t: any = {};
        t.objectStore = () => ({
            get: () => { const r: any = {}; later(() => r.onsuccess?.()); return r; },
            put: () => { later(() => t.oncomplete?.()); }, delete: () => { later(() => t.oncomplete?.()); },
        });
        return t;
    },
    close() {}, createObjectStore() {},
});

/** The bar on the page: its words, and its buttons by their text. */
function bar(): { kind: string; text: string; press: (label: string) => void } | null {
    const b = g.document.body.children.find((c: any) => c.attrs['data-aimeat-sign-in-notice']);
    if (!b) return null;
    const buttons = b.children.filter((c: any) => c.tagName === 'BUTTON');
    return {
        kind: b.attrs['data-aimeat-sign-in-notice'], text: b.children[0].textContent,
        press: (label) => { const hit = buttons.find((x: any) => x.textContent === label); if (!hit) throw new Error(`no button "${label}" in: ${buttons.map((x: any) => x.textContent).join(', ')}`); hit.click(); },
    };
}
/** The person approves in the window: the consent page posts the code to the app that opened it. */
async function approve(): Promise<void> {
    await vi.waitFor(() => { if (opened.length === 0) throw new Error('no window yet'); }, { timeout: 15_000 });
    const state = new URL(opened[opened.length - 1]!).searchParams.get('state');
    await new Promise(r => setTimeout(r, 5));
    post({ type: 'aimeat_app_grant', code: 'agc-1', state });
}

// @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
const sign = async (): Promise<any> => await import('../../src/static/sdk-libs/auth/sign-in-notice.js');

let auth: any;
beforeAll(async () => {
    g.location = { origin: APP_ORIGIN, protocol: 'https:', host: 'x.apps.node.test', hostname: 'x.apps.node.test', search: '', hash: '', pathname: '/', href: `${APP_ORIGIN}/` };
    g.localStorage = {
        getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); },
    };
    g.indexedDB = { open: () => { const req: any = { result: fakeDb() }; later(() => req.onsuccess?.()); return req; } };
    g.document = {
        documentElement: el('html'), head: el('head'), body: el('body'), cookie: '', readyState: 'complete',
        querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: el, addEventListener() {}, removeEventListener() {},
    };
    g.window = {
        __AIMEAT_SDK_CFG__: { nodeId: 'n1', baseUrl: APEX }, __AIMEAT_AUTH_CFG__: { providers: [] }, location: g.location,
        addEventListener: (t: string, fn: any) => { (winListeners[t] ??= []).push(fn); },
        removeEventListener: (t: string, fn: any) => { winListeners[t] = (winListeners[t] ?? []).filter(f => f !== fn); },
        dispatchEvent() {}, matchMedia: () => ({ matches: false }),
        open: (url: string) => { opened.push(url); return popup; },
    };
    g.window.parent = g.window;
    // Node's own navigator.language is the machine's locale, and the bar's words follow it.
    Object.defineProperty(g, 'navigator', { value: { language: 'en-US' }, configurable: true, writable: true });
    g.fetch = async (url: string, init: any) => ({ ok: true, status: 200, json: async () => (String(url).endsWith('/v1/app-grants/token') ? exchange() : { ok: true, data: { body: init?.body } }) });
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    ({ auth } = await import('../../src/static/sdk-libs/auth/auth.js') as any);
});
beforeEach(() => {
    g.document.body.children = [];
    opened.length = 0;
    frames.length = 0;
    popup = { closed: false };
    exchange = () => ({ ok: true, data: { access_token: jwt(), app: 'bob/x.html', own: false, display_name: 'Alice' } });
    delete g.window.__AIMEAT_FRAME__;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
    popup = { closed: true };
    if (auth.getSession()) { bridge = () => { later(() => post({ type: 'aimeat_app_logout', result: { ok: true } })); }; await auth.logout(); }
    vi.restoreAllMocks();
});

describe('a press on Sign In when the node\'s bridge frame gives no answer', () => {
    it('opens the node\'s sign-in window, which knows the app from its address, and signs the person in', async () => {
        bridge = refusedFrame;
        const pending = auth.signIn();
        await approve();
        const session = await pending;
        const url = new URL(opened[0]!);
        expect(url.origin + url.pathname).toBe(`${APEX}/v1/app-grants/authorize`);
        expect(url.searchParams.has('app'), 'the library does not know the name, so it sends none').toBe(false);
        expect(url.searchParams.get('redirect_uri')).toBe(`${APP_ORIGIN}/`);
        expect(session?.owner).toBe('alice');
        expect(session?._app).toBe('bob/x.html');
        expect(bar()).toBeNull();
    });

    it('stops waiting for a frame that loaded and said nothing, and waits for a bridge that is only slow', async () => {
        vi.useFakeTimers();
        try {
            let done = false;
            bridge = refusedFrame;
            const refused = auth.login().then(() => { done = true; });
            await vi.advanceTimersByTimeAsync(2000);
            expect(done, 'a refused frame was waited for').toBe(true);
            await refused;
            // USE: the bridge said it runs, and the node answers after four seconds.
            bridge = (frame) => {
                later(() => { post({ type: 'aimeat_app_bridge' }); frame.onload?.(); });
                setTimeout(() => post({ type: 'aimeat_app_login', result: { ok: true, access_token: jwt(), app: 'bob/x.html' } }), 4000);
            };
            const slow = auth.login();
            await vi.advanceTimersByTimeAsync(4100);
            expect((await slow)?.owner).toBe('alice');
            expect(opened).toEqual([]);
        } finally { vi.useRealTimers(); }
    });

    it('a restore on page load opens nothing and says nothing', async () => {
        bridge = refusedFrame;
        expect(await auth.login()).toBeNull();
        expect(opened).toEqual([]);
        expect(bar()).toBeNull();
    });
});

describe('a press while the page\'s own restore is still running', () => {
    it('waits for its answer, then opens the window the answer asks for, with one bridge frame', async () => {
        bridge = () => { setTimeout(() => post({ type: 'aimeat_app_login', result: { ok: false, error: 'login_required', app: 'bob/x.html' } }), 20); };
        const restore = auth.login();
        const pressed = auth.signIn({ register: true });
        await approve();
        expect(await restore).toBeNull();
        expect((await pressed)?.owner).toBe('alice');
        expect(frames).toHaveLength(1);
        expect(new URL(opened[0]!).searchParams.get('app')).toBe('bob/x.html');
        expect(new URL(opened[0]!).searchParams.get('prompt')).toBe('create');
    });
    it('takes the session the restore finds, and opens nothing', async () => {
        bridge = answers({ ok: true, access_token: jwt(), app: 'bob/x.html', own: true });
        const [restored, pressed] = await Promise.all([auth.login(), auth.signIn()]);
        expect(pressed).toBe(restored);
        expect(pressed?._own).toBe(true);
        expect(opened).toEqual([]);
    });
});

describe('the bar that says why there is no sign-in', () => {
    it('a blocked window: the bar\'s button opens it again, and that sign-in reaches the app', async () => {
        bridge = answers({ ok: false, error: 'consent_required', app: 'bob/x.html', scope: 'memory:read' });
        popup = null;
        const heard: any[] = [];
        const listen = (s: any, how: any) => { heard.push([s.owner, how]); };
        auth.on('login', listen);
        try {
            expect(await auth.signIn()).toBeNull();
            expect(bar()).toMatchObject({ kind: 'blocked', text: 'Your browser blocked the sign-in window.' });
            popup = { closed: false };
            bar()!.press('Open the window');
            expect(bar(), 'the bar goes when the window opens').toBeNull();
            await vi.waitFor(() => expect(opened).toHaveLength(2));
            await approve();
            await vi.waitFor(() => expect(auth.getSession()?.owner).toBe('alice'));
            expect(heard).toEqual([['alice', { restored: false }]]);
        } finally { auth.off('login', listen); }
    });
    it('a grant that could not be fetched: the bar offers another try', async () => {
        bridge = answers({ ok: false, error: 'login_required', app: 'bob/x.html' });
        exchange = () => ({ ok: false, error: { code: 'INVALID_GRANT' } });
        const pending = auth.signIn();
        await approve();
        expect(await pending).toBeNull();
        expect(bar()?.kind).toBe('failed');
        bar()!.press('Try again');
        await vi.waitFor(() => expect(opened).toHaveLength(2));
    });
    it('an app in the node\'s frame says the same when its page got no grant', async () => {
        g.window.__AIMEAT_FRAME__ = { v: 1, host: true, origin: APP_ORIGIN, secret: 's' };
        const asked: any[] = [];
        g.window.parent = { postMessage: (m: any, _to: string, ports: any[]) => {
            asked.push(m);
            const result = m.op === 'login' ? { ok: false, error: 'login_required', app: 'bob/x.html' } : { ok: false, error: 'failed' };
            ports[0].postMessage({ type: 'aimeat_frame_res', id: m.id, op: m.op, result });
        } };
        g.document.documentElement.attrs.lang = 'fi';
        try {
            expect(await auth.signIn()).toBeNull();
            expect(bar()).toMatchObject({ kind: 'failed', text: 'Kirjautuminen jäi kesken.' });
            expect(asked.at(-1)).toMatchObject({ op: 'consent', lang: 'fi' });
            bar()!.press('Yritä uudelleen');
            await vi.waitFor(() => expect(asked.filter(m => m.op === 'consent')).toHaveLength(2));
            await vi.waitFor(() => expect(bar()?.kind).toBe('failed'));
        } finally { g.window.parent = g.window; delete g.document.documentElement.attrs.lang; }
    });
    it('a window that closed because there was no node to fill it', async () => {
        bridge = refusedFrame;
        const reach = g.fetch;
        g.fetch = async () => { throw new Error('no answer'); };
        try {
            const pending = auth.signIn();
            await vi.waitFor(() => expect(opened).toHaveLength(1), { timeout: 15_000 });
            popup.closed = true;
            expect(await pending).toBeNull();
            await vi.waitFor(() => expect(bar()?.kind).toBe('failed'));
        } finally { g.fetch = reach; }
    });
    it('speaks the language of the app\'s page first, then the address, then the stored choice', async () => {
        const { showNotice } = await sign();
        const html = g.document.documentElement;
        const said = () => { showNotice('failed'); return bar()!.text; };
        store.set('aimeat-lang', 'es');
        try {
            expect(said()).toBe('El inicio de sesión no terminó.');
            g.location.search = '?lang=fi';
            expect(said()).toBe('Kirjautuminen jäi kesken.');
            html.attrs.lang = 'en-GB';
            expect(said(), 'the app set its page to English').toBe('The sign-in did not finish.');
            html.attrs.lang = 'sv';
            expect(said(), 'a language the bar does not have').toBe('Kirjautuminen jäi kesken.');
        } finally { store.delete('aimeat-lang'); g.location.search = ''; delete html.attrs.lang; }
    });
    it('both bars: buttons a finger can press, and letters that can be read on the red', async () => {
        const { showNotice } = await sign();
        showNotice('blocked', () => {});
        const loud = g.document.body.children.find((c: any) => c.attrs['data-aimeat-sign-in-notice']).children[1].style.cssText as string;
        const { readFileSync } = await import('node:fs');
        const page = readFileSync('src/static/app-frame.html', 'utf-8');
        const channel = (h: string, i: number) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
        const contrastWithWhite = (h: string) => 1.05 / (0.2126 * channel(h, 1) + 0.7152 * channel(h, 3) + 0.0722 * channel(h, 5) + 0.05);
        const reds = [/background:(#[0-9A-F]{6})/i.exec(loud)?.[1], /button\.primary \{ background: (#[0-9A-F]{6})/i.exec(page)?.[1]];
        for (const red of reds) expect(contrastWithWhite(red!), String(red)).toBeGreaterThanOrEqual(4.5);
        for (const css of [loud.replaceAll(' ', ''), page.replaceAll(' ', '')]) expect(css).toContain('min-height:40px');
    });
    it('a window the person closed is their answer: no bar', async () => {
        bridge = answers({ ok: false, error: 'login_required', app: 'bob/x.html' });
        const pending = auth.signIn();
        await vi.waitFor(() => expect(opened).toHaveLength(1));
        popup.closed = true;
        expect(await pending).toBeNull();
        expect(bar()).toBeNull();
    });
    it('an opaque page with no page around it asks no bridge, opens no window and says where to go', async () => {
        g.window.__AIMEAT_FRAME__ = { v: 1, host: false, origin: APP_ORIGIN, secret: '' };
        store.set('aimeat-lang', 'fi');
        try {
            expect(await auth.signIn()).toBeNull();
            expect(frames).toEqual([]);
            expect(opened).toEqual([]);
            expect(bar()).toMatchObject({ kind: 'address', text: 'Tällä sivulla ei voi kirjautua. Avaa sovellus uudelleen palvelimen node.test sovelluskatalogista.' });
            bar()!.press('Sulje');
            expect(bar()).toBeNull();
        } finally { store.delete('aimeat-lang'); }
    });
    it('an app that asks for a permission the node does not have', async () => {
        bridge = answers({ ok: false, error: 'invalid_scope', app: 'bob/x.html', unknown: 'bogus:word' });
        expect(await auth.signIn()).toBeNull();
        expect(opened).toEqual([]);
        expect(bar()?.kind).toBe('scope');
    });
    it('every language has every word', async () => {
        const { NOTICE_WORDS } = await sign();
        const keys = Object.keys(NOTICE_WORDS.en).sort();
        for (const lang of ['fi', 'es']) {
            expect(Object.keys(NOTICE_WORDS[lang]).sort()).toEqual(keys);
            for (const k of keys) expect(NOTICE_WORDS[lang][k].includes('{node}'), `${lang}.${k}`).toBe(NOTICE_WORDS.en[k].includes('{node}'));
        }
    });
});
