/**
 * @file test/browser/admin.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's pages open for the operator, with the node's own figures, and are refused to
 *   an ordinary owner on the page and on the API the page reads.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { api, expect, newOwner, OPERATOR, signedIn, test } from './kit.js';

test('the operator page opens for the operator and is refused to an ordinary owner', async ({ browser }) => {
    const bob = await newOwner('bob');
    const operator = await signedIn(browser, OPERATOR);
    await operator.goto('/v1/admin?tab=ghii');
    const main = operator.getByRole('main');
    await expect(main.getByRole('navigation', { name: 'Operator menu' })).toBeVisible();
    await expect(main.getByText(bob.name).first()).toBeVisible();

    const page = await signedIn(browser, bob);
    await page.goto('/v1/admin?tab=ghii');
    await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Access Denied' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Operator menu' })).toHaveCount(0);
    await expect(page.getByRole('main').getByText(OPERATOR.name)).toHaveCount(0);
    const direct = await api('/v1/admin/dashboard', { token: bob.token });
    expect(direct.status, JSON.stringify(direct.body)).toBe(403);
});
