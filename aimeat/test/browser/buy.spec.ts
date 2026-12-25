/**
 * @file test/browser/buy.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person buys a package with the node's test money: the page says it is bought and lets
 *   them install it, their wallet holds the purchase, and the seller's page holds the sale.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { api, expect, newOwner, openTab, signedIn, test, uniqueName } from './kit.js';

test('a package bought with test money is paid on the buyer\'s page and on the seller\'s page', async ({ browser }) => {
    const [bob, carol] = [await newOwner('bob'), await newOwner('carol')];
    const name = uniqueName('garden-kit');
    // The seller's own payment account; the test handler takes no real money through it.
    const payout = await api('/v1/commerce/payout/stripe', { method: 'PUT', token: bob.token, body: { secret_key: 'sk_test_browser_path' } });
    expect(payout.status, JSON.stringify(payout.body)).toBe(200);
    const made = await api('/v1/packages', {
        method: 'POST', token: bob.token,
        body: {
            name, description: 'A garden diary to start from.', category: 'other', tags: [], visibility: 'private', status: 'published',
            components: [{ id: 'ui', type: 'app', label: 'Garden diary', content: '<!DOCTYPE html><html lang="en"><head><title>Garden diary</title></head><body><h1>Garden diary</h1></body></html>' }],
        },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const group = encodeURIComponent(made.body.data.packageGroupId as string);
    const priced = await api(`/v1/packages/${group}/price`, { method: 'PUT', token: bob.token, body: { price: { amount: 12_000_000, currency: 'EUR' } } });
    expect(priced.status, JSON.stringify(priced.body)).toBe(200);

    const page = await signedIn(browser, carol);
    const main = page.getByRole('main');
    await page.goto(`/v1/appcat?view=get&entry=${group}`);
    await expect(main.getByRole('button', { name: 'Buy, €12.00' })).toBeVisible();
    await expect(main.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
    await main.getByRole('button', { name: 'Pay with test money' }).click();
    const offer = main.getByRole('region', { name: 'Garden diary' });
    await expect(offer).toContainText('Bought · not installed');
    // What was paid for is delivered: the buyer gets a copy of their own.
    await offer.getByRole('button', { name: 'Install', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Install', exact: true }).click();
    await expect(offer).not.toContainText('not installed');

    await openTab(page, 'wallet', 'Wallet');
    // The day stands between the two on the row.
    await expect(main).toContainText(new RegExp(`You bought ${name}\\s*paid[\\d/:,\\s]*€12\\.00`));

    const seller = await signedIn(browser, bob);
    const sellerMain = seller.getByRole('main');
    await openTab(seller, 'packages', 'Packages');
    await sellerMain.getByRole('button', { name: 'Open', exact: true }).click();
    await expect(sellerMain).toContainText(new RegExp(`${carol.name}[^€]*€12\\.00[^€]*paid`));
});
