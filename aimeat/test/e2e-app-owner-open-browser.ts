/**
 * @file test/e2e-app-owner-open-browser.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app only its owner opens (`open_to: owner`), on a node whose other content is open, with
 *   app origins on, in a real browser.
 *
 *   Designed use: the signed-in owner follows a link to one view of the app (`…#task/7`). The first open has
 *   no grant, so the origin sends the browser to /v1/app-open and from there back to the app; the app gets
 *   the `#…` part. The page asks the app's tool listing once, with the session, so its console has no 401.
 *   The owner's name in the sign-in pill reads on a light page (contrast 4.5 or more).
 *   An open app on the same node is as before: its listing is asked once without a session.
 *   Failure modes: another signed-in account and a visitor get neither the page nor the listing.
 *
 *   The apex is aimeat.localhost and the app origins are under apps.aimeat.localhost, and Chromium is driven
 *   through playwright-core, as in e2e-webmcp-probe-browser.ts; a machine with no Chromium build skips every
 *   browser case with that reason, or names an installed Chrome in CHROME_PATH. Boots its own node in-process (block 31400).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.postgres-kysely --import tsx test/run-e2e-ci.ts --test=e2e-app-owner-open-browser
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { BASE, assert, expectHiddenFromOther, finish, skip, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner, type RegisteredOwner } from './helpers/owner-login.js';
import { appOriginUrl } from '../src/services/app-address/urls.js';

type Req = { url(): string; headers(): Record<string, string> };
type Res = { url(): string; status(): number; request(): Req };
type Page = {
    goto(url: string, opts?: Record<string, unknown>): Promise<unknown>;
    url(): string;
    evaluate<T>(fn: (arg: any) => T, arg?: unknown): Promise<T>;
    waitForFunction(fn: (arg: any) => unknown, arg?: unknown, opts?: Record<string, unknown>): Promise<unknown>;
    waitForLoadState(state: string, opts?: Record<string, unknown>): Promise<void>;
    waitForTimeout(ms: number): Promise<void>;
    on(event: 'console', fn: (m: { type(): string; text(): string }) => void): void;
    on(event: 'response', fn: (r: Res) => void): void;
};
type Context = { newPage(): Promise<Page>; close(): Promise<void> };
/** The browser globals the page.evaluate callbacks read; the test program has no DOM lib. */
declare const document: any;
declare const window: any;
declare const getComputedStyle: any;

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

console.log('\n=== An app only its owner opens, on an open node with app origins, in a browser ===\n');

const PORT = suitePort(31400, BASE);
const APEX = `http://aimeat.localhost:${PORT}`;
const APP_HOST = 'apps.aimeat.localhost';
const node = await bootNode({
    port: PORT, nodeId: 'aimeat-owner-open-001-e2e',
    configure: (c) => {
        c.baseUrl = APEX;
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
        const exe = installedShell() ?? process.env.CHROME_PATH;
        if (!exe) throw new Error('no Chromium build is installed (npx playwright install chromium-headless-shell)');
        return chromium.launch({ headless: true, executablePath: exe });
    });
} catch (err) {
    noBrowser = (err as Error).message.split('\n')[0];
}

const stamp = Date.now().toString(36).slice(-5);
const CLOSED = `mine${stamp}.html`, OPEN = `open${stamp}.html`;
let owner: RegisteredOwner, other: RegisteredOwner;
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const as = (t: string) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${t}` });

/** An app page with the sign-in pill. The register draws nothing of its own, so the coral accent is the page's. */
const page = (heading: string) => `<!DOCTYPE html><html data-theme="light"><head><title>${heading}</title>`
    + '<meta name="aimeat-register" content="custom:probe"><style>:root{--accent:#E8564A}body{background:#FAFAF8}</style>'
    + '<script src="/v1/libs/aimeat-auth.js"></script><script src="/v1/libs/aimeat-data.js"></script>'
    + `</head><body><div id="pill"></div><h1>${heading}</h1><script>document.addEventListener('DOMContentLoaded', function () {`
    + 'AIMEAT.auth.mountLoginButton(\'#pill\');'
    + 'AIMEAT.auth.login().then(function (s) { document.body.dataset.signedIn = s ? \'yes\' : \'no\'; }); });</script></body></html>';

/** What one app page load did: the address it ended at, the listing requests and the console errors. */
interface Visit { p: Page; url: URL; heading: string; listings: { status: number; auth: boolean }[]; errors: string[] }

/** A browser signed in on the apex as `who`, with no app opened yet. */
async function signedIn(who: RegisteredOwner): Promise<Context> {
    if (!browser) skip(`no browser: ${noBrowser}`);
    const ctx = await browser.newContext({ locale: 'en-US', colorScheme: 'light' });
    const p = await ctx.newPage();
    await p.goto(`${APEX}/`, { waitUntil: 'domcontentloaded' });
    const status = await p.evaluate(async (w: { name: string; password: string }) => (await fetch('/v1/ghii/login', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: w.name, password: w.password }),
    })).status, { name: who.name, password: who.password });
    assert(status === 200, `the sign-in of ${who.name} on the apex answered ${status}`);
    return ctx;
}

async function visit(ctx: Context, url: string, heading: string): Promise<Visit> {
    const p = await ctx.newPage();
    const listings: Visit['listings'] = [];
    const errors: string[] = [];
    p.on('response', (r) => {
        if (new URL(r.url()).pathname.endsWith('/webmcp')) listings.push({ status: r.status(), auth: !!r.request().headers()['authorization'] });
    });
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await p.goto(url, { waitUntil: 'domcontentloaded' });
    await p.waitForFunction((h: string) => document.querySelector('h1')?.textContent === h && document.body.dataset.signedIn === 'yes', heading, { timeout: 15_000 }).catch(() => {});
    await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    await p.waitForTimeout(1500);
    return { p, url: new URL(p.url()), heading: await p.evaluate(() => document.querySelector('h1')?.textContent ?? ''), listings, errors };
}

/** Each app's address on its own origin. */
const origins: Record<string, string> = {};
let ctx: Context | null = null;
const signedInOwner = async (): Promise<Context> => (ctx ??= await signedIn(owner));

await test('Setup: an owner with an app only they open and an open app, and another account', async () => {
    owner = await registerOwner(N, `own${stamp}`);
    other = await registerOwner(N, `oth${stamp}`);
    for (const [file, heading, openTo] of [[CLOSED, 'MINE', 'owner'], [OPEN, 'OPEN', 'anyone']]) {
        const r = await fetch(`${N}/v1/apps`, {
            method: 'POST', headers: as(owner.token),
            body: JSON.stringify({ filename: file, content: b64(page(heading)), name: file, description: 'probe', category: 'utility', tags: [] }),
        });
        const text = await r.text();
        assert(r.status === 201, `publish ${file}: ${r.status} ${text.slice(0, 300)}`);
        const set = await fetch(`${N}/v1/apps/${file}`, { method: 'PATCH', headers: as(owner.token), body: JSON.stringify({ open_to: openTo }) });
        assert(set.status === 200, `open_to ${openTo}: ${set.status} ${(await set.text()).slice(0, 300)}`);
        origins[file] = (await appOriginUrl(node.config, node.storage, owner.name, file)).replace(/\/$/, '');
        assert(origins[file].includes(APP_HOST), `the app's own address: "${origins[file]}"`);
    }
});

await test('1. a link to one view of the app opens that view on a first open, without a grant', async () => {
    const v = await visit(await signedInOwner(), `${origins[CLOSED]}/#task/7`, 'MINE');
    assert(v.url.host.endsWith(`${APP_HOST}:${PORT}`) && v.heading === 'MINE', `the app did not open on its origin: ${v.url.href} "${v.heading}"`);
    assert(v.url.hash === '#task/7', `the address lost its view: ${v.url.href}`);
});

await test('2. the listing is asked once, with the session, and the console has no 401', async () => {
    const v = await visit(await signedInOwner(), `${origins[CLOSED]}/`, 'MINE');
    assert(v.heading === 'MINE', `the app did not open: ${v.url.href}`);
    assert(v.listings.length === 1 && v.listings[0].auth && v.listings[0].status === 200, `the listing requests: ${JSON.stringify(v.listings)}`);
    const bad = v.errors.filter((e) => /\b(401|403|404)\b/.test(e));
    assert(bad.length === 0, `console errors: ${JSON.stringify(bad)}`);
    const tools = await v.p.evaluate(() => (window.AIMEAT?.webmcp?.tools ?? []).map((t: { name: string }) => t.name));
    assert(tools.includes('about-this-app'), `the listing's answer was not read: ${JSON.stringify(tools)}`);
});

await test('3. the owner\'s name in the pill reads on the light page', async () => {
    const v = await visit(await signedInOwner(), `${origins[CLOSED]}/`, 'MINE');
    const seen = await v.p.evaluate(() => {
        const name = document.querySelector('.aimeat-auth-ghii');
        if (!name) return null;
        let paper = '';
        for (let el = name; el && !paper; el = el.parentElement) {
            const c = getComputedStyle(el).backgroundColor;
            if (c && c !== 'transparent' && !/, 0\)$/.test(c)) paper = c;
        }
        return { text: name.textContent, ink: getComputedStyle(name).color, paper };
    });
    assert(seen && seen.text.includes(owner.name), `the pill names the owner: ${JSON.stringify(seen)}`);
    const light = (css: string) => {
        const [r, g, b] = css.match(/[\d.]+/g)!.map((n) => Number(n) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [light(seen!.ink), light(seen!.paper)];
    const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    assert(contrast >= 4.5, `contrast ${contrast.toFixed(2)} (${seen!.ink} on ${seen!.paper})`);
});

await test('4. EDGE: an open app is as before: its listing is asked once, without a session', async () => {
    const v = await visit(await signedInOwner(), `${origins[OPEN]}/#view`, 'OPEN');
    assert(v.heading === 'OPEN' && v.url.hash === '#view', `the open app: ${v.url.href} "${v.heading}"`);
    assert(v.listings.length === 1 && !v.listings[0].auth && v.listings[0].status === 200, `the listing requests: ${JSON.stringify(v.listings)}`);
});

await test('5. FAILURE: another signed-in account gets neither the page nor the listing', async () => {
    const r = await fetch(`${N}/v1/apps/${owner.name}/${CLOSED}/webmcp`, { headers: as(other.token) });
    expectHiddenFromOther(r, 'the listing of an app only its owner opens');
    const theirs = await signedIn(other);
    try {
        const v = await visit(theirs, `${origins[CLOSED]}/#task/7`, 'MINE');
        assert(v.heading !== 'MINE', `another account was served the page at ${v.url.href}`);
    } finally { await theirs.close(); }
});

await test('6. FAILURE: a visitor gets no page, and the listing without a credential is 401 SIGN_IN_REQUIRED', async () => {
    const r = await fetch(`${N}/v1/apps/${owner.name}/${CLOSED}/webmcp`);
    const body = await r.json() as { error?: { code?: string } };
    assert(r.status === 401 && body.error?.code === 'SIGN_IN_REQUIRED', `the listing answered a visitor ${r.status} ${JSON.stringify(body.error)}`);
    if (!browser) skip(`no browser: ${noBrowser}`);
    const visitor = await browser.newContext({ locale: 'en-US' });
    try {
        const v = await visit(visitor, `${origins[CLOSED]}/`, 'MINE');
        assert(v.heading !== 'MINE', `a visitor was served the page at ${v.url.href}`);
    } finally { await visitor.close(); }
});

if (browser) await browser.close();
await new Promise<void>((r) => node.server.close(() => r()));
finish();
