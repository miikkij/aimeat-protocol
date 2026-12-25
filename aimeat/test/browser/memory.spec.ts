/**
 * @file test/browser/memory.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person writes a record on the Memory page and reads it after a reload; another person's
 *   page and API answer do not hold it.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { api, expect, newOwner, openTab, signedIn, test } from './kit.js';

test('a record written on the Memory page is there after a reload, for its owner alone', async ({ browser }) => {
    const [bob, carol] = [await newOwner('bob'), await newOwner('carol')];
    const page = await signedIn(browser, bob);
    const main = page.getByRole('main');
    await openTab(page, 'memory', 'Memory');
    await main.getByRole('button', { name: '+ New entry' }).click();
    await main.getByRole('textbox', { name: 'Key' }).fill('recipes.soup');
    await main.getByRole('textbox', { name: 'Value' }).fill('Leek, potato and a bay leaf');
    await main.getByRole('button', { name: 'Save', exact: true }).click();
    const space = main.getByRole('button', { name: 'recipes', exact: true });
    await expect(space).toBeVisible();

    await page.reload();
    await space.click();
    await main.getByRole('button', { name: 'soup', exact: true }).click();
    await expect(main.getByRole('heading', { level: 1, name: 'recipes.soup' })).toBeVisible();
    await expect(main.getByText('Leek, potato and a bay leaf')).toBeVisible();

    const other = await signedIn(browser, carol);
    await openTab(other, 'memory', 'Memory');
    await expect(other.getByRole('main').getByRole('button', { name: 'onboarding', exact: true })).toBeVisible();
    await expect(other.getByRole('main').getByRole('button', { name: 'recipes', exact: true })).toHaveCount(0);
    expect((await api('/v1/memory/recipes.soup', { token: carol.token })).status).toBe(404);
});
