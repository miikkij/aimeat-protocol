/**
 * @file test/browser/pages.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The language a visitor picks holds over a reload, and the main pages open without an error
 *   in the browser's console and without a refused or failed request, signed out and signed in.
 *
 *   The two lists are the main pages, and they do not grow with each new page. A page's own feature is
 *   verified in a browser when it is built (skill aimeat-frontend-verify); the sweeps
 *   (scripts/a11y-sweep.ts, scripts/safari-sweep.ts) visit every page.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Page } from '@playwright/test';
import { expect, newOwner, signedIn, test, visitor, WEB } from './kit.js';

const SIGNED_OUT = [
    '/v1/portal', '/v1/home', '/v1/how-it-works', '/v1/connect-your-ai', '/v1/appcat', '/v1/everything',
    '/v1/glossary', '/v1/changelog', '/v1/help', '/v1/profile',
];
const SIGNED_IN = [
    '/v1/home', '/v1/home?agents=1', '/v1/home?trail=1', '/v1/appcat', '/v1/chat', '/v1/profile',
    ...['messages', 'organisms', 'memory', 'agents', 'notifications', 'packages', 'wallet', 'apps', 'access', 'ai', 'mcp', 'workflows']
        .map(tab => `/v1/profile?tab=${tab}`),
];
/** The two answers that are an answer: a record a new account never wrote, and push on a node without a key for it. */
const EXPECTED: Record<string, RegExp> = {
    '/v1/profile?tab=messages': /^404 \/v1\/memory\/[^/]+\/messages\.reactions$/,
    '/v1/profile?tab=notifications': /^503 \/v1\/push\/vapid-key$/,
};

/** What goes wrong in the browser while it is on `page`. A request the browser itself drops, when it
 *  leaves a page or stops loading a film, is not a failure. */
function troubles(page: Page): string[] {
    const found: string[] = [];
    const path = (url: string): string => url.replace(WEB, '').replace(/\?.*$/, '');
    // A refused request is taken from its answer below; the browser's own line on it is the same event.
    page.on('console', m => { if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) found.push(`console: ${m.text()}`); });
    page.on('pageerror', e => { found.push(`uncaught: ${e.message}`); });
    page.on('response', r => { if (r.status() >= 400) found.push(`${r.status()} ${path(r.url())}`); });
    page.on('requestfailed', r => { if (r.failure()?.errorText !== 'net::ERR_ABORTED') found.push(`failed ${path(r.url())} ${r.failure()?.errorText}`); });
    return found;
}

/** Open every page in turn until it is at rest, and give what went wrong, each line with its page. */
async function openEach(page: Page, paths: string[]): Promise<string[]> {
    const found = troubles(page);
    const wrong: string[] = [];
    for (const path of paths) {
        found.length = 0;
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).first()).not.toBeEmpty();
        await page.waitForLoadState('networkidle');
        wrong.push(...found.filter(line => !EXPECTED[path]?.test(line)).map(line => `${path}: ${line}`));
    }
    return wrong;
}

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

test('the main pages open without an error for a visitor', async ({ browser }) => {
    expect(await openEach(await visitor(browser), SIGNED_OUT)).toEqual([]);
});

test('the main pages open without an error for a signed-in person', async ({ browser }) => {
    expect(await openEach(await signedIn(browser, await newOwner('bob')), SIGNED_IN)).toEqual([]);
});
