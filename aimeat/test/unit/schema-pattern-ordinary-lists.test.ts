/**
 * @file test/unit/schema-pattern-ordinary-lists.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A record that holds a long list of short ordinary texts is checked against an ordinary
 *   pattern without a time limit, so the answer is the same on an idle and on a busy machine.
 *
 *   An alternative counts as a choice only when the next character does not decide it: the count took
 *   the four alternatives of a number from 0 to 255 for four ways, a date with a time for hundreds,
 *   and a list of them met the limit of timed matching and was refused (security review portion 76).
 *   The hostile patterns are held by test/unit/shared-values-hostile-input.test.ts and
 *   test/unit/schema-pattern-bounded.test.ts; here the bound itself is asked for both kinds.
 * @structure the lists under a schema lock · no timed match for an ordinary text · the bounds
 * @usage npx vitest run test/unit/schema-pattern-ordinary-lists.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import vm from 'node:vm';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { validateMemoryWrite } from '../../src/services/schema-validator.js';
import { regexChoiceFactor, regexStepBound } from '../../src/utils/regex-safety.js';
import { schemaRegExp } from '../../src/utils/schema-pattern.js';

const at = new Date().toISOString();
const ROWS = 3000;
const OCTET = '(?:[1-9]?\\d|1\\d\\d|2[0-4]\\d|25[0-5])';
const pad = (n: number) => String(n).padStart(2, '0');

interface Ordinary { name: string; pattern: string; text: (i: number) => string; wrong: string }
const ORDINARY: Ordinary[] = [
  { name: 'IP addresses', pattern: `^${OCTET}(?:\\.${OCTET}){3}$`, text: i => `${200 + (i % 56)}.${i % 250}.${(i * 7) % 250}.${(i * 13) % 256}`, wrong: '255.255.255.256' },
  { name: 'track lengths', pattern: '^(?:(?:[01]?\\d|2[0-3]):)?(?:[0-5]?\\d:)?[0-5]?\\d$', text: i => (i % 2 ? `${i % 60}:${pad((i * 7) % 60)}` : `${i % 24}:${pad(i % 60)}:${pad((i * 7) % 60)}`), wrong: '24:60:60' },
  { name: 'dates with a time', pattern: '^(?:0?[1-9]|[12]\\d|3[01])\\.(?:0?[1-9]|1[0-2])\\.(?:\\d{4}|\\d{2}) (?:[01]?\\d|2[0-3])[.:][0-5]\\d$', text: i => `${1 + (i % 28)}.${1 + (i % 12)}.2026 ${i % 24}:${pad(i % 60)}`, wrong: '31.12.2026 23:60' },
];
const HOSTILE = [
  `^${'(?:a|[ab])'.repeat(26)}$`, '^(?:a|[ab]){26}$', '^(?:\\.(?:a|[ab]))+$', `^${'a?'.repeat(26)}a{26}$`, '^(?:a{1,3}){20}$', '^(?=(?:a|[ab]){26}c)a',
];

afterEach(() => { vi.restoreAllMocks(); });

describe(`a list of ${ROWS} ordinary texts under a schema lock`, () => {
  for (const { name, pattern, text, wrong } of ORDINARY) {
    it(`${name}: is stored, no text is matched under a time limit, and a wrong one is refused as wrong`, async () => {
      const storage = new SqliteStorage(':memory:');
      await storage.setSchema({
        keyPattern: 'lists.mine', applyTo: 'exact', schemaMode: 'open', lockedBy: 'alice@unit-node', setAt: at, updatedAt: at, account: 'alice',
        schemaJson: { type: 'object', properties: { rows: { type: 'array', items: { type: 'string', pattern } } } },
      });
      const rows = Array.from({ length: ROWS }, (_, i) => text(i));
      expect(rows.every(r => new RegExp(pattern, 'u').test(r))).toBe(true);
      const timed = vi.spyOn(vm.Script.prototype, 'runInContext');
      const write = (list: string[]) => validateMemoryWrite('lists.mine', { rows: list }, storage as never, undefined, undefined, 'alice@unit-node');
      expect(await write(rows)).toEqual({ valid: true });
      const refused = await write([...rows, wrong]);
      expect(refused.valid).toBe(false);
      expect(JSON.stringify(refused)).not.toContain('in time');
      expect(timed).not.toHaveBeenCalled();
      storage.close();
    });
  }
});

describe('the bound a pattern runs on', () => {
  it('an ordinary pattern has one choice and few steps', () => {
    for (const { pattern } of ORDINARY) expect([pattern, regexChoiceFactor(pattern, 'u'), regexStepBound(pattern, 'u') < 5000]).toEqual([pattern, 1, true]);
  });

  it('a pattern whose choices multiply has no bound, and a text of it is matched under a time limit', () => {
    for (const pattern of HOSTILE) expect([pattern, regexStepBound(pattern, 'u')]).toEqual([pattern, Infinity]);
    const timed = vi.spyOn(vm.Script.prototype, 'runInContext');
    expect(schemaRegExp(HOSTILE[0]!, 'u').test('ab')).toBe(false);
    expect(timed).toHaveBeenCalled();
  });
});
