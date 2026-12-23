/**
 * @file test/vitest-machine-lock.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description vitest's global setup: a run of many unit files takes the machine lock `vitest`, so two
 *   sessions' runs of the whole suite or of `--changed` take turns instead of starting 2 x 12 worker
 *   processes beside the E2E nodes. On 2026-12-20 several sessions at once left more than 40 node
 *   processes and a frozen machine, and tests that pass alone went red under that load.
 *
 *   A run that names a few files (up to SMALL_RUN) takes no lock: it is a quick look at one area and
 *   costs little. CI and AIMEAT_VITEST_NO_LOCK=1 skip the lock too. The lock is released when the run
 *   ends; one whose process dies is passed over by the next (scripts/lib/machine-lock.ts).
 * @structure SMALL_RUN · namedFilters · isSmallRun · isSmallList · default setup()
 * @usage vitest.config.ts: test.globalSetup: ['./test/vitest-machine-lock.ts', …]
 * @version-history
 *   v1.1.0 — 2026-12-23 — A run whose files come from a short list (AIMEAT_UNIT_FILES) takes no lock.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { readFileSync } from 'node:fs';
import { acquireMachineLock, releaseMachineLock } from '../scripts/lib/machine-lock.js';

/** A run naming at most this many test files is a quick look and takes no lock. */
const SMALL_RUN = 5;

/** The test files and folders the command line names, as vitest reads its filters. */
export function namedFilters(argv: string[]): string[] {
    const out: string[] = [];
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i]!;
        if (a.startsWith('-')) {
            // A flag that takes a value in the next word: that word is no filter.
            if (!a.includes('=') && ['--changed', '-t', '--testNamePattern', '--maxWorkers', '--project', '--reporter', '--config', '-c'].includes(a)) i++;
            continue;
        }
        if (/vitest(\.mjs|\.js)?$/.test(a) || a === 'run' || a.endsWith('node') || a.endsWith('node.exe')) continue;
        out.push(a);
    }
    return out;
}

/** Whether a run with these arguments is a quick look: a few test files named one by one, no --changed. */
export function isSmallRun(argv: string[]): boolean {
    const filters = namedFilters(argv);
    const files = filters.filter(f => /\.test\.(ts|mts|js)$/.test(f));
    return files.length > 0 && files.length === filters.length && files.length <= SMALL_RUN && !argv.some(a => a.startsWith('--changed'));
}

/** Whether the run's files come from a list (AIMEAT_UNIT_FILES, vitest.config.ts) of at most SMALL_RUN. */
export function isSmallList(listFile: string | undefined): boolean {
    return !!listFile && (JSON.parse(readFileSync(listFile, 'utf8')) as string[]).length <= SMALL_RUN;
}

export default async function setup(): Promise<(() => void) | undefined> {
    if (process.env.CI || process.env.AIMEAT_VITEST_NO_LOCK === '1') return undefined;
    if (isSmallRun(process.argv.slice(2)) || isSmallList(process.env.AIMEAT_UNIT_FILES)) return undefined;
    const held = await acquireMachineLock('vitest', { session: process.env.AIMEAT_SESSION || '(no session)', worktree: process.cwd() }, {
        onWait: h => console.log(`[vitest] waiting: ${h ? `${h.session} runs unit tests in ${h.worktree} (since ${h.at})` : 'another run holds it'}; one large unit run at a time on this machine`),
    });
    return () => releaseMachineLock(held);
}
