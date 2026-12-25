/**
 * @file test/browser/playwright.config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Playwright's settings for the browser paths. test/run-browser-paths.ts starts the node and
 *   passes the addresses in; run it through `pnpm test:browser`, never with Playwright directly.
 *
 *   A path has no second try: a path that fails now and then is a defect of the path or of the page, and a
 *   retry would hide which. A failure keeps a screenshot and a trace in test-results/browser/.
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { defineConfig } from '@playwright/test';

const web = process.env.BROWSER_WEB;
if (!web) throw new Error('BROWSER_WEB is not set. Run the browser paths with `pnpm test:browser`.');

export default defineConfig({
    testDir: '.',
    outputDir: process.env.BROWSER_OUT,
    reporter: [['list'], ['json', { outputFile: process.env.BROWSER_REPORT }]],
    // Every path makes its own accounts, so the paths share nothing and run side by side.
    fullyParallel: true,
    workers: 3,
    retries: 0,
    forbidOnly: true,
    timeout: 90_000,
    expect: { timeout: 20_000 },
    use: {
        browserName: 'chromium',
        baseURL: web,
        locale: 'en-US',
        actionTimeout: 20_000,
        navigationTimeout: 30_000,
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure',
    },
});
