/**
 * @file scripts/lib/ready-pg-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which unit files with a PostgreSQL half (scripts/lib/postgres-unit-files.ts) a change
 *   reaches, for pnpm ready's stage that runs them against PostgreSQL. Before 2026-12-20 those halves ran
 *   only in CI's guards-postgres job, after the push: a new test that created a fixed account name went
 *   green on SQLite in ready and red on main, where every two-provider file shares one database.
 *
 *   The files are what `vitest list --changed <ref>` names (the change's own test files and every file
 *   whose imports reach a changed file), kept to those with a PostgreSQL half.
 *   The files share one database, and nothing else empties the batch's: the E2E runner does it only when a
 *   PostgreSQL suite runs. emptyPgUnitDatabase gives them the empty database CI's job starts with.
 *   A red run is looked at once more with only the files that were red, the rule of unit-rerun.ts. All of
 *   them ran again before 2026-12-23: 180 files for two that ran past a time limit, and the second pass
 *   met a third time limit in a file that had been green.
 * @structure parseListed · pgUnitFilesReached · emptyPgUnitDatabase · pgUnitArgs · pgUnitRedFiles
 * @usage const files = pgUnitFilesReached(aimeatDir, 'origin/main');
 * @version-history
 *   v1.2.0 — 2026-12-23 — pgUnitArgs and pgUnitRedFiles: the second look runs only the red files.
 *   v1.1.0 — 2026-12-23 — emptyPgUnitDatabase. The batch's database had 2,305 accounts left by earlier
 *     runs, so two tests that send an announcement to every account passed their 20 s limit.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { E2E_DB_PREFIX, emptyDatabase } from './e2e-databases.js';
import { postgresUnitFiles } from './postgres-unit-files.js';
import { failedFiles, MAX_RERUN_FILES } from './unit-rerun.js';
import { pgAccountOf } from './worktree-ports.js';

/** The file paths `vitest list --filesOnly` printed, one a line as `[project] path`. */
export function parseListed(out: string): string[] {
    return out.split(/\r?\n/)
        .map(l => l.trim().replace(/^\[[^\]]+\]\s+/, '').replace(/\\/g, '/'))
        .filter(l => /\.test\.ts$/.test(l));
}

/** Empty the test database this checkout's PostgreSQL env file names, as the E2E runner does before a suite. */
export async function emptyPgUnitDatabase(aimeatDir: string): Promise<void> {
    const own = pgAccountOf(aimeatDir);
    if (!own) throw new Error(`${join(aimeatDir, '.env.test.postgres-kysely')} names no DATABASE_URL`);
    const name = new URL(own.url).pathname.replace(/^\//, '');
    if (!name.startsWith(E2E_DB_PREFIX)) throw new Error(`the PostgreSQL unit stage empties its database first, and ${name} is not a test database (${E2E_DB_PREFIX}…)`);
    await emptyDatabase(own.url);
}

/** The unit files with a PostgreSQL half that the change since `ref` reaches, sorted. */
export function pgUnitFilesReached(aimeatDir: string, ref: string): string[] {
    const pg = new Set(postgresUnitFiles(aimeatDir));
    if (pg.size === 0) return [];
    // vitest's own entry through node: no shell, so no argument is ever concatenated into a command line.
    const out = execFileSync(process.execPath, [join(aimeatDir, 'node_modules', 'vitest', 'vitest.mjs'), 'list', '--changed', ref, '--filesOnly'], {
        cwd: aimeatDir,
        encoding: 'utf8',
        // A listing runs no test, so it takes no machine lock (test/vitest-machine-lock.ts).
        env: { ...process.env, AIMEAT_VITEST_NO_LOCK: '1' },
        maxBuffer: 64 * 1024 * 1024,
    });
    return [...new Set(parseListed(out).filter(f => pg.has(f)))].sort();
}

/** The arguments of one vitest run of `files` on PostgreSQL, one file at a time, with its JSON report at `report`. */
export function pgUnitArgs(files: readonly string[], report: string): string[] {
    return [
        '--env-file=.env.test.postgres-kysely', 'node_modules/vitest/vitest.mjs', 'run', '--no-file-parallelism',
        '--reporter=default', '--reporter=json', `--outputFile.json=${report}`, ...files,
    ];
}

/**
 * The files a red run is looked at again with: those its report names as failed. All of `files` when
 * the report cannot be read or names none (an error outside a test file), and when more failed than a
 * second look takes: that many is the change, and the answer must not come from a part of them.
 */
export function pgUnitRedFiles(report: string, files: readonly string[]): string[] {
    const failed = (failedFiles(report) ?? []).map(f => f.replace(/\\/g, '/'));
    const red = files.filter(f => failed.some(name => name === f || name.endsWith(`/${f}`)));
    return red.length === 0 || red.length > MAX_RERUN_FILES ? [...files] : red;
}
