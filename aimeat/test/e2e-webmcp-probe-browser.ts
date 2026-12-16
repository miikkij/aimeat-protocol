/**
 * @file test/e2e-webmcp-probe-browser.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The WebMCP bridge on an app page of a node that shows its content to its own
 *   signed-in accounts only, with app origins on, in a real browser.
 *
 *   The node loads aimeat-webmcp.js?expose=app into every app page, and the bridge asks the app's
 *   tool listing (GET /v1/apps/<owner>/<file>/webmcp) as the page loads. On such a node the app
 *   origin holds no session until the auth lib has made one through the apex, so that first request
 *   went out without a credential and drew 401 SIGN_IN_REQUIRED, an error in the console of every app
 *   a signed-in owner opened (fifth package walk, 2026-12-14). The `access=` grant the libs looked for
 *   in the address is moved to a cookie by a 302 before the page runs, so they never saw it.
 *
 *   Designed use: a signed-in owner opens the app from the apex; the page loads on its own origin, the
 *   listing is asked once, with the page's session, and answers 200, and its tools are registered;
 *   the console has no 401 or 404. An app page that never signs in asks nothing. An app whose
 *   listing answers 404 to everyone (an access code) gets no bridge at all.
 *   Failure modes: a stranger is not served the app page, and the listing without a credential still
 *   answers 401 SIGN_IN_REQUIRED: nothing was opened to silence the error. Another signed-in owner gets
 *   the access-code app's listing as missing.
 *
 *   The apex is aimeat.localhost and the app origins are under apps.aimeat.localhost: with a bare
 *   localhost apex the browser counts apps.localhost as another site and keeps the apex cookie out of
 *   the sign-in frame. Drives Chromium through playwright-core, as e2e-settings-menu-browser.ts does;
 *   a machine with no Chromium build skips every case with that reason and never passes them.
 *   Boots its own node in-process (block 30700).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-webmcp-probe-browser
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-14 — Initial.
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { BASE, assert, expectHiddenFromOther, finish, skip, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';

type Req = { url(): string; method(): string; headers(): Record<string, string> };
type Res = { url(): string; status(): number; request(): Req };
type Page = {
    goto(url: string, opts?: Record<string, unknown>): Promise<unknown>;
    url(): string;
    evaluate<T>(fn: (arg: any) => T, arg?: unknown): Promise<T>;
    waitForFunction(fn: (arg: any) => unknown, arg?: unknown, opts?: Record<string, unknown>): Promise<unknown>;
    waitForLoadState(state: string, opts?: Record<string, unknown>): Promise<void>;
    waitForTimeout(ms: number): Promise<void>;
    on(event: 'console', fn: (m: { type(): string; text(): string }) => void): void;
};
type Context = { newPage(): Promise<Page>; on(event: 'response', fn: (r: Res) => void): void; close(): Promise<void> };
/** The browser globals the page.evaluate callbacks read; the test program has no DOM lib. */
declare const document: any;
declare const window: any;

const require = createRequire(import.meta.url);

/** The installed headless shell, when the playwright-core pin names a build that is not installed. */
function installedShell(): string | undefined {
    const root = `${process.env.LOCALAPPDATA ?? `${process.env.HOME}/.cache`}/ms-playwright`;
    if (!existsSync(root)) return undefined;
    for (const d of readdirSync(root).filter((n) => n.startsWith('chromium_headless_shell-')).sort().reverse()) {
        for (const exe of [`${root}/${d}/chrome-headless-shell-win64/chrome-headless-shell.exe`, `${root}/${d}/chrome-linux/headless_shell`]) {
            if (existsSync(exe)) return exe;
        }
    }
    return undefined;
}

console.log('\n=== The WebMCP bridge on a signed-in-only node with app origins, in a browser ===\n');

const PORT = suitePort(30700, BASE);
const APEX = `http://aimeat.localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.localhost';
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-webmcp-001-e2e',
    configure: (c) => {
        c.baseUrl = APEX;
        c.contentAccess = 'signed-in';
        c.appHost = APP_HOST;
        c.appOriginEnabled = true;
    },
});
// The test's own requests go to the loopback address: Node's resolver does not know *.localhost.
const N = node.baseUrl;

let browser: { newContext(o?: Record<string, unknown>): Promise<Context>; close(): Promise<void> } | null = null;
let noBrowser = '';
try {
    const { chromium } = require('playwright-core');
    browser = await chromium.launch({ headless: true }).catch(() => {
        const exe = installedShell();
        if (!exe) throw new Error('no Chromium build is installed (npx playwright install chromium-headless-shell)');
        return chromium.launch({ headless: true, executablePath: exe });
    });
} catch (err) {
    noBrowser = (err as Error).message.split('\n')[0];
}

const stamp = Date.now().toString(36).slice(-5);
let owner: RegisteredOwner;
let ctx: Context | null = null;
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const settle = async (p: Page) => { await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); await p.waitForTimeout(1500); };

/** An app page as the packaged apps write it: the auth, data and Atelier libs, a sign-in at start. */
const page = (heading: string, signIn: boolean) => `<!DOCTYPE html><html><head><title>${heading}</title>`
    + '<meta name="aimeat-register" content="custom:probe">'
    + '<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script><script src="/v1/libs/aimeat-atelier.js"></script>'
    + `</head><body><h1>${heading}</h1>`
    + (signIn ? '<script>document.addEventListener(\'DOMContentLoaded\', function () { AIMEAT.auth.login().then(function (s) { document.body.dataset.signedIn = s ? \'yes\' : \'no\'; }); });</script>' : '')
    + '</body></html>';

async function publish(file: string, html: string, extra: Record<string, unknown> = {}) {
    const r = await fetch(`${N}/v1/apps`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ filename: file, content: b64(html), name: file, description: 'probe', category: 'utility', tags: [], ...extra }),
    });
    assert(r.status === 201, `publish ${file}: ${r.status} ${(await r.text()).slice(0, 300)}`);
}

/** What one app page load did: the listing requests and their answers, the console errors. */
interface Visit { url: string; heading: string; listings: { status: number; auth: boolean }[]; errors: string[]; tools: string[]; bridge: boolean }

async function visit(file: string, signedInWait = false): Promise<Visit> {
    if (!ctx) skip(`no browser: ${noBrowser || 'the sign-in did not finish'}`);
    const p = await ctx.newPage();
    const listings: Visit['listings'] = [];
    const errors: string[] = [];
    ctx.on('response', (r) => {
        if (!/\/webmcp(\?|$)/.test(new URL(r.url()).pathname + new URL(r.url()).search)) return;
        listings.push({ status: r.status(), auth: !!r.request().headers()['authorization'] });
    });
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(`${APEX}/v1/apps/${owner.name}/${file}?mode=inline`, { waitUntil: 'domcontentloaded' });
    if (signedInWait) await p.waitForFunction(() => document.body?.dataset.signedIn === 'yes', null, { timeout: 15_000 }).catch(() => {});
    await settle(p);
    const v = await p.evaluate(() => ({
        heading: document.querySelector('h1')?.textContent ?? '',
        tools: ((window as any).AIMEAT?.webmcp?.tools ?? []).map((t: { name: string }) => t.name),
        bridge: !!document.querySelector('script[src*="aimeat-webmcp.js"]'),
    }));
    return { url: p.url(), listings, errors, ...v };
}

await test('Setup: an owner, three apps, and the owner signed in on the apex in the browser', async () => {
    owner = await registerOwner(N, `probe${stamp}`);
    await publish('signs-in.html', page('SIGNS IN', true));
    await publish('never-signs-in.html', page('NEVER SIGNS IN', false));
    await publish('coded.html', page('CODED', true), { access_code: 'probe-code-2026' });
    if (!browser) skip(`no browser: ${noBrowser}`);
    ctx = await browser.newContext({ locale: 'en-US' });
    const p = await ctx.newPage();
    await p.goto(`${APEX}/`, { waitUntil: 'domcontentloaded' });
    const status = await p.evaluate(async (who: { name: string; password: string }) => (await fetch('/v1/ghii/login', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: who.name, password: who.password }),
    })).status, { name: owner.name, password: owner.password });
    assert(status === 200, `the owner's sign-in on the apex answered ${status}`);
});

await test('1. a signed-in owner opens an app: it loads on its origin, the listing is asked once with the session and answers 200', async () => {
    const v = await visit('signs-in.html', true);
    assert(new URL(v.url).hostname.endsWith(APP_HOST) && v.heading === 'SIGNS IN', `the app did not load on its origin: ${v.url} "${v.heading}"`);
    assert(v.listings.length === 1, `the listing was asked ${v.listings.length} times: ${JSON.stringify(v.listings)}`);
    assert(v.listings[0].auth && v.listings[0].status === 200, `the listing request: ${JSON.stringify(v.listings[0])}`);
    assert(v.tools.includes('about-this-app'), `the listing's answer was not read: tools ${JSON.stringify(v.tools)}`);
});

await test('2. the console of that app page has no 401 or 404', async () => {
    const v = await visit('signs-in.html', true);
    const bad = v.errors.filter((e) => /\b(401|404)\b/.test(e));
    assert(bad.length === 0, `console errors: ${JSON.stringify(bad)}`);
});

await test('3. an app page that never signs in asks nothing it cannot read, and its console stays clean', async () => {
    const v = await visit('never-signs-in.html');
    assert(v.heading === 'NEVER SIGNS IN', `the app did not load: "${v.heading}"`);
    assert(v.listings.length === 0, `the listing was asked without a session: ${JSON.stringify(v.listings)}`);
    const bad = v.errors.filter((e) => /\b(401|404)\b/.test(e));
    assert(bad.length === 0, `console errors: ${JSON.stringify(bad)}`);
});

await test('4. an app whose listing answers 404 to everyone (an access code) gets no bridge and asks nothing', async () => {
    const listing = await fetch(`${N}/v1/apps/${owner.name}/coded.html/webmcp`, { headers: { Authorization: `Bearer ${owner.token}` } });
    assert(listing.status === 404, `the coded app's listing answered the owner ${listing.status}`);
    const v = await visit('coded.html', true);
    assert(v.heading === 'CODED', `the owner did not get the coded app: ${v.url} "${v.heading}"`);
    assert(!v.bridge && v.listings.length === 0, `bridge ${v.bridge}, listing requests ${JSON.stringify(v.listings)}`);
});

await test('5. FAILURE: a stranger gets no app page, and the listing without a credential is still 401 SIGN_IN_REQUIRED', async () => {
    if (!browser) skip(`no browser: ${noBrowser}`);
    const stranger = await browser.newContext({ locale: 'en-US' });
    try {
        const p = await stranger.newPage();
        await p.goto(`${APEX}/v1/apps/${owner.name}/signs-in.html?mode=inline`, { waitUntil: 'domcontentloaded' });
        await settle(p);
        const heading = await p.evaluate(() => document.querySelector('h1')?.textContent ?? '');
        assert(heading !== 'SIGNS IN', `a stranger was served the app page at ${p.url()}`);
    } finally {
        await stranger.close();
    }
    const r = await fetch(`${N}/v1/apps/${owner.name}/signs-in.html/webmcp`);
    const body = await r.json() as { error?: { code?: string } };
    assert(r.status === 401 && body.error?.code === 'SIGN_IN_REQUIRED', `the listing answered a stranger ${r.status} ${JSON.stringify(body.error)}`);
});

await test('6. FAILURE: another signed-in owner gets the access-code app\'s listing as missing', async () => {
    const other = await registerOwner(N, `probeb${stamp}`);
    const r = await fetch(`${N}/v1/apps/${owner.name}/coded.html/webmcp`, { headers: { Authorization: `Bearer ${other.token}` } });
    expectHiddenFromOther(r, 'the access-code app\'s tool listing');
});

if (browser) await browser.close();
await new Promise<void>((r) => node.server.close(() => r()));
finish();
