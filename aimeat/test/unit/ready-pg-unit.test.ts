/**
 * @file test/unit/ready-pg-unit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pnpm ready's PostgreSQL unit stage reads the files `vitest list --filesOnly` names
 *   (scripts/lib/ready-pg-unit.ts): the project tag is cut, Windows separators are turned, and lines
 *   that are not test files are dropped. The stage empties its database first, and only a test database.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ready-pg-unit.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-23 — emptyPgUnitDatabase refuses a database that is not an E2E one.
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emptyPgUnitDatabase, parseListed } from '../../scripts/lib/ready-pg-unit.js';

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
