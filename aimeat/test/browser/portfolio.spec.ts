/**
 * @file test/browser/portfolio.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person publishes a portfolio page through the builder, and a visitor without a session
 *   reads it at the public address the builder gives. Until the page is published, the same address shows
 *   the visitor nothing of it.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import type { Page } from '@playwright/test';
import { api, expect, newOwner, openTab, signedIn, test, visitor } from './kit.js';

const PAGE = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>Rye bread by Bob</title></head>
<body><h1>Rye bread, baked on Thursdays</h1><p>The starter is from 1998.</p></body>
</html>`;

/** The visitor opens the address and is told that there is no page. */
async function findsNothing(guest: Page, address: string): Promise<void> {
    await guest.goto(address);
    await expect(guest.getByRole('main').getByRole('heading', { name: 'Portfolio not found' })).toBeVisible();
    await expect(guest.locator('iframe')).toHaveCount(0);
}

test('a portfolio published in the builder is read by a visitor at its public address, and not before', async ({ browser }) => {
    const bob = await newOwner('bob');
    const address = `/v1/portfolio/${bob.name}`;
    const guest = await visitor(browser);
    const page = await signedIn(browser, bob);
    const main = page.getByRole('main');

    await openTab(page, 'portfolio', 'Portfolio');
    await main.getByRole('button', { name: 'Open the builder' }).click();
    await expect(main.getByRole('heading', { level: 1, name: 'Build Your Portfolio' })).toBeVisible();
    await main.getByRole('textbox', { name: 'Paste your portfolio HTML here from AI chat...' }).fill(PAGE);
    // The page is written and not yet published.
    await findsNothing(guest, address);
    expect((await api(`/v1/portfolio/data/${bob.name}`)).status).toBe(404);

    await main.getByRole('button', { name: 'Publish pasted HTML' }).click();
    await expect(main.getByText('Portfolio published!', { exact: true })).toBeVisible();
    const link = main.getByRole('link', { name: 'View public portfolio' });
    await expect(link).toHaveAttribute('href', new RegExp(`${address}$`));

    await guest.goto((await link.getAttribute('href'))!);
    // The visitor has no session: the page offers to sign in.
    await expect(guest.getByRole('button', { name: 'Sign in or register' })).toBeVisible();
    const shown = guest.getByRole('main').locator('iframe').contentFrame();
    await expect(shown.getByRole('heading', { level: 1, name: 'Rye bread, baked on Thursdays' })).toBeVisible();
    await expect(shown.getByText('The starter is from 1998.')).toBeVisible();
});
