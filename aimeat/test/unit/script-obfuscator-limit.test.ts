/**
 * @file test/unit/script-obfuscator-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One script of a page reaches the limit of its obfuscation. Only that one is served as
 *   written; the others of the page are obfuscated in the same serve, whatever their order and size
 *   (services/isolation/script-obfuscator.ts, security review portion 77).
 * @usage cd aimeat && pnpm exec vitest run test/unit/script-obfuscator-limit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import { expect, it } from 'vitest';
import { obfuscatedScripts } from '../../src/services/isolation/script-obfuscator.js';
import { OBFUSCATOR_OPTIONS } from '../../src/utils/app-obfuscate.js';

/** A table of numbers the obfuscator needs far more than 256 MB for. */
const TABLE = `var d=[${Array.from({ length: 97_000 }, (_, i) => i % 10).join(',')}];window.n=d.length;`;
const SMALL = '(function(){var secretName="bakery";window.go=function(){return secretName;};})();';
/** Longer than the table and light, so it stands after the table when the short ones go first. */
const LONG = `(function(){var secretNote="${'flour and water '.repeat(14_000)}";window.note=function(){return secretNote.length;};})();`;

it('a script at the limit leaves the obfuscation of the scripts beside it', async () => {
  expect(LONG.length).toBeGreaterThan(TABLE.length);
  const done = await obfuscatedScripts('alice/table.html', [TABLE, SMALL, LONG], OBFUSCATOR_OPTIONS, { memoryMb: 256 });
  expect(done.get(TABLE)).toBeNull();
  expect(done.get(SMALL)).toEqual(expect.any(String));
  expect(done.get(SMALL)).not.toContain('secretName');
  expect(done.get(LONG)).toEqual(expect.any(String));
  expect(done.get(LONG)).not.toContain('secretNote');
}, 600_000);
