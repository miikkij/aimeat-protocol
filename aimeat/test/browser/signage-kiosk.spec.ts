/**
 * @file test/browser/signage-kiosk.spec.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Signage Kiosk reads its screen document again every 30 s. That read leaves the rotation
 *   alone when nothing changed, so every view gets its turn, and it draws the screen again when the
 *   document changed or a view's own hours began. The kiosk is the copy the digital-signage package
 *   installs; the document comes from a route handler and time runs on Playwright's clock, so the check
 *   needs no account and no real waiting.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved from test/playwright/signage-kiosk-rotation.spec.ts; the wait of 5 ms after
 *     each second is a wait until the kiosk's own read has its answer.
 */
import { expect, test, type Page } from '@playwright/test';
import { digitalSignagePackage } from '../../src/data/digital-signage-package.js';

const ORIGIN = 'http://kiosk.test';
const KIOSK_HTML = digitalSignagePackage().components.find(c => c.id === 'app-kiosk')!.content as string;

interface View { type: 'html'; content: string; activeFrom?: string }

const htmlView = (n: number, extra: Partial<View> = {}): View => ({ type: 'html', content: `<div data-view="${n}">View ${n}</div>`, ...extra });

/** Serve the kiosk page and a screen document whose payload `screen()` returns at request time. */
async function openKiosk(page: Page, screen: () => object): Promise<void> {
    await page.clock.install({ time: new Date('2026-09-14T12:00:00Z') });
    // How many of the page's reads wait for their answer: watch() goes on when it is none.
    await page.addInitScript(`{ const read = fetch; openReads = 0;
        fetch = (...a) => { openReads++; return read(...a).finally(() => { openReads--; }); }; }`);
    await page.route(`${ORIGIN}/**`, async route => {
        if (new URL(route.request().url()).pathname.includes('/workspace/public/document')) {
            const markdown = '```json\n' + JSON.stringify(screen()) + '\n```';
            await route.fulfill({ json: { data: { document: { markdown } } } });
        } else {
            await route.fulfill({ contentType: 'text/html', body: KIOSK_HTML });
        }
    });
    await page.goto(`${ORIGIN}/?org=o&ws=w&screen=s`);
    await expect(page.locator('.view.on')).toHaveCount(1);
}

/** Move the clock one second at a time and collect which views were on the screen. */
async function watch(page: Page, seconds: number): Promise<Set<string>> {
    const seen = new Set<string>();
    for (let s = 0; s < seconds; s++) {
        const on = await page.locator('.view.on [data-view]').getAttribute('data-view');
        if (on) seen.add(on);
        await page.clock.runFor(1000);
        await expect.poll(() => page.evaluate('openReads')).toBe(0);
    }
    return seen;
}

test('every view gets its turn although the kiosk reads its screen (30 s) more often than a round takes (60 s)', async ({ page }) => {
    const payload = { config: { rotationIntervalSec: 10 }, views: [1, 2, 3, 4, 5, 6].map(n => htmlView(n)) };
    await openKiosk(page, () => payload);
    expect([...await watch(page, 90)].sort()).toEqual(['1', '2', '3', '4', '5', '6']);
});

test('a changed screen document reaches the screen at the next read', async ({ page }) => {
    let payload = { config: { rotationIntervalSec: 10 }, views: [htmlView(1), htmlView(2)] };
    await openKiosk(page, () => payload);
    await expect(page.locator('[data-view="3"]')).toHaveCount(0);
    payload = { config: { rotationIntervalSec: 10 }, views: [htmlView(1), htmlView(2), htmlView(3)] };
    await page.clock.runFor(31_000);
    await expect(page.locator('[data-view="3"]')).toHaveCount(1);
});

test('a view whose hours begin appears at the next read without a change in the document', async ({ page }) => {
    const payload = {
        config: { rotationIntervalSec: 10 },
        views: [htmlView(1), htmlView(2, { activeFrom: '2026-09-14T12:00:40Z' })],
    };
    await openKiosk(page, () => payload);
    await expect(page.locator('[data-view="2"]')).toHaveCount(0);
    await page.clock.runFor(61_000);
    await expect(page.locator('[data-view="2"]')).toHaveCount(1);
});
