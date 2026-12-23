/**
 * @file scripts/lib/unit-pg-databases.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PostgreSQL databases of a unit run: one template with the schema in it, and a copy of
 *   it for each test file. The files shared one database until 2026-12-23 and so ran one at a time,
 *   ten minutes for 180 files, and a file could fail on the rows another had left.
 *
 *   NAMES. `<base>_o_t_<run>` is the template and `<base>_o_<run>_<file>` a file's own, with six hex
 *   digits each. Both match what scripts/lib/e2e-databases.ts reads as made beside a worktree's database, so
 *   what a killed run leaves goes at the end of the worktree's next E2E run on PostgreSQL
 *   (runDatabasesOf), or with `pnpm test:db:prune` when the worktree is gone. The base is cut
 *   to BASE_MAX, which leaves room inside PostgreSQL's 63 characters for a database a test makes beside
 *   its own (test/unit/boot-lock-pg.test.ts adds `_bootlock`).
 *
 *   A FILE'S DATABASE GOES WHEN THE FILE ENDS, if nothing is connected to it any more. The rest go when
 *   the run ends.
 * @structure makeTemplate() · createFileDatabase() · dropFileDatabase() · dropRunDatabases()
 * @usage test/vitest-pg-database-global.ts and test/vitest-pg-database.ts, for AIMEAT_UNIT_PG_FRESH=1
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-pnpm-ready-fewer-test-nodes-at-once-and-after-a-red-only-wha).
 */
import { randomBytes } from 'node:crypto';
import type { Client } from 'pg';
import { adminUrlOf, dropDatabases, E2E_DB_PREFIX, listE2eDatabases } from './e2e-databases.js';

const BASE_MAX = 38;
/** The template has a connection still closing, or is being copied by a statement that locks it. */
const IN_USE = '55006';

const nameOf = (url: string): string => new URL(url).pathname.replace(/^\//, '');
const withName = (url: string, name: string): string => { const u = new URL(url); u.pathname = `/${name}`; return u.toString(); };
const quoted = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** The database of one test file, from its run's template name and the file's six digits. */
export function fileDatabaseName(template: string, file: string): string {
    const m = /^(.*)_o_t_([0-9a-f]{6})$/.exec(template);
    if (!m) throw new Error(`${template} is not a unit run's template database`);
    return `${m[1]}_o_${m[2]}_${file}`;
}

async function asAdmin<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
    const pg = (await import('pg')).default;
    const client = new pg.Client({ connectionString: adminUrlOf(url) });
    await client.connect();
    try { return await run(client); } finally { await client.end(); }
}

/** Make this run's template beside the database `url` names, with every migration applied. Returns its name. */
export async function makeTemplate(url: string): Promise<string> {
    const base = nameOf(url);
    if (!base.startsWith(E2E_DB_PREFIX)) throw new Error(`a unit run makes its databases beside a test database, and ${base} is not one (${E2E_DB_PREFIX}…)`);
    const template = `${base.slice(0, BASE_MAX)}_o_t_${randomBytes(3).toString('hex')}`;
    await asAdmin(url, client => client.query(`CREATE DATABASE ${quoted(template)}`));
    try {
        // The migrations alone, on a pool of this function's own: a copy waits for as long as any
        // connection to the template is open.
        const { runMigrationsLocked } = await import('../../src/storage/providers/postgres-kysely/migrate.js');
        const { UTC_SESSION_OPTIONS } = await import('../../src/storage/providers/postgres-kysely/utc-timestamps.js');
        const pg = (await import('pg')).default;
        const pool = new pg.Pool({ connectionString: withName(url, template), options: UTC_SESSION_OPTIONS });
        try { await runMigrationsLocked(pool); } finally { await pool.end(); }
    } catch (e) {
        await dropDatabases(adminUrlOf(url), [template]);
        throw e;
    }
    return template;
}

/** Copy the template for one test file; the copy's URL. */
export async function createFileDatabase(url: string, template: string, file: string): Promise<string> {
    const name = fileDatabaseName(template, file);
    await asAdmin(url, async client => {
        for (let attempt = 1; ; attempt++) {
            try { await client.query(`CREATE DATABASE ${quoted(name)} TEMPLATE ${quoted(template)}`); return; } catch (e) {
                if ((e as { code?: string }).code !== IN_USE || attempt === 5) throw e;
            }
        }
    });
    return withName(url, name);
}

/** Drop a test file's database when no connection to it is left. True when it went. */
export async function dropFileDatabase(url: string): Promise<boolean> {
    const name = nameOf(url);
    return asAdmin(url, async client => {
        const { rows } = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [name]);
        if (rows[0]!.n > 0) return false;
        await client.query(`DROP DATABASE IF EXISTS ${quoted(name)}`);
        return true;
    });
}

/** Drop the template and every file database of its run that is left, its connections closed first. */
export async function dropRunDatabases(url: string, template: string): Promise<void> {
    const admin = adminUrlOf(url);
    const mine = fileDatabaseName(template, '');
    const { failed } = await dropDatabases(admin, (await listE2eDatabases(admin)).filter(n => n === template || n.startsWith(mine)));
    for (const f of failed) console.error(`[unit-pg] ${f.name} was not dropped (pnpm test:db:prune removes it): ${f.reason}`);
}
