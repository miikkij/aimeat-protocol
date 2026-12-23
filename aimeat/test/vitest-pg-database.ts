/**
 * @file test/vitest-pg-database.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description vitest's setup file that gives each test file a PostgreSQL database of its own, copied
 *   from the run's template (test/vitest-pg-database-global.ts), and points DATABASE_URL at it before
 *   the test file is imported. Files then run beside each other, and none meets the rows of another.
 *   Off without AIMEAT_UNIT_PG_TEMPLATE, which the global setup sets.
 * @structure creates the file's database, sets process.env.DATABASE_URL, drops the database after the file
 * @usage setupFiles in vitest.config.ts; the run asks for it with AIMEAT_UNIT_PG_FRESH=1
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { afterAll } from 'vitest';

const template = process.env.AIMEAT_UNIT_PG_TEMPLATE;
if (template && process.env.DATABASE_URL) {
    // Imported here only, so a run without PostgreSQL loads none of it.
    const { createFileDatabase, dropFileDatabase } = await import('../scripts/lib/unit-pg-databases.js');
    const url = await createFileDatabase(process.env.DATABASE_URL, template, randomBytes(3).toString('hex'));
    process.env.DATABASE_URL = url;
    afterAll(async () => {
        try { await dropFileDatabase(url); } catch { /* the run's end drops what is left */ }
    });
}
