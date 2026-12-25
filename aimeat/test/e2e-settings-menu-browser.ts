/**
 * @file test/e2e-settings-menu-browser.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The menu navigation rule, in a real browser: one press on a menu item opens that page
 *   at its start (public/views/profile/landing-page.js openStart, public/views/admin.js switchPage),
 *   the words of the path over a Settings page lead to their places (components/Crumb.js,
 *   CrumbPlaces), and an admin link that carries its target in the address keeps it (admin.js
 *   LINK_TARGETS: Config's `q`, Themes & Styles' `view=fonts`).
 *
 *   Designed use: on Settings & Controls a press on a menu item opens the page with its `?tab=` alone,
 *   whatever the address named before; a second press on the same item draws the same page again from
 *   its start and does not close it to the overview. The path's first word leads to the overview and
 *   a menu group's name shows that group in the menu. On the admin pages the Receivers page's link to
 *   Config opens Config searched on the setting it names, and the Compliance page's link to Fonts opens
 *   Themes & Styles on its Fonts tab.
 *   Failure modes: a press in the admin menu opens a page with nothing but its `?tab=`, so a `q` or a
 *   `view` the address held is not carried to it; a second press on the open admin page draws it again;
 *   a signed-in owner who is not the operator is refused the admin dashboard (403) and sees no menu.
 *
 *   Drives Chromium through playwright-core, as scripts/check-signed-in-browser.mjs does. A machine
 *   with no Chromium build skips every case with that reason; it never passes them.
 *   Boots its own node in-process (block 31400).
 * @usage cd aimeat && pnpm exec node --env-file=.env.test.sqlite --import tsx test/run-e2e-ci.ts --test=e2e-settings-menu-browser
 * @version-history
 *   2026-12-25 — Test 8 is two: the 403 over the API, and the page in a browser, a skip without one.
 *   v1.1.0 — 2026-12-20 — Case 2b: the browser tab names the open Settings page before the menu word
 *     ("Skills · Settings & Controls — AIMEAT") and follows a menu press to another page. Case 7
 *     waits for the Themes & Styles tab row to draw: read at once it was empty in 1 of 3 runs.
 *   v1.0.2 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.1 — 2026-12-07 — Case 8 registers the operator first when there is no browser: on CI the
 *     setup registered nobody, the case's own owner became the node's first account and so its
 *     operator, and the refusal it asserts answered 200 (setup no longer matched production).
 *   v1.0.0 — 2026-12-06 — Initial (NextGen 2026-12, the navigation rule of e25951ac0 and 4b96e7760).
 */
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { BASE, assert, finish, skip, test } from './helpers/harness.js';
import { bootNode } from './helpers/boot-node.js';
import { suitePort } from './helpers/free-port.js';
import { registerOwner } from './helpers/owner-login.js';

type Page = {
    goto(url: string, opts?: Record<string, unknown>): Promise<unknown>;
    url(): string;
    evaluate<T>(fn: (arg: any) => T, arg?: unknown): Promise<T>;
    waitForFunction(fn: (arg: any) => unknown, arg?: unknown, opts?: Record<string, unknown>): Promise<unknown>;
    waitForLoadState(state: string, opts?: Record<string, unknown>): Promise<void>;
    waitForTimeout(ms: number): Promise<void>;
    fill(selector: string, value: string): Promise<void>;
    click(selector: string): Promise<void>;
    locator(selector: string, opts?: Record<string, unknown>): { first(): { click(opts?: Record<string, unknown>): Promise<void>; count(): Promise<number> }; count(): Promise<number> };
};
/** The browser globals the page.evaluate callbacks read; the test program has no DOM lib. */
declare const document: any;
declare const window: any;
type HTMLElement = any;
type HTMLInputElement = any;

const require = createRequire(import.meta.url);
const en = require('../locales/en.json') as Record<string, any>;
const word = (path: string): string => {
    const v = path.split('.').reduce<any>((a, k) => (a == null ? a : a[k]), en);
    if (typeof v !== 'string') throw new Error(`no English word at ${path}`);
    return v;
};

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

console.log('\n=== AIMEAT menu navigation in a browser E2E ===\n');

const PORT = suitePort(31400, BASE);
const node = await bootNode({ port: PORT, nodeId: 'aimeat-menu-001-e2e' });
const N = node.baseUrl;
const stamp = Date.now().toString(36).slice(-5);

// The browser, or the reason there is none.
let browser: { newContext(o?: Record<string, unknown>): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> } | null = null;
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

let page: Page | null = null;
const need = (): Page => { if (!page) skip(`no browser: ${noBrowser || 'the sign-in did not finish'}`); return page; };
const settle = async (p: Page) => { await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {}); await p.waitForTimeout(250); };
const here = (p: Page) => { const u = new URL(p.url()); return u.pathname + u.search + u.hash; };
/** Mark the open page's body, so a later look can tell whether the page was drawn again. */
const mark = (p: Page, selector: string) => p.evaluate((s: string) => { const el = document.querySelector(s); if (el) (el as HTMLElement).dataset.e2eProbe = 'old'; return !!el; }, selector);
const marked = (p: Page, selector: string) => p.evaluate((s: string) => (document.querySelector(s) as HTMLElement | null)?.dataset.e2eProbe === 'old', selector);
const menuItem = (p: Page, cls: string, label: string) =>
    p.locator(`button.${cls}`, { hasText: label }).first();

const SKILLS = word('skills.tabLabel');
const SETTINGS = word('nav.profile');
const GROUP = word('profile.landing.menuBuildShare');

await test('Setup: the operator signs in through the sign-in form', async () => {
    if (!browser) skip(`no browser: ${noBrowser}`);
    const owner = await registerOwner(N, `menuop${stamp}`);
    const ctx = await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(`${N}/v1/home`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.evaluate(() => (window as any).AIMEAT?.auth?.showLoginModal?.({}));
    await p.fill('#aimeat-username', owner.name);
    await p.fill('#aimeat-password', owner.password);
    await p.click('#aimeat-go-btn');
    await p.waitForFunction(() => !!(window as any).AIMEAT?.auth?.getSession?.()?.jwt, null, { timeout: 15_000 });
    // A Fonts face without licence data, so the Compliance page has its link to Fonts.
    const font = await fetch(`${N}/v1/themes/fonts/Menu-Probe`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` },
        body: JSON.stringify({ family: 'Menu Probe', files: [{ weight: '400' }] }),
    });
    assert(font.status === 201 || font.status === 200, `the face without licence data: ${font.status} ${(await font.text()).slice(0, 200)}`);
    page = p;
});

console.log('\nSettings & Controls');

await test('1. one press on a menu item opens the page with its ?tab= alone, whatever the address named', async () => {
    const p = need();
    await p.goto(`${N}/v1/profile?tab=skills&section=gone#later`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await menuItem(p, 'side-menu-item', SKILLS).click();
    await settle(p);
    assert(here(p) === '/v1/profile?tab=skills', `the address after one press: ${here(p)}`);
    const head = await p.evaluate(() => document.querySelector('.settings-frame-head .poster-crumb')?.textContent?.trim() ?? '');
    assert(head === SKILLS, `the page's head names it: "${head}"`);
});

await test('2. a second press on the same item draws the page again from its start and does not close it', async () => {
    const p = need();
    assert(await mark(p, '.settings-frame-body'), 'the page body is there to mark');
    await menuItem(p, 'side-menu-item', SKILLS).click();
    await settle(p);
    assert(here(p) === '/v1/profile?tab=skills', `the address after the second press: ${here(p)}`);
    const head = await p.evaluate(() => document.querySelector('.settings-frame-head .poster-crumb')?.textContent?.trim() ?? '');
    assert(head === SKILLS, `the second press closed the page: head "${head}"`);
    assert(!(await marked(p, '.settings-frame-body')), 'the page was not drawn again from its start');
});

await test('2b. the browser tab names the open page before the menu word, and follows a press to another page', async () => {
    const p = need();
    const titled = async () => p.evaluate(() => {
        const h = document.querySelector('#app h1');
        return { h1: (h?.textContent ?? '').replace(/\s+/g, ' ').trim(), title: document.title };
    });
    const first = await titled();
    assert(first.h1 !== '' && first.title === `${first.h1} · ${SETTINGS} — AIMEAT`, `the tab on Skills: "${first.title}" (heading "${first.h1}")`);
    const KNOWLEDGE = word('knowledge.tabLabel');
    await menuItem(p, 'side-menu-item', KNOWLEDGE).click();
    await settle(p);
    const next = await titled();
    assert(next.h1 !== first.h1 && next.title === `${next.h1} · ${SETTINGS} — AIMEAT`, `the tab after a press on ${KNOWLEDGE}: "${next.title}" (heading "${next.h1}")`);
    await menuItem(p, 'side-menu-item', SKILLS).click();
    await settle(p);
});

await test('3. the path: a menu group\'s name shows that group in the menu', async () => {
    const p = need();
    await p.locator('.og-crumb .og-crumb-link', { hasText: GROUP }).first().click();
    await settle(p);
    const focused = await p.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    assert(focused.includes(GROUP), `the group's title has the focus: "${focused}"`);
    assert(here(p) === '/v1/profile?tab=skills', `the group's name keeps the page: ${here(p)}`);
});

await test('4. the path: the first word is the link to the overview, and one press goes there', async () => {
    const p = need();
    const href = await p.evaluate((w: string) => [...document.querySelectorAll('.og-crumb a.og-crumb-link')].find((a) => a.textContent?.trim() === w)?.getAttribute('href') ?? null, SETTINGS);
    assert(href === '/v1/profile', `the first word's link: ${href}`);
    await p.locator('.og-crumb a.og-crumb-link', { hasText: SETTINGS }).first().click();
    await settle(p);
    const head = await p.evaluate(() => document.querySelector('.settings-frame-head .poster-crumb')?.textContent?.trim() ?? '');
    assert(!new URL(p.url()).searchParams.has('tab') && head === '', `the overview is open: ${here(p)} head "${head}"`);
});

console.log('\nThe admin pages');

await test('5. the Receivers page\'s link to Config opens Config searched on its setting, and the address keeps q', async () => {
    const p = need();
    await p.goto(`${N}/v1/admin?tab=receivers`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.locator('button', { hasText: word('receivers.admin.mode.toConfig') }).first().click();
    await settle(p);
    const u = new URL(p.url());
    assert(u.searchParams.get('tab') === 'config' && u.searchParams.get('q') === 'visibility.receivers_mode', `the address: ${here(p)}`);
    const searched = await p.evaluate(() => [...document.querySelectorAll('input')].some((i) => (i as HTMLInputElement).value === 'visibility.receivers_mode'));
    assert(searched, 'Config opened searched on the setting');
});

await test('6. a press on Config in the admin menu opens it with its ?tab= alone, and again draws it from its start', async () => {
    const p = need();
    await menuItem(p, 'operator-menu-item', word('dashboard.config')).click();
    await settle(p);
    assert(here(p) === '/v1/admin?tab=config', `a menu press carries no q: ${here(p)}`);
    const searched = await p.evaluate(() => [...document.querySelectorAll('input')].some((i) => (i as HTMLInputElement).value === 'visibility.receivers_mode'));
    assert(!searched, 'the menu press opened Config still searched');
    assert(await mark(p, '.og-main > *'), 'the page is there to mark');
    await menuItem(p, 'operator-menu-item', word('dashboard.config')).click();
    await settle(p);
    assert(here(p) === '/v1/admin?tab=config' && !(await marked(p, '.og-main > *')), `the second press did not draw Config again: ${here(p)}`);
});

await test('7. the Compliance page\'s link to Fonts opens Themes & Styles on its Fonts tab, and the address keeps view=fonts', async () => {
    const p = need();
    await p.goto(`${N}/v1/admin?tab=compliance`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.locator('button', { hasText: word('admin.compliance.toFonts') }).first().click();
    await settle(p);
    const u = new URL(p.url());
    assert(u.searchParams.get('tab') === 'themes' && u.searchParams.get('view') === 'fonts', `the address: ${here(p)}`);
    // Themes & Styles is lazy-loaded: its tab row can draw after the network is idle.
    await p.waitForFunction(() => !!document.querySelector('.poster-tab.is-on')?.textContent?.trim(), null, { timeout: 10_000 }).catch(() => {});
    const tab = await p.evaluate(() => document.querySelector('.poster-tab.is-on')?.textContent?.trim() ?? '');
    assert(tab === word('themes.tab.fonts'), `the open tab: "${tab}"`);
    await menuItem(p, 'operator-menu-item', word('dashboard.themes')).click();
    await settle(p);
    assert(here(p) === '/v1/admin?tab=themes', `a menu press carries no view: ${here(p)}`);
});

// Without a browser the setup registered nobody, and the first account on a fresh node is its
// operator: one is registered here first, so `other` is never the node's first account.
if (!browser) await registerOwner(N, `menuop${stamp}`);
const other = await registerOwner(N, `menuother${stamp}`);

await test('8. a signed-in owner who is not the operator is refused the dashboard read with 403', async () => {
    // Over the API, so the refusal is asserted whether or not this machine has a browser.
    const r = await fetch(`${N}/v1/admin/dashboard`, { headers: { Authorization: `Bearer ${other.token}` } });
    assert(r.status === 403, `another owner reads the admin dashboard: ${r.status}`);
});

await test('8b. a signed-in owner who is not the operator gets no admin page', async () => {
    if (!browser) skip(`no browser: ${noBrowser}`);
    const ctx = await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 900 } });
    const p = await ctx.newPage();
    await p.goto(`${N}/v1/home`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    await p.evaluate(() => (window as any).AIMEAT?.auth?.showLoginModal?.({}));
    await p.fill('#aimeat-username', other.name);
    await p.fill('#aimeat-password', other.password);
    await p.click('#aimeat-go-btn');
    await p.waitForFunction(() => !!(window as any).AIMEAT?.auth?.getSession?.()?.jwt, null, { timeout: 15_000 });
    await p.goto(`${N}/v1/admin?tab=config&q=visibility.receivers_mode`, { waitUntil: 'domcontentloaded' });
    await settle(p);
    // The refusal is drawn after the dashboard read answers, which can come after the network is idle.
    await p.waitForFunction((t) => document.body.innerText.includes(t), word('dashboard.accessDenied'), { timeout: 15_000 }).catch(() => {});
    const menu = await p.locator('button.operator-menu-item').count();
    const text = await p.evaluate(() => document.body.innerText);
    assert(menu === 0 && text.includes(word('dashboard.accessDenied')), `the admin page opened for another owner: ${menu} menu items`);
});

if (browser) await browser.close();
await new Promise<void>((r) => node.server.close(() => r()));
finish();
