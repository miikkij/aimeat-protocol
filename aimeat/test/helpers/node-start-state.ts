/**
 * @file test/helpers/node-start-state.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How far a spawned node got in its start, asked of its database while it still runs.
 *
 *   WHY. A node at AIMEAT_LOG_LEVEL=error, the level of every .env.test.* file, prints nothing during a
 *   healthy start, so a start that ran out of time said only that nothing was printed. The database
 *   knows the phase: no connection yet (the node still loads its modules, the longest part of a start
 *   through tsx), migrations applied so far, and what each connection does or waits for now
 *   (`IO:WalSync` is the disk, `Lock:…` another transaction).
 * @structure databaseStateOf(child)
 * @usage const said = await databaseStateOf(child);   // '' for a node that is not on PostgreSQL
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (e2e-own-key-roads: a node silent for 180 s with no reason to read).
 */
import type { ChildProcess } from 'node:child_process';

/** One sentence on the start of the node `child`, from the database its own `--db-url` names. */
export async function databaseStateOf(child: ChildProcess): Promise<string> {
    const args = child.spawnargs ?? [];
    const at = args.indexOf('--db-url');
    const url = at < 0 ? '' : args[at + 1] ?? '';
    if (!url) return '';
    try {
        const pg = (await import('pg')).default;
        const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, query_timeout: 5000 });
        await client.connect();
        try {
            const { rows: open } = await client.query<{ doing: string }>(`SELECT concat_ws(' ', state,
                    CASE WHEN state <> 'idle' THEN coalesce('waiting on ' || wait_event_type || ':' || wait_event, 'computing') END,
                    round(extract(epoch FROM now() - state_change))::text || ' s:', left(regexp_replace(query, '\\s+', ' ', 'g'), 100)) AS doing
                FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
                ORDER BY state = 'idle', state_change LIMIT 4`);
            const { rows: ledger } = await client.query<{ there: boolean }>(`SELECT to_regclass('"_kysely_migrations"') IS NOT NULL AS there`);
            const applied = ledger[0]!.there
                ? (await client.query<{ n: number }>('SELECT count(*)::int AS n FROM "_kysely_migrations"')).rows[0]!.n : 0;
            return ` Its database has ${applied} migrations applied and `
                + (open.length ? `these connections:\n  ${open.map(r => r.doing).join('\n  ')}\n`
                    : 'no connection of the node, so it has not come to its database yet: it loads its modules, or stopped there.');
        } finally {
            await client.end();
        }
    } catch (err) {
        return ` Its database did not say how far it got: ${(err as Error).message}.`;
    }
}
