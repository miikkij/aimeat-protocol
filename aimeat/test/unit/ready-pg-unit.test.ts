/**
 * @file test/unit/ready-pg-unit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How a chosen set of unit files is listed and run (scripts/lib/ready-pg-unit.ts), and the
 *   databases of a PostgreSQL run (scripts/lib/unit-pg-databases.ts): their names, and with a server the
 *   copy itself.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ready-pg-unit.test.ts
 * @version-history
 *   v2.0.0 — 2026-12-23 — The databases of a run: each file has its own, so none is emptied.
 *   v1.1.0 — 2026-12-23 — emptyPgUnitDatabase refuses a database that is not an E2E one.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { baseForWorktree, belongsTo } from '../../scripts/lib/e2e-databases.js';
import { parseListed, pgUnitEnv, writeUnitFiles } from '../../scripts/lib/ready-pg-unit.js';
import { createFileDatabase, dropFileDatabase, dropRunDatabases, fileDatabaseName, makeTemplate } from '../../scripts/lib/unit-pg-databases.js';
import { isSmallList } from '../vitest-machine-lock.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('ready-pg-unit');
const PG_URL = process.env.DATABASE_URL ?? '';

describe('the files vitest list names', () => {
    it('reads one path a line, without the project tag', () => {
        const out = '[unit] test/unit/a.test.ts\r\n[unit] test\\unit\\b.test.ts\n\nsome note\n[unit] src/x/__tests__/c.test.ts\n';
        expect(parseListed(out)).toEqual(['test/unit/a.test.ts', 'test/unit/b.test.ts', 'src/x/__tests__/c.test.ts']);
    });

    it('reach the runner as a file, and a short list takes no machine lock', () => {
        const five = Array.from({ length: 5 }, (_, i) => `test/unit/${i}.test.ts`);
        expect(JSON.parse(readFileSync(writeUnitFiles(five), 'utf8'))).toEqual(five);
        expect(isSmallList(writeUnitFiles(five))).toBe(true);
        expect(isSmallList(writeUnitFiles([...five, 'test/unit/6.test.ts']))).toBe(false);
        expect(isSmallList(undefined)).toBe(false);
    });

    it('run on PostgreSQL with a server required and a database each', () => {
        expect(pgUnitEnv('u')).toEqual({ DATABASE_URL: 'u', AIMEAT_CONFORMANCE_REQUIRE_POSTGRES: 'true', AIMEAT_UNIT_PG_FRESH: '1' });
    });
});

describe('the databases of a PostgreSQL run', () => {
    it('have names the prune knows as this worktree\'s, with room for one a test makes beside its own', () => {
        const base = baseForWorktree('cc-alice-a-session-with-a-long-name');
        const template = `${base.slice(0, 38)}_o_t_0a1b2c`;
        const file = fileDatabaseName(template, '3d4e5f');
        expect(file).toBe(`${base.slice(0, 38)}_o_0a1b2c_3d4e5f`);
        for (const n of [template, file]) expect(belongsTo(n, base), n).toBe(true);
        expect(`${file}_bootlock`.length).toBeLessThanOrEqual(63);
        expect(() => fileDatabaseName(base, '3d4e5f')).toThrow(/not a unit run's template/);
    });

    it('are refused before any connection beside a database that is not a test database', async () => {
        // Port 1 answers nothing: a connection attempt would fail with another message.
        await expect(makeTemplate('postgresql://alice:x@127.0.0.1:1/aimeat')).rejects.toThrow(/aimeat is not one/);
    });

    it.skipIf(!PG_URL)('start with the schema and without the rows another file wrote', async () => {
        const template = await makeTemplate(PG_URL);
        const count = async (url: string, write = false): Promise<number> => {
            const c = new pg.Client({ connectionString: url });
            await c.connect();
            try {
                if (write) await c.query(`INSERT INTO _kysely_migrations SELECT 'zz-' || name, applied_at FROM _kysely_migrations LIMIT 1`);
                return Number((await c.query('SELECT count(*) AS n FROM _kysely_migrations')).rows[0].n);
            } finally { await c.end(); }
        };
        try {
            const [a, b] = await Promise.all([createFileDatabase(PG_URL, template, '00000a'), createFileDatabase(PG_URL, template, '00000b')]);
            const applied = await count(b);
            expect(applied).toBeGreaterThan(0);
            expect(await count(a, true)).toBe(applied + 1);
            expect(await count(b)).toBe(applied);
            const open = new pg.Client({ connectionString: a });
            await open.connect();
            expect(await dropFileDatabase(a)).toBe(false); // in use: the run's end drops it
            await open.end();
            expect(await dropFileDatabase(b)).toBe(true);
        } finally {
            await dropRunDatabases(PG_URL, template);
        }
    });
});
