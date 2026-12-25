/**
 * @file test/unit/postgres-unit-files.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PostgreSQL half of every two-provider unit file runs automatically: CI's
 *   unit-postgres job runs scripts/test-unit-postgres.ts, which takes its list from the files
 *   themselves, and every listed file fails when the run asks for PostgreSQL and has no URL.
 *
 *   Before 2026-10-16 CI set DATABASE_URL for storage-conformance.test.ts alone, and the Postgres
 *   half of fifteen other files ran nowhere (QA audit P4-02, F7c-02, F24-01). This test failed on
 *   that tree on both counts: the workflow named one file, and thirteen files ignored the flag.
 * @version-history
 *   2026-12-25 — The files are also found by a walk of this test's own, over every folder vitest runs.
 *     The list and this test shared one reading, and neither saw the eight files in ai-functions/.
 *   2026-12-21 — The files run in a unit-postgres job of their own with a Postgres service, once per
 *     push, no longer in a step of guards-postgres shard 1.
 *   2026-10-16 — Initial (QA audit P4-02, F7c-02, F24-01).
 */
import { describe, expect, it } from 'vitest';
import { globSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { honoursRequireFlag, postgresUnitFiles } from '../../scripts/lib/postgres-unit-files.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const AIMEAT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

/**
 * The same files by a second reading that shares no code with the list: vitest's own patterns, taken
 * from vitest.config.ts, and any way to spell the variable's read.
 */
function readersOfDatabaseUrl(): string[] {
    const patterns = /AIMEAT_UNIT_FILES[\s\S]*?: \[([^\]]+)\];/.exec(readFileSync(join(AIMEAT, 'vitest.config.ts'), 'utf8'))?.[1];
    const globs = [...(patterns ?? '').matchAll(/'([^']+)'/g)].map(m => m[1]!);
    if (!globs.includes('test/unit/**/*.test.ts')) throw new Error(`vitest.config.ts no longer names its test files the way this test reads them: ${patterns}`);
    return globSync(globs, { cwd: AIMEAT })
        .filter(f => /process\.env\s*(?:\.\s*DATABASE_URL\b|\[\s*['"`]DATABASE_URL)|\{[^{}]*\bDATABASE_URL\b[^{}]*\}\s*=\s*process\.env/.test(readFileSync(join(AIMEAT, f), 'utf8')))
        .map(f => f.replace(/\\/g, '/'))
        .sort();
}

describe('unit files with a PostgreSQL half', () => {
    const files = postgresUnitFiles(AIMEAT);

    it('are found by what they read, storage-conformance among them', () => {
        expect(files).toContain('test/unit/storage-conformance.test.ts');
        expect(files).toContain('test/unit/postgres-connection-loss.test.ts');
        expect(files.length).toBeGreaterThanOrEqual(16);
    });

    it('are every test file that reads the variable, in every folder vitest runs', () => {
        expect(files).toContain('test/unit/ai-functions/trace-erasure.test.ts');
        expect(files).toEqual(readersOfDatabaseUrl());
    });

    it.each(postgresUnitFiles(AIMEAT))('%s refuses a missing URL when the run asks for PostgreSQL', file => {
        expect(honoursRequireFlag(readFileSync(join(AIMEAT, file), 'utf8'))).toBe(true);
    });

    it('run in a CI job of their own that has the Postgres service, with the flag', () => {
        const ci = readFileSync(join(AIMEAT, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
        const start = ci.indexOf('\n  unit-postgres:\n');
        expect(start).toBeGreaterThan(-1);
        // The job runs to the next top-level job, or to the end of the file.
        const next = ci.slice(start + 1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
        const job = next === -1 ? ci.slice(start) : ci.slice(start, start + 1 + next);
        expect(job).toMatch(/services:\s+postgres:\s+image: postgres:/);
        expect(job).toContain('pnpm test:unit:postgres');
        expect(job).toMatch(/AIMEAT_CONFORMANCE_REQUIRE_POSTGRES: 'true'/);
        // Once per push: no shard matrix runs them twice or three times.
        expect(job).not.toContain('matrix');
    });

    it('the shared rule throws without a URL under the flag, and stays quiet otherwise', () => {
        const saved = { url: process.env.DATABASE_URL, flag: process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES };
        try {
            delete process.env.DATABASE_URL;
            process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES = 'true';
            expect(() => requirePostgresWhenAsked('x')).toThrow(/DATABASE_URL is not set/);
            delete process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES;
            expect(() => requirePostgresWhenAsked('x')).not.toThrow();
        } finally {
            if (saved.url === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved.url;
            if (saved.flag === undefined) delete process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES; else process.env.AIMEAT_CONFORMANCE_REQUIRE_POSTGRES = saved.flag;
        }
    });
});
