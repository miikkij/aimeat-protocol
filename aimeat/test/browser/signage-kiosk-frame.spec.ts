/**
 * @file test/browser/signage-kiosk-frame.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the Signage Kiosk puts the HTML of a view. Plain markup stands in the page. A view
 *   with anything else in it is shown whole in a closed frame: its scripts run there, and read neither the
 *   page's storage nor the page. The rotation goes on over a framed view. The kiosk is the copy that the
 *   digital-signage package installs, the document comes from a route handler, and time runs on
 *   Playwright's clock.
 * @version-history
 *   v1.0.0 - 2026-12-26 - Initial.
 */
import { expect, test, type Page } from '@playwright/test';
import { digitalSignagePackage } from '../../src/data/digital-signage-package.js';

const ORIGIN = 'http://kiosk.test';
const KIOSK_HTML = digitalSignagePackage().components.find(c => c.id === 'app-kiosk')!.content as string;

interface View { type: 'html' | 'url'; content: string }

async function openKiosk(page: Page, views: View[]): Promise<void> {
    await page.clock.install({ time: new Date('2026-09-14T12:00:00Z') });
    // The value stands for a sign-in that the page keeps. The script runs in each frame too, and a closed
    // frame has no storage to write it to.
    await page.addInitScript(`try { localStorage.setItem('kept', 'page-only'); } catch { /* a closed frame */ }`);
    await page.route(`${ORIGIN}/**`, async route => {
        if (new URL(route.request().url()).pathname.includes('/workspace/public/document')) {
            const markdown = '```json\n' + JSON.stringify({ config: { rotationIntervalSec: 10 }, views }) + '\n```';
            await route.fulfill({ json: { data: { document: { markdown } } } });
        } else {
            await route.fulfill({ contentType: 'text/html', body: KIOSK_HTML });
        }
    });
    await page.goto(`${ORIGIN}/?org=o&ws=w&screen=s`);
    await expect(page.locator('.view.on')).toHaveCount(1);
}

// Writes into #said what the code of a view can read where it runs. No double quote: it stands in attributes too.
const PROBE = `var out = [];`
    + `try { out.push('storage ' + localStorage.getItem('kept')); } catch (e) { out.push('storage closed'); }`
    + `try { out.push('page ' + parent.document.getElementById('stage').id); } catch (e) { out.push('page closed'); }`
    + `document.getElementById('said').textContent = out.join(', ');`;

const SAID = '<p id="said">nothing ran</p>';

const FRAMED: { what: string; content: string }[] = [
    { what: 'an event handler attribute', content: `${SAID}<img src="data:image/gif;base64,AA" alt="" onerror="${PROBE}">` },
    { what: 'a script', content: `${SAID}<script>${PROBE}</script>` },
    { what: 'an svg', content: `${SAID}<svg width="10" height="10" onload="${PROBE}"><rect width="10" height="10"/></svg>` },
];

for (const { what, content } of FRAMED) {
    test(`a view with ${what} is shown in a closed frame that reads nothing of the page`, async ({ page }) => {
        await openKiosk(page, [{ type: 'html', content }]);
        await expect(page.locator('.view iframe')).toHaveCount(1);
        await expect(page.locator('.view #said')).toHaveCount(0);
        await expect(page.frameLocator('.view iframe').locator('#said')).toHaveText('storage closed, page closed');
    });
}

test('a view of plain markup stands in the page itself', async ({ page }) => {
    await openKiosk(page, [{ type: 'html', content: '<h1 class="big" style="color: rgb(1, 2, 3)">Open today</h1><p>From 9 to 17</p>' }]);
    await expect(page.locator('.view.on h1')).toHaveText('Open today');
    await expect(page.locator('.view.on h1')).toHaveCSS('color', 'rgb(1, 2, 3)');
    await expect(page.locator('.view iframe')).toHaveCount(0);
});

test('a page view whose address is a script shows nothing', async ({ page }) => {
    await openKiosk(page, [{ type: 'url', content: 'javascript:document.title' }]);
    await expect(page.locator('.view iframe')).toHaveCount(0);
});

test('a framed view takes its turn in the rotation and keeps running', async ({ page }) => {
    await openKiosk(page, [
        { type: 'html', content: '<p>First</p>' },
        { type: 'html', content: `${SAID}<script>${PROBE}</script>` },
        { type: 'html', content: '<p>Third</p>' },
    ]);
    await expect(page.locator('.view.on')).toHaveText('First');
    await page.clock.runFor(10_000);
    await expect(page.locator('.view.on iframe')).toHaveCount(1);
    await expect(page.frameLocator('.view.on iframe').locator('#said')).toHaveText('storage closed, page closed');
    await page.clock.runFor(10_000);
    await expect(page.locator('.view.on')).toHaveText('Third');
});
