/**
 * @file test/unit/vitest-timeout.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The time limits of the unit tests end a test that hangs and never one that is slow. The
 *   unit files run in parallel beside other sessions' suites, and tests that take a second alone crossed
 *   5 s there, and later 20 s and 120 s. A project does not inherit the root's test options, so each one
 *   is read here, and the last three tests run under the config: their own short limits are raised.
 * @usage cd aimeat && pnpm exec vitest run test/unit/vitest-timeout.test.ts
 * @version-history
 *   v2.0.0 -- 2026-12-23 -- A limit of minutes for tests, hooks and waits, whatever a test sets itself
 *     (Jouni, 2026-12-23).
 *   v1.1.0 -- 2026-12-02 -- One project: the serial tree-mutating project is gone, because no test
 *     writes into the tree any more.
 *   v1.0.0 -- 2026-11-21 -- Initial.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import config from '../../vitest.config.js';
import { TEST_LIMIT_MS, raiseLimits } from '../vitest-time-floor.js';

type Project = { test?: { name?: string; testTimeout?: number; hookTimeout?: number } };
const later = (ms: number) => new Promise(r => setTimeout(r, ms));

describe('vitest.config.ts test timeout', () => {
    const projects = ((config as { test?: { projects?: Project[] } }).test?.projects ?? []);

    it('names every project, so one added later is read too', () => {
        expect(projects.map(p => p.test?.name)).toEqual(['unit']);
    });

    it.each(['unit'])('%s waits several minutes for a test and a hook, and still has a limit', (name) => {
        const test = projects.find(p => p.test?.name === name)?.test;
        for (const limit of [test?.testTimeout, test?.hookTimeout]) {
            expect(limit).toBeGreaterThanOrEqual(5 * 60_000);
            expect(limit).toBeLessThanOrEqual(60 * 60_000);
        }
    });
});

describe('a limit a test sets itself', () => {
    const up = (n: string) => `Math.max(${n}, ${TEST_LIMIT_MS})`;

    it.each([
        ["it('a', async () => {}, 30_000);", `it('a', async () => {}, ${up('30_000')});`],
        ["it.skipIf(x).each([[1, 2]])('a', (a, b) => {}, MS);", `it.skipIf(x).each([[1, 2]])('a', (a, b) => {}, ${up('MS')});`],
        ["it('a', { timeout: 5000 }, () => {});", `it('a', { timeout: ${up('5000')} }, () => {});`],
        ['beforeAll(async () => {}, 30_000);', `beforeAll(async () => {}, ${up('30_000')});`],
        ['vi.setConfig({ testTimeout: 20_000 });', `vi.setConfig({ testTimeout: ${up('20_000')} });`],
    ])('is raised: %s', (code, raised) => {
        expect(raiseLimits(code)).toBe(raised);
    });

    it.each([
        "it('a', () => {});",
        "it('a', () => { setTimeout(() => {}, 30); call({ timeout: 5 }); }, 0);",
        "each('a', () => {}, 30);",
    ])('other numbers stay: %s', (code) => {
        expect(raiseLimits(code)).toBe(code);
    });
});

describe('under this config', () => {
    let ready = false;
    beforeAll(async () => { await later(60); ready = true; }, 20);

    it('a hook and a test run past their own short limits', async () => {
        expect(ready).toBe(true);
        await later(60);
    }, 20);

    it('a wait goes on past the limit it names', async () => {
        const start = Date.now();
        await vi.waitFor(() => expect(Date.now() - start).toBeGreaterThan(200), { timeout: 20 });
        const again = Date.now();
        await expect.poll(() => Date.now() - again > 200, { timeout: 20 }).toBe(true);
    });
});
