/**
 * @file vitest.config.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unit test runner's configuration: one project for the unit, integration and
 *   in-source tests, run in parallel, with the browser modules' absolute paths mapped to public/.
 * @version-history
 *   v1.5.0 — 2026-12-23 — Each green file's used functions are recorded (test/vitest-unit-record.ts),
 *     AIMEAT_UNIT_FILES names the files of a run, and AIMEAT_UNIT_PG_FRESH=1 gives each file a
 *     PostgreSQL database of its own (test/vitest-pg-database.ts).
 *   v1.4.0 — 2026-12-23 — A test, a hook and a wait get minutes, not seconds: load on the machine turned
 *     finished work red (test/vitest-time-floor.ts, test/vitest-waits.ts; Jouni, 2026-12-23).
 *   v1.3.0 — 2026-12-23 — No git monitor process for a repository a test makes (GIT_FSMONITOR_OFF).
 *   v1.2.0 — 2026-12-20 — maxWorkers 12 at most (AIMEAT_VITEST_WORKERS), and a run of many files takes
 *     the machine lock `vitest` (test/vitest-machine-lock.ts): several sessions froze the machine.
 *   v1.1.0 — 2026-12-02 — The serial tree-mutating project is gone: no test writes into the tree.
 *   v1.0.0 — Initial (header added 2026-12-02).
 */
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { TEST_LIMIT_MS, timeFloor } from './test/vitest-time-floor.js';

// Frontend modules import each other by ABSOLUTE path ('/views/…', '/js/…', '/components/…',
// '/lib/…') because the browser resolves them against the site root. Node resolves them against the
// filesystem root and fails, so unit tests that execute a frontend module (e.g. consent-vocab.js, or
// the surface block map, which loads a component per block) need these prefixes mapped back to
// public/. Server code never uses these prefixes, so nothing else is affected.
const publicDir = fileURLToPath(new URL('./public', import.meta.url));

/**
 * NO TEST WRITES INTO THE WORKING TREE. A file written there for a moment is read by every test and
 * check running beside it: `check-ai-disclosure.test.ts` once broke `locales/fi.json` to prove its
 * gate, `ai-label-sdk-strings.test.ts` read the emptied bundle, and both ran in a serial project of
 * their own; `check:locales`, outside vitest, still read the placeholder (2026-12-02). A test that
 * needs a broken file hands the code its text (that test's overlay) or writes under tmpdir().
 */
/**
 * With core.fsmonitor=true in the user's git config, git starts a monitor process for every repository
 * a test makes and never ends it: a machine held 220 of them (10 GB of commit) on 2026-12-22. The three
 * variables turn it off for every git a test starts, and leave the user's own config as it is.
 */
const GIT_FSMONITOR_OFF = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: 'false' };

/**
 * The test files. A run of a chosen set (pnpm ready, pnpm test:changed) names them in a JSON file: hundreds
 * of paths do not fit a Windows command line.
 */
const UNIT_FILES: string[] = process.env.AIMEAT_UNIT_FILES
    ? JSON.parse(readFileSync(process.env.AIMEAT_UNIT_FILES, 'utf8')) as string[]
    : ['test/unit/**/*.test.ts', 'test/integration/**/*.test.ts', 'src/**/__tests__/**/*.test.ts'];

export default defineConfig({
    // Vite treats ./public as a copy-as-is asset directory and refuses to IMPORT modules from it.
    // These are tests, nothing is served or built, and the frontend modules under public/ are
    // exactly what some unit tests execute — so the special treatment is turned off.
    publicDir: false,
    resolve: {
        alias: {
            '/views': `${publicDir}/views`,
            '/js': `${publicDir}/js`,
            '/components': `${publicDir}/components`,
            '/lib': `${publicDir}/lib`,
            // The browser gets these from the importmap in spa.html, which points at the
            // vendored copies under public/lib. They are not npm dependencies, so a test that
            // loads a view has to be told where they live.
            'preact/hooks': `${publicDir}/lib/preact-hooks.mjs`,
            preact: `${publicDir}/lib/preact.mjs`,
            htm: `${publicDir}/lib/htm.mjs`,
        },
    },
    test: {
        // vitest's default is one worker per core but one, 31 processes on a 32-core machine for one
        // run. Several sessions at once took that past 40 node processes and froze the machine
        // (2026-12-20). 12 ran the 132 app unit files as fast as 31 (23 s both, 8 took 29 s), so the
        // default is 12 at most; AIMEAT_VITEST_WORKERS sets another number, --maxWorkers one run's.
        maxWorkers: Number(process.env.AIMEAT_VITEST_WORKERS) || Math.max(2, Math.min(12, Math.floor(cpus().length * 0.375))),
        // vitest's default also reruns every file when package.json changes, so `pnpm gate` after a
        // one-line script change ran all 1 391 files for twenty minutes (2026-11-14). package.json is
        // left out here; the gate runs the whole suite itself when the manifest changed beyond
        // `scripts` (scripts/lib/package-manifest-change.ts), and CI runs it on every push.
        forceRerunTriggers: ['**/vitest.config.*/**', '**/vite.config.*/**'],
        coverage: {
            provider: 'v8',
            include: ['src/**/*.ts'],
            exclude: ['src/**/__tests__/**', 'src/cli/**'],
            reporter: ['text', 'text-summary', 'lcov'],
            reportsDirectory: './coverage',
        },
        projects: [
            {
                // Projects do not inherit the root-level vite options, so the public-dir opt-out
                // and the absolute-path aliases are repeated here.
                publicDir: false,
                plugins: [timeFloor()],
                resolve: {
                    alias: {
                        '/views': `${publicDir}/views`,
                        '/js': `${publicDir}/js`,
                        '/components': `${publicDir}/components`,
                        '/lib': `${publicDir}/lib`,
                        // The browser gets these from the importmap in spa.html, which points at the
                        // vendored copies under public/lib. They are not npm dependencies, so a test that
                        // loads a view has to be told where they live.
                        'preact/hooks': `${publicDir}/lib/preact-hooks.mjs`,
                        preact: `${publicDir}/lib/preact.mjs`,
                        htm: `${publicDir}/lib/htm.mjs`,
                    },
                },
                test: {
                    name: 'unit',
                    environment: 'node',
                    // A run of many files takes the machine lock `vitest`, so two sessions' large runs
                    // take turns; a run naming a few files does not (test/vitest-machine-lock.ts).
                    // The two others record what each green file used (scripts/lib/unit-green.ts) and make the
                    // PostgreSQL template a run with AIMEAT_UNIT_PG_FRESH=1 copies for each file.
                    globalSetup: ['./test/vitest-machine-lock.ts', './test/vitest-unit-record-global.ts', './test/vitest-pg-database-global.ts'],
                    // Only a test that hangs reaches the limit. vitest's default is 5 s, and 20 s stood here
                    // until 2026-12-23: beside other sessions' runs a test that takes a second alone took
                    // longer than that. A shorter number at a test or a hook is raised to this one.
                    testTimeout: TEST_LIMIT_MS,
                    hookTimeout: TEST_LIMIT_MS,
                    // The record is first: it sees all that runs after it, and its afterAll is the last.
                    setupFiles: ['./test/vitest-unit-record.ts', './test/vitest-pg-database.ts', './test/vitest-waits.ts'],
                    sequence: { setupFiles: 'list' },
                    include: UNIT_FILES,
                    // The connector's record of trusted commands lives in the user's home
                    // (cli/connect/command-trust.ts); a unit run keeps its own, in the temp folder.
                    env: { ...GIT_FSMONITOR_OFF, AIMEAT_COMMAND_TRUST_FILE: join(tmpdir(), `aimeat-unit-trusted-commands-${process.pid}.json`) },
                },
            },
        ],
    },
});
