/**
 * @file scripts/test-unit-postgres.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Runs every unit file that has a PostgreSQL half (scripts/lib/postgres-unit-files.ts)
 *   against DATABASE_URL, with AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true so a missing URL fails the
 *   run instead of turning it into a SQLite-only pass. CI runs it in the job that has the Postgres
 *   service; `pnpm gate` runs it whenever its Postgres legs run (QA audit P4-02, F7c-02, F24-01).
 *
 *   PG_UNIT_WORKERS files at a time, each on a database of its own copied from the run's template
 *   (scripts/lib/unit-pg-databases.ts), so no file meets the rows of another. DATABASE_URL names the
 *   test database the others are made beside; its account needs CREATEDB.
 * @usage
 *   cd aimeat && node --env-file=.env.test.postgres-kysely --import tsx scripts/test-unit-postgres.ts [file …]
 *   cd aimeat && DATABASE_URL=postgresql://… pnpm test:unit:postgres
 * @version-history
 *   2026-12-25 — A run with no file is refused.
 *   2026-12-23 — Four files at a time, each on its own database; one at a time on one database before.
 *     Files named on the command line run alone.
 *   2026-10-16 — Initial (QA audit P4-02, F7c-02, F24-01).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { postgresUnitFiles } from './lib/postgres-unit-files.js';
import { PG_UNIT_WORKERS, pgUnitEnv, writeUnitFiles } from './lib/ready-pg-unit.js';

const url = process.env.DATABASE_URL;
if (!url) {
    console.error('✖ test-unit-postgres: DATABASE_URL is not set, so there is no PostgreSQL to test against. Run it with --env-file=.env.test.postgres-kysely, or set DATABASE_URL to the Postgres test database.');
    process.exit(1);
}

const named = process.argv.slice(2);
const files = named.length ? named : postgresUnitFiles(process.cwd());
if (!files.length) {
    console.error('✖ test-unit-postgres: no unit file with a PostgreSQL half was found, so nothing would be tested.');
    process.exit(1);
}
console.log(`test-unit-postgres: ${files.length} unit file(s) with a PostgreSQL half, ${PG_UNIT_WORKERS} at a time`);
const r = spawnSync(process.execPath, [join('node_modules', 'vitest', 'vitest.mjs'), 'run', `--maxWorkers=${PG_UNIT_WORKERS}`], {
    stdio: 'inherit',
    env: { ...process.env, ...pgUnitEnv(url), AIMEAT_UNIT_FILES: writeUnitFiles(files) },
});
process.exit(r.status ?? 1);
