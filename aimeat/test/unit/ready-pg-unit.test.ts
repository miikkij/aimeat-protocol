/**
 * @file test/unit/ready-pg-unit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description pnpm ready's PostgreSQL unit stage reads the files `vitest list --filesOnly` names
 *   (scripts/lib/ready-pg-unit.ts): the project tag is cut, Windows separators are turned, and lines
 *   that are not test files are dropped.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ready-pg-unit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { parseListed } from '../../scripts/lib/ready-pg-unit.js';

describe('the files vitest list names', () => {
    it('reads one path a line, without the project tag', () => {
        const out = '[unit] test/unit/a.test.ts\r\n[unit] test\\unit\\b.test.ts\n\nsome note\n[unit] src/x/__tests__/c.test.ts\n';
        expect(parseListed(out)).toEqual(['test/unit/a.test.ts', 'test/unit/b.test.ts', 'src/x/__tests__/c.test.ts']);
    });
});
