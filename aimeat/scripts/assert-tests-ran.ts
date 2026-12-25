/**
 * @file scripts/assert-tests-ran.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Fails a workflow step whose tests were skipped. A test run that skips every case exits 0,
 *   so its job is green and says nothing about what it did not test: the nightly stripe-testmode job
 *   was green every night while the repository had no Stripe test key and nothing ran.
 *
 *   It reads the results file of a finished run, either vitest's JSON report
 *   (`--reporter=json --outputFile=<file>`) or the E2E runner's (`--results-out=<file>`), and exits 1
 *   when no test passed or any was skipped. A failed test is the run's own exit code to report.
 * @structure readCounts() · problemWith() · main
 * @usage tsx scripts/assert-tests-ran.ts <results.json>...
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial, for the nightly stripe-testmode job.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Counts { passed: number; skipped: number }

/** The passed and skipped tests of a vitest or an E2E results file; throws on any other shape. */
export function readCounts(text: string): Counts {
    const r = JSON.parse(text) as {
        numPassedTests?: unknown; numPendingTests?: unknown; numTodoTests?: unknown;
        suites?: { passed: number; skipped: number }[];
    };
    if (typeof r.numPassedTests === 'number' && typeof r.numPendingTests === 'number') {
        return { passed: r.numPassedTests, skipped: r.numPendingTests + (typeof r.numTodoTests === 'number' ? r.numTodoTests : 0) };
    }
    if (Array.isArray(r.suites)) {
        return { passed: r.suites.reduce((n, s) => n + s.passed, 0), skipped: r.suites.reduce((n, s) => n + s.skipped, 0) };
    }
    throw new Error('neither a vitest JSON report nor an E2E results file');
}

/** What is wrong with the run, or null when tests passed and none was skipped. */
export function problemWith(c: Counts): string | null {
    if (c.passed === 0) return `no test passed (${c.skipped} skipped), so nothing was tested`;
    if (c.skipped > 0) return `${c.skipped} test(s) were skipped beside ${c.passed} passed`;
    return null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const files = process.argv.slice(2);
    if (!files.length) {
        console.error('usage: tsx scripts/assert-tests-ran.ts <results.json>...');
        process.exit(2);
    }
    let red = false;
    for (const file of files) {
        let problem: string | null;
        let counts: Counts | null = null;
        try {
            counts = readCounts(readFileSync(file, 'utf8'));
            problem = problemWith(counts);
        } catch (e) {
            problem = `the results could not be read: ${(e as Error).message.split('\n')[0]}`;
        }
        if (problem) {
            red = true;
            console.log(process.env.GITHUB_ACTIONS === 'true' ? `::error title=Tests that did not run::${file}: ${problem}` : `✖ ${file}: ${problem}`);
        } else {
            console.log(`✓ ${file}: ${counts!.passed} test(s) passed, none skipped`);
        }
    }
    process.exit(red ? 1 : 0);
}
