/**
 * @file test/unit/safe-zip-argument.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description safeUnzip reads bytes only. Anything else is refused as no ZIP before a limit is
 *   computed from its length.
 * @usage cd aimeat && pnpm exec vitest run test/unit/safe-zip-argument.test.ts
 * @version-history
 *   2026-12-27 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { BACKUP_ZIP_LIMITS, safeUnzip } from '../../src/services/compression/safe-zip.js';

describe('safeUnzip', () => {
  it.each([
    ['a string', 'PK'],
    ['an array', ['PK']],
    ['an object with a length', { length: 1_000_000 }],
  ])('refuses %s as no ZIP', async (_what, value) => {
    await expect(safeUnzip(value as unknown as Buffer, BACKUP_ZIP_LIMITS)).rejects.toMatchObject({ name: 'ZipSecurityError', code: 'NOT_A_ZIP' });
  });
});
