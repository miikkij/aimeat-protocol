/**
 * @file test/browser/kit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the browser paths share: an account made over the API, a person with a browser of
 *   their own who signs in through the dialog, and a call to the node's API for a path's data and for
 *   what a page cannot show (an agent's token).
 *
 *   Every person gets a browser context of their own, so no path and no person shares a session. A page
 *   offers its tour in a corner on the first visit; it is declined whenever it stands in the way of a press.
 * @structure api() · newOwner() · visitor() · signedIn() · openTab()
 * @usage
 *   const bob = await newOwner('bob');
 *   const page = await signedIn(browser, bob);
 *   await openTab(page, 'memory', 'Memory');
 * @version-history
 *   v1.1.0 — 2026-12-29 — The signage screen the test node names (SIGNAGE) answers in every person's browser.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { expect, type Browser, type Page } from '@playwright/test';
import { OWNER_PASSWORD, registerOwner, type RegisteredOwner } from '../helpers/owner-login.js';

export { expect, test } from '@playwright/test';
export { OWNER_PASSWORD as PASSWORD };

function fromRunner(name: string): string {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not set. Run the browser paths with \`pnpm test:browser\`.`);
    return value;
}

export const API = fromRunner('BROWSER_API');
export const WEB = fromRunner('BROWSER_WEB');
export const OPERATOR = { name: fromRunner('BROWSER_OPERATOR'), password: fromRunner('BROWSER_OPERATOR_PASSWORD') };

/** The signage screen the node's front page frames. Its host does not exist: the browser gets this page. */
const SIGNAGE = fromRunner('AIMEAT_SITE_SIGNAGE_URL');
export const SIGNAGE_SAYS = 'Open today from 9 to 17';

export interface Answer { status: number; body: any }

/** Call the node. The caller asserts the status: a path never goes on after a write that was refused. */
export async function api(path: string, opts: { method?: string; body?: unknown; token?: string } = {}): Promise<Answer> {
    const res = await fetch(`${API}${path}`, {
        method: opts.method ?? 'GET',
        headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    });
    const text = await res.text();
    try { return { status: res.status, body: JSON.parse(text) }; } catch { return { status: res.status, body: { _raw: text } }; }
}

/** A name nobody else on the node has: `bob-3fa9c1`. */
export const uniqueName = (label: string): string => `${label}-${randomBytes(3).toString('hex')}`;

export const newOwner = (label: string): Promise<RegisteredOwner> => registerOwner(API, uniqueName(label));

/** A person who is not signed in, in a browser of their own. */
export async function visitor(browser: Browser): Promise<Page> {
    const context = await browser.newContext();
    await context.route(`${new URL(SIGNAGE).origin}/**`, route => route.fulfill({
        contentType: 'text/html', body: `<!DOCTYPE html><title>Screen</title><link rel="icon" href="data:,"><p>${SIGNAGE_SAYS}</p>`,
    }));
    const page = await context.newPage();
    const tour = page.getByRole('complementary', { name: 'New here?' });
    await page.addLocatorHandler(tour, () => tour.getByRole('button', { name: 'Not now' }).click());
    return page;
}

/** Fill in the sign-in dialog that is open on the page, and press Sign in. */
export async function fillSignIn(page: Page, account: { name: string; password: string }): Promise<void> {
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox', { name: 'Username or email' }).fill(account.name);
    await dialog.getByRole('textbox', { name: 'Password' }).fill(account.password);
    await dialog.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/** A person signed in through the dialog, in a browser of their own, on their home page. */
export async function signedIn(browser: Browser, account: { name: string; password: string }): Promise<Page> {
    const page = await visitor(browser);
    await page.goto('/v1/home');
    await page.getByRole('button', { name: 'Sign in or register' }).click();
    await fillSignIn(page, account);
    await expect(page.getByRole('link', { name: account.name, exact: true })).toBeVisible();
    return page;
}

/** Open one page of Settings & Controls by its address, and wait for its heading. */
export async function openTab(page: Page, tab: string, heading: string): Promise<void> {
    await page.goto(`/v1/profile?tab=${tab}`);
    await expect(page.getByRole('main').getByRole('heading', { level: 1, name: heading })).toBeVisible();
}
