/**
 * @file test/vitest-pg-database-global.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description vitest's global setup for a run with AIMEAT_UNIT_PG_FRESH=1: makes one PostgreSQL database
 *   with the schema in it, which every test file's own database is copied from
 *   (test/vitest-pg-database.ts), and drops them all when the run ends. A run that was killed leaves
 *   them to `pnpm test:db:prune`, which knows the names (scripts/lib/e2e-databases.ts belongsTo).
 * @structure default setup()
 * @usage vitest.config.ts: test.globalSetup
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { dropRunDatabases, makeTemplate } from '../scripts/lib/unit-pg-databases.js';

export default async function setup(): Promise<(() => Promise<void>) | undefined> {
    const url = process.env.DATABASE_URL;
    if (process.env.AIMEAT_UNIT_PG_FRESH !== '1' || !url) return undefined;
    const template = await makeTemplate(url);
    process.env.AIMEAT_UNIT_PG_TEMPLATE = template;
    return async () => {
        delete process.env.AIMEAT_UNIT_PG_TEMPLATE;
        await dropRunDatabases(url, template);
    };
}
