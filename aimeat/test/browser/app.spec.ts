/**
 * @file test/browser/app.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A published app opens at its own address and runs: for its owner, who finds it in the app
 *   catalogue and is signed in to it without a new sign-in, and for a visitor, who is not signed in.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import type { Page } from '@playwright/test';
import { api, expect, newOwner, signedIn, test, visitor, WEB } from './kit.js';

/** An app as a person's AI writes one: a counter, and the sign-in library the node serves. */
const TEA = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Tea counter</title>
<script src="/v1/libs/aimeat-auth.js"></script></head><body>
<h1>Tea counter</h1><p id="who">Asking</p><button id="add">Add a cup</button><output id="cups">0</output>
<script>
let cups = 0;
document.getElementById('add').onclick = () => { document.getElementById('cups').textContent = String(++cups); };
(async () => {
  const session = await AIMEAT.auth.login();
  document.getElementById('who').textContent = session ? 'Signed in as ' + session.owner : 'Signed out';
})();
</script></body></html>`;

async function useApp(page: Page, who: string): Promise<void> {
    // An app has an address of its own, away from the node's pages and what they keep in the browser.
    await expect(page).toHaveURL(url => url.hostname.endsWith('.apps.aimeat.localhost'));
    await expect(page.getByRole('heading', { level: 1, name: 'Tea counter' })).toBeVisible();
    await expect(page.getByText(who, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add a cup' }).click();
    await page.getByRole('button', { name: 'Add a cup' }).click();
    await expect(page.getByRole('status')).toHaveText('2');
}

test('a published app runs at its own address, for its signed-in owner and for a visitor', async ({ browser }) => {
    const bob = await newOwner('bob');
    const published = await api('/v1/apps', {
        method: 'POST', token: bob.token,
        body: {
            filename: 'tea.html', content: Buffer.from(TEA).toString('base64'), mime_type: 'text/html',
            name: 'Tea counter', description: 'Counts the cups of tea of a day.', category: 'tools', version: '1.0.0',
        },
    });
    expect(published.status, JSON.stringify(published.body)).toBe(201);
    const address = `${WEB}/v1/apps/${bob.name}/tea.html?mode=inline`;

    const page = await signedIn(browser, bob);
    await page.goto('/v1/appcat');
    await expect(page.getByRole('main').getByRole('button', { name: 'Tea counter' }).first()).toBeVisible();
    await page.goto(address);
    await useApp(page, `Signed in as ${bob.name}`);

    const guest = await visitor(browser);
    await guest.goto(address);
    await useApp(guest, 'Signed out');
});
