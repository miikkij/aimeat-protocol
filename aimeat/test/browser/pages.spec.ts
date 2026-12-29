/**
 * @file test/browser/pages.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The language a visitor picks holds over a reload, and pages open without an error: none in
 *   the browser's console, none on the page, none the page caught and kept to itself, no refused or failed
 *   request, and no part that never finishes loading.
 *
 *   Two lists hold the main pages, signed out and signed in, and they do not grow with each new page.
 *   Every tab of Settings & Controls and every admin page is opened too. Those come from the registries
 *   the views draw them from (registry.ts), so a new tab is opened from the day it is registered. A tab
 *   must open as itself: the shell names it, it has content, and the content is no other tab's.
 *   What a page does is verified in a browser when it is built (skill aimeat-frontend-verify).
 * @structure EXPECTED · troubles() · restOf() · openEach() · openTabs() · the tests
 * @version-history
 *   v1.2.0 — 2026-12-29 — The front page shows the signage screen the operator named. Its frame loads when the
 *     browser comes near it, so the page's own test met a blocked frame only now and then.
 *   v1.1.1 — 2026-12-27 — A page is at rest when nothing on it loads and its text stands still (settle, from the
 *     accessibility sweep). Playwright's `networkidle` ended while a slow page had asked for a sixth of its
 *     files, and did not end at all on a page that reads its data again while the other paths write.
 *   v1.1.0 — 2026-12-26 — Every tab of Settings & Controls and every admin page, from the registries. A
 *     page also fails on an error it shows or caught, and on a part that is still loading.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Page } from '@playwright/test';
import { settle, trackRequests } from '../../scripts/lib/sweep-pages.js';
import { expect, newOwner, OPERATOR, SIGNAGE_SAYS, signedIn, test, visitor, WEB } from './kit.js';
import { registeredTabs, sectionOwners, type Tab, type View } from './registry.js';

const SIGNED_OUT = [
    '/v1/portal', '/v1/home', '/v1/how-it-works', '/v1/connect-your-ai', '/v1/appcat', '/v1/everything',
    '/v1/glossary', '/v1/changelog', '/v1/help', '/v1/profile',
];
const SIGNED_IN = ['/v1/home', '/v1/home?agents=1', '/v1/home?trail=1', '/v1/appcat', '/v1/chat', '/v1/profile'];
/** The answers that are an answer, each with the line the page notes when it takes it. */
const EXPECTED: Record<string, RegExp[]> = {
    // The person's own reaction symbols are a record a new account never wrote; the page keeps the
    // default symbols (views/profile/inbox-tab/reactions.js).
    '/v1/profile?tab=messages': [
        /^404 \/v1\/memory\/[^/]+\/messages\.reactions$/,
        /^caught: inbox reactions: palette: Public memory not found: messages\.reactions$/,
    ],
    // This node has no VAPID key, so push is off (src/routes/push.ts); the page says so.
    '/v1/profile?tab=notifications': [
        /^503 \/v1\/push\/vapid-key$/,
        /^caught: notifications-tab: vapid: This feature is turned off on this server\./,
    ],
};

/** What goes wrong in the browser while it is on `page`. A request the browser itself drops, when it
 *  leaves a page or stops loading a film, is not a failure. */
function troubles(page: Page): string[] {
    const found: string[] = [];
    const path = (url: string): string => url.replace(WEB, '').replace(/\?.*$/, '');
    // A refused request is taken from its answer below; the browser's own line on it is the same event.
    page.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) found.push(`console: ${m.text().split('\n')[0]}`); });
    page.on('pageerror', e => { found.push(`uncaught: ${e.message}`); });
    page.on('response', r => { if (r.status() >= 400) found.push(`${r.status()} ${path(r.url())}`); });
    page.on('requestfailed', r => { if (r.failure()?.errorText !== 'net::ERR_ABORTED') found.push(`failed ${path(r.url())} ${r.failure()?.errorText}`); });
    return found;
}

/** Wait until the page is at rest, and give what is wrong on it then: a part that never finished loading,
 *  an error the page shows, and the errors it caught without showing them (public/js/swallowed.js). */
async function restOf(page: Page, lastRequest: () => number): Promise<string[]> {
    await settle(page, lastRequest, 40_000);
    // The loading line, the spinner and a busy part (components/Note.js, css/components/loading-mark.css).
    const loading = page.locator('.loading-mark, .spinner, .loading-text, [aria-busy="true"]').filter({ visible: true });
    const done = await loading.first().waitFor({ state: 'hidden' }).then(() => true, () => false);
    const stuck = done ? [] : await loading.allInnerTexts();
    const shown = await page.getByRole('alert').filter({ visible: true }).allInnerTexts();
    const caught = await page.evaluate(() => (globalThis as unknown as { AIMEAT_SWALLOWED?: () => { where: string; error: string }[] })
        .AIMEAT_SWALLOWED?.().map(e => `${e.where}: ${e.error}`) ?? []);
    return [
        ...stuck.map(text => `still loading: ${text}`),
        ...shown.filter(text => text.trim()).map(text => `shows an error: ${text}`),
        ...caught.map(line => `caught: ${line}`),
    ];
}

/** Open every page in turn until it is at rest, and give what went wrong, each line with its page.
 *  `judge` adds what the caller finds wrong on the page that is open. */
async function openEach(page: Page, paths: string[], judge: (path: string) => Promise<string[]> = async () => []): Promise<string[]> {
    const found = troubles(page);
    const lastRequest = trackRequests(page);
    const wrong: string[] = [];
    for (const path of paths) {
        found.length = 0;
        await page.goto(path);
        const headed = await expect(page.getByRole('heading', { level: 1 }).first()).not.toBeEmpty().then(() => true, () => false);
        const lines = [...(headed ? [] : ['the page has no heading']), ...await restOf(page, lastRequest), ...await judge(path), ...found];
        wrong.push(...lines.filter(line => !EXPECTED[path]?.some(answer => answer.test(line))).map(line => `${path}: ${line}`));
    }
    return wrong;
}

/** Where each shell writes the name of the tab that is open, and where it draws the tab itself. */
const SHELL: Record<View, { name: string; body: string }> = {
    profile: { name: '.settings-frame-head', body: '.settings-frame-body' },
    admin: { name: '.operator-menu [aria-current="page"] .operator-menu-label', body: '.operator-frame-page .og-main' },
};

/** Open tabs by their address. Each must open as itself: a name the shell does not know opens the start
 *  page, a component that draws nothing leaves the body empty, and a wrong one draws another tab. */
async function openTabs(page: Page, view: View, tabs: Tab[]): Promise<string[]> {
    const byPath = new Map(tabs.map(tab => [`/v1/${view}?tab=${tab.id}`, tab]));
    const owners = sectionOwners(view);
    const bodies = new Map<string, string>();
    return openEach(page, [...byPath.keys()], async path => {
        const tab = byPath.get(path)!;
        const name = (await page.locator(SHELL[view].name).allTextContents()).join(' ').trim();
        if (name !== tab.name) return [`opened "${name}", not "${tab.name}"`];
        const body = (await page.locator(SHELL[view].body).first().innerText()).trim();
        if (!body) return ['the tab is empty'];
        const same = bodies.get(body);
        bodies.set(body, tab.id);
        const drawn = await page.evaluate(ids => {
            const { document } = globalThis as unknown as { document: { getElementById(id: string): object | null } };
            return ids.filter(id => document.getElementById(id));
        }, Object.keys(owners));
        // A tab may draw a section of another tab beside its own (Agent status has the basic agents of
        // Agents). One that has sections and draws only another tab's is the wrong content.
        const foreign = drawn.some(id => owners[id] === tab.id) ? [] : drawn;
        return [
            ...(same ? [`shows the same content as the tab ${same}`] : []),
            ...foreign.map(id => `shows the section ${id} of the tab ${owners[id]}`),
        ];
    });
}

/** The tabs in groups of at most `size`: one test opens one group, and the groups run side by side. */
const groups = (tabs: Tab[], size: number): Tab[][] =>
    Array.from({ length: Math.ceil(tabs.length / size) }, (_, i) => tabs.slice(i * size, (i + 1) * size));

test('a visitor who picks Finnish has Finnish after a reload and on the next page', async ({ browser }) => {
    const page = await visitor(browser);
    await page.goto('/v1/portal');
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toContainText('Say what you want.');
    await page.getByRole('button', { name: 'FI', exact: true }).click();
    await expect(heading).toContainText('Sano, mitä haluat.');
    await page.reload();
    await expect(heading).toContainText('Sano, mitä haluat.');
    await expect(page.locator('html')).toHaveAttribute('lang', 'fi');
    await page.goto('/v1/home');
    await expect(page.getByRole('main').getByRole('button', { name: 'Kirjaudu sisään', exact: true })).toBeVisible();
});

test('the front page shows the signage screen the operator named, on an address outside the node', async ({ browser }) => {
    const page = await visitor(browser);
    const found = troubles(page);
    await page.goto('/v1/portal');
    const frame = page.getByTitle('The live signage screen');
    await frame.scrollIntoViewIfNeeded();
    await expect(frame.contentFrame().getByText(SIGNAGE_SAYS)).toBeVisible();
    expect(found).toEqual([]);
});

test('the main pages open without an error for a visitor', async ({ browser }) => {
    expect(await openEach(await visitor(browser), SIGNED_OUT)).toEqual([]);
});

test('the main pages open without an error for a signed-in person', async ({ browser }) => {
    const page = await signedIn(browser, await newOwner('bob'));
    // The live stream of a visitor is limited per address (60 tickets a minute, src/routes/sse.ts), so a
    // page that restores a session must not ask for one: people behind one address would get 429.
    const asVisitor: string[] = [];
    page.on('request', r => { if (r.url().endsWith('/v1/events/visitor-ticket')) asVisitor.push(page.url()); });
    expect(await openEach(page, SIGNED_IN)).toEqual([]);
    expect(asVisitor, 'pages that asked for the live stream of a visitor').toEqual([]);
});

const settings = registeredTabs('profile');
groups(settings.filter(tab => !tab.operatorOnly), 8).forEach((tabs, i, all) => {
    test(`every tab of Settings & Controls opens as itself, without an error (${i + 1} of ${all.length})`, async ({ browser }) => {
        expect(await openTabs(await signedIn(browser, await newOwner('bob')), 'profile', tabs)).toEqual([]);
    });
});

test('the operator\'s own tabs of Settings & Controls open as themselves, without an error', async ({ browser }) => {
    expect(await openTabs(await signedIn(browser, OPERATOR), 'profile', settings.filter(tab => tab.operatorOnly))).toEqual([]);
});

test('an operator\'s tab named in the address opens the overview for anybody else', async ({ browser }) => {
    const page = await signedIn(browser, await newOwner('bob'));
    const tabs = settings.filter(tab => tab.operatorOnly);
    expect(tabs.length).toBeGreaterThan(0);
    for (const tab of tabs) {
        await page.goto(`/v1/profile?tab=${tab.id}`);
        await expect(page.getByRole('heading', { level: 1 }).first()).not.toBeEmpty();
        await expect(page.locator(SHELL.profile.name), `${tab.id} for an ordinary owner`).toHaveCount(0);
    }
});

// Six in a group: the design lab draws every component and takes as long as five other pages.
groups(registeredTabs('admin'), 6).forEach((tabs, i, all) => {
    test(`every admin page opens as itself, without an error (${i + 1} of ${all.length})`, async ({ browser }) => {
        expect(await openTabs(await signedIn(browser, OPERATOR), 'admin', tabs)).toEqual([]);
    });
});
