/**
 * @file scripts/lib/ready-pg-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which unit files a change reaches, and how a chosen set of them is run, with and without
 *   PostgreSQL. Used by pnpm ready's two unit stages (scripts/lib/ready-train.ts), pnpm test:changed and
 *   pnpm test:unit:postgres.
 *
 *   The files are what `vitest list --changed <ref>` names: the change's own test files and every file
 *   whose imports reach a changed file. The PostgreSQL stage keeps those with a PostgreSQL half
 *   (scripts/lib/postgres-unit-files.ts). Before 2026-12-20 those halves ran only in CI, after the
 *   push: a new test that created a fixed account name went green on SQLite in ready and red on main.
 *   scripts/lib/unit-green.ts then takes away the files that are green on the same code already.
 * @structure PG_UNIT_WORKERS · parseListed · unitFilesReached · writeUnitFiles · pgUnitEnv
 * @usage
 *   const files = unitFilesReached(aimeatDir, 'origin/main');
 *   spawnSync(node, [vitest, 'run'], { env: { ...process.env, AIMEAT_UNIT_FILES: writeUnitFiles(files) } });
 * @version-history
 *   v2.0.0 — 2026-12-23 — unitFilesReached lists for both unit stages; writeUnitFiles and pgUnitEnv. Each
 *     file has a database of its own (scripts/lib/unit-pg-databases.ts), so nothing is emptied first.
 *     Which files a second look runs is unit-rerun.ts's answer, for both stages.
 *   v1.2.0 — 2026-12-23 — pgUnitArgs and pgUnitRedFiles: the second look runs only the red files.
 *   v1.1.0 — 2026-12-23 — emptyPgUnitDatabase. The batch's database had 2,305 accounts left by earlier
 *     runs, so two tests that send an announcement to every account passed their 20 s limit.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Unit files with a PostgreSQL half that run at once, each on its own database (Jouni, 2026-12-23). */
export const PG_UNIT_WORKERS = 4;

/** The file paths `vitest list --filesOnly` printed, one a line as `[project] path`. */
export function parseListed(out: string): string[] {
    return out.split(/\r?\n/)
        .map(l => l.trim().replace(/^\[[^\]]+\]\s+/, '').replace(/\\/g, '/'))
        .filter(l => /\.test\.ts$/.test(l));
}

/** The unit files the change since `ref` reaches, uncommitted changes included, sorted. */
export function unitFilesReached(aimeatDir: string, ref: string): string[] {
    // vitest's own entry through node: no shell, so no argument is ever concatenated into a command line.
    const out = execFileSync(process.execPath, [join(aimeatDir, 'node_modules', 'vitest', 'vitest.mjs'), 'list', '--changed', ref, '--filesOnly'], {
        cwd: aimeatDir,
        encoding: 'utf8',
        // A listing runs no test, so it takes no machine lock (test/vitest-machine-lock.ts).
        env: { ...process.env, AIMEAT_VITEST_NO_LOCK: '1' },
        maxBuffer: 64 * 1024 * 1024,
    });
    return [...new Set(parseListed(out))].sort();
}

/** Write the files of a run where vitest.config.ts reads them (AIMEAT_UNIT_FILES); the path. */
export function writeUnitFiles(files: string[]): string {
    const file = join(mkdtempSync(join(tmpdir(), 'aimeat-unit-files-')), 'files.json');
    writeFileSync(file, JSON.stringify(files));
    return file;
}

/** The environment of a run on PostgreSQL: a missing or dead server fails it, and each file has its own database. */
export const pgUnitEnv = (url: string): Record<string, string> =>
    ({ DATABASE_URL: url, AIMEAT_CONFORMANCE_REQUIRE_POSTGRES: 'true', AIMEAT_UNIT_PG_FRESH: '1' });
