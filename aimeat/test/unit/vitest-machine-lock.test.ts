/**
 * @file test/unit/vitest-machine-lock.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which unit runs take the machine lock `vitest` (test/vitest-machine-lock.ts): a few
 *   test files named one by one take none; the whole suite, a folder or name filter, more than five
 *   files and any --changed run take it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/vitest-machine-lock.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { isSmallRun, namedFilters } from '../vitest-machine-lock.js';

describe('which unit runs take the machine lock', () => {
    it('a few files named one by one are a quick look', () => {
        expect(isSmallRun(['run', 'test/unit/a.test.ts'])).toBe(true);
        expect(isSmallRun(['run', 'test/unit/a.test.ts', 'test/unit/b.test.ts', '-t', 'one case'])).toBe(true);
    });

    it('the whole suite, a folder or name filter, many files and --changed take the lock', () => {
        expect(isSmallRun(['run'])).toBe(false);
        expect(isSmallRun(['run', 'test/unit/app-'])).toBe(false);
        expect(isSmallRun(['run', ...Array.from({ length: 6 }, (_, i) => `test/unit/f${i}.test.ts`)])).toBe(false);
        expect(isSmallRun(['run', '--changed', 'origin/main', 'test/unit/a.test.ts'])).toBe(false);
        expect(isSmallRun(['run', '--changed=origin/main'])).toBe(false);
    });

    it('a flag\'s value is not read as a filter', () => {
        expect(namedFilters(['run', '--maxWorkers', '4', '--reporter', 'dot', 'test/unit/a.test.ts'])).toEqual(['test/unit/a.test.ts']);
    });
});
