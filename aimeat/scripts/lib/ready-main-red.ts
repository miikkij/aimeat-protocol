/**
 * @file scripts/lib/ready-main-red.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a red test in a `pnpm ready` run was red on main already. A test main itself
 *   fails says nothing about the commits being tested, so it stops nobody's work (Jouni, 2026-12-25:
 *   a finished change was refused over two board tests main had been failing for hours).
 *
 *   The same red files run once more on main, and the lines of the failed tests are compared. Every
 *   test that failed with the change must fail on main too; one that main passes belongs to the
 *   change, and the run refuses as before. What cannot be compared refuses too: a suite that ended
 *   with no failed test to name (a crash, a node that did not start), or one with more failures than
 *   its report lists.
 * @structure RedTests · MAIN_LOOK · comparable() · nothingNew() · comparedWithMain() · suiteReds() · unitReds()
 * @usage const main = await comparedWithMain(suiteReds(here), redNow); if (main?.same) note('[main-red] …');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { readFileSync } from 'node:fs';
import type { RunSuite } from './e2e-run-results.js';

/** The failed tests of each red file: how many, and the names the report gives. */
export type RedTests = Map<string, { failed: number; tests: string[] }>;

/** More red files than this is not looked up on main: the second run would cost more than it saves. */
export const MAIN_LOOK = 5;

/**
 * A failure line without what differs from run to run: a word with a digit in it (an id, a port, a
 * time) counts as any other such word, and the end, where the report cuts a long line, is left out.
 */
export const comparable = (line: string): string => line.replace(/[\w-]*\d[\w-]*/g, '#').slice(0, 120).trim();

/** True when main fails every test that is red here. */
export function nothingNew(here: RedTests, onMain: RedTests): boolean {
    if (here.size === 0) return false;
    for (const [file, red] of here) {
        const main = onMain.get(file);
        if (!main || red.failed === 0 || red.tests.length < red.failed || red.failed > main.failed) return false;
        const known = new Set(main.tests.map(comparable));
        if (red.tests.some(t => !known.has(comparable(t)))) return false;
    }
    return true;
}

/**
 * What the batch asks with main checked out (StageResult.onMain): `redNow` runs the red files on the
 * commit checked out. Null when main could not be read.
 */
export async function comparedWithMain(here: RedTests, redNow: () => Promise<RedTests>): Promise<{ same: boolean; beyond: () => Promise<boolean> } | null> {
    let main: RedTests;
    try { main = await redNow(); } catch { return null; } // the run on main left no result to compare
    return {
        same: nothingNew(here, main),
        // A commit whose own run left no result is red for a reason main did not show.
        beyond: async () => { try { const now = await redNow(); return now.size > 0 && !nothingNew(now, main); } catch { return true; } },
    };
}

/** The red suites of an E2E run's results. */
export function suiteReds(suites: Pick<RunSuite, 'name' | 'failed' | 'failures' | 'red'>[]): RedTests {
    return new Map(suites.filter(s => s.red).map(s => [s.name, { failed: s.failed, tests: s.failures ?? [] }]));
}

/** The red files of a vitest JSON report, named from the package folder; empty when it cannot be read. */
export function unitReds(reportPath: string): RedTests {
    const out: RedTests = new Map();
    let body: { testResults?: Array<{ name: string; status: string; assertionResults?: Array<{ status: string; fullName: string }> }> };
    try { body = JSON.parse(readFileSync(reportPath, 'utf8')) as typeof body; } catch { return out; } // no report: nothing to compare, so the run refuses
    for (const file of body.testResults ?? []) {
        if (file.status !== 'failed') continue;
        const tests = (file.assertionResults ?? []).filter(a => a.status === 'failed').map(a => a.fullName);
        out.set(file.name.replace(/\\/g, '/').replace(/^.*?\/aimeat\//, ''), { failed: tests.length, tests });
    }
    return out;
}
