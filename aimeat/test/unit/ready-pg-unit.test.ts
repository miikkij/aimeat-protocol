/**
 * @file test/unit/ready-pg-unit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pnpm ready's PostgreSQL unit stage reads the files `vitest list --filesOnly` names
 *   (scripts/lib/ready-pg-unit.ts): the project tag is cut, Windows separators are turned, and lines
 *   that are not test files are dropped. The stage empties its database first, and only a test database.
 *   The second look at a red run takes only the files that were red.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ready-pg-unit.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-23 — Which files the second look runs.
 *   v1.1.0 — 2026-12-23 — emptyPgUnitDatabase refuses a database that is not an E2E one.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { emptyPgUnitDatabase, parseListed, pgUnitArgs, pgUnitRedFiles } from '../../scripts/lib/ready-pg-unit.js';

describe('the files vitest list names', () => {
    it('reads one path a line, without the project tag', () => {
        const out = '[unit] test/unit/a.test.ts\r\n[unit] test\\unit\\b.test.ts\n\nsome note\n[unit] src/x/__tests__/c.test.ts\n';
        expect(parseListed(out)).toEqual(['test/unit/a.test.ts', 'test/unit/b.test.ts', 'src/x/__tests__/c.test.ts']);
    });
});

describe('the database the stage empties', () => {
    it('is refused before any connection when its name is not a test database, and when none is named', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'ready-pg-unit-'));
        try {
            await expect(emptyPgUnitDatabase(dir)).rejects.toThrow(/names no DATABASE_URL/);
            // Port 1 answers nothing: a connection attempt would fail with another message.
            writeFileSync(join(dir, '.env.test.postgres-kysely'), 'DATABASE_URL="postgresql://alice:x@127.0.0.1:1/aimeat?schema=public"\n');
            await expect(emptyPgUnitDatabase(dir)).rejects.toThrow(/aimeat is not a test database/);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('the second look at a red run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'aimeat-ready-pg-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const files = Array.from({ length: 60 }, (_, i) => `test/unit/f${i}.test.ts`);
    const reportOf = (name: string, red: string[]): string => {
        const at = join(dir, name);
        writeFileSync(at, JSON.stringify({
            testResults: files.map(f => ({ name: `C:/work/aimeat-protocol/.worktrees/ready-train/aimeat/${f}`, status: red.includes(f) ? 'failed' : 'passed' })),
        }));
        return at;
    };

    it('runs the files that were red, and none that was green', () => {
        const red = [files[3]!, files[41]!];
        const again = pgUnitRedFiles(reportOf('two.json', red), files);
        expect(again).toEqual(red);
        const args = pgUnitArgs(again, join(dir, 'again.json'));
        expect(args.filter(a => a.endsWith('.test.ts'))).toEqual(red);
        expect(args).toContain('--no-file-parallelism');
    });

    it('runs every file when the report does not say which was red, or when too many were', () => {
        expect(pgUnitRedFiles(join(dir, 'missing.json'), files)).toEqual(files);
        expect(pgUnitRedFiles(reportOf('none.json', []), files)).toEqual(files);
        expect(pgUnitRedFiles(reportOf('many.json', files.slice(0, 41)), files)).toEqual(files);
    });
});
