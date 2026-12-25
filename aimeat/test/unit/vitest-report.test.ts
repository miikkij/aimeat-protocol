/**
 * @file test/unit/vitest-report.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `pnpm test:changed` reads from vitest's JSON report (scripts/lib/vitest-report.ts):
 *   the failed files alone, and null, not an empty list, for a report that cannot be read, because an
 *   empty list would say that nothing was red.
 * @version-history
 *   v2.0.0 — 2026-12-25 — Was unit-rerun.test.ts; the second run it held is gone.
 *   v1.0.0 — 2026-11-23 — Initial.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { failedFiles } from '../../scripts/lib/vitest-report.js';

const dir = mkdtempSync(join(tmpdir(), 'aimeat-vitest-report-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const report = (name: string, body: string): string => {
    const path = join(dir, name);
    writeFileSync(path, body);
    return path;
};

describe('the failed files of a vitest report', () => {
    it('are the files with status failed, and no other', () => {
        const testResults = [{ name: 'C:\\r\\a.test.ts', status: 'passed' }, { name: 'C:\\r\\b.test.ts', status: 'failed' }];
        expect(failedFiles(report('mixed.json', JSON.stringify({ testResults })))).toEqual(['C:\\r\\b.test.ts']);
        expect(failedFiles(report('green.json', JSON.stringify({ testResults: testResults.slice(0, 1) })))).toEqual([]);
    });

    it('are null when the report is missing or cut short', () => {
        expect(failedFiles(join(dir, 'none.json'))).toBeNull();
        expect(failedFiles(report('cut.json', '{"testResults":[{"name":'))).toBeNull();
    });
});
