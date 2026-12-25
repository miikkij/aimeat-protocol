/**
 * @file scripts/lib/vitest-report.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The failed files a vitest JSON report names. `pnpm test:changed` keeps them, so the next
 *   run takes only what was red (scripts/lib/red-left.ts).
 * @structure failedFiles(reportPath)
 * @usage
 *   const red = failedFiles(report);   // null: the report cannot be read
 * @version-history
 *   v2.0.0 — 2026-12-25 — Was unit-rerun.ts. Its second run of the failed files alone went with the
 *     removed batch of pnpm ready, its only user.
 *   v1.0.0 — 2026-11-23 — Initial.
 */
import { readFileSync } from 'node:fs';

/** The failed files a vitest JSON report names; null when the report cannot be read. */
export function failedFiles(reportPath: string): string[] | null {
    try {
        const body = JSON.parse(readFileSync(reportPath, 'utf8')) as { testResults?: Array<{ name: string; status: string }> };
        return (body.testResults ?? []).filter(r => r.status === 'failed').map(r => r.name);
    } catch {
        return null;
    }
}
