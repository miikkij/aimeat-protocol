/**
 * @file test/unit/schema-pattern-bounded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A JSON schema's `pattern` cannot hold the node's main thread, and a pattern with a
 *   shape that can is refused where a schema is written (secaudit 2026-12, portion 25, F-266b9b6454,
 *   the coherence review's C1).
 *
 *   Ajv ran every schema pattern as a native RegExp with no limit: an app tool's inputSchema with
 *   `^(a+)+$` took seconds on 29 characters and doubled with each one more, on the call path of
 *   aimeat_app_tool_invoke and its REST twin; the same held for a lock on a key, a workspace's
 *   schemas, a receiver's schema and every other schema the validator compiles. A pattern the static
 *   check passes can still be polynomial (`.*a.*a.*b`). The bound is the thread CPU time
 *   (test/helpers/thread-cpu.ts). Ordinary patterns (an e-mail, an id, a date) are enforced as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-pattern-bounded.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-266b9b6454).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { validateMemoryWrite, validateSchemaItself, validateValueAgainstSchema } from '../../src/services/schema-validator.js';
import { checkAppToolInput } from '../../src/services/app/internal/tool-input.js';
import type { Storage } from '../../src/storage/interface.js';
import { cpuMs, cpuMsAsync } from '../helpers/thread-cpu.js';

const CEILING_MS = 600;
// Each test starts on a turn of its own, as each request on the node does: the turn's share of timed
// matching (services/schema-pattern.ts) is not carried from one test to the next.
beforeEach(() => new Promise<void>(resolve => setImmediate(resolve)));
const evil = (n: number) => 'a'.repeat(n) + '!';
const lockStorage = (schemaJson: Record<string, unknown>) => ({
  findApplicableSchema: async () => ({ keyPattern: 'notes.x', schemaMode: 'open', schemaJson }),
  listAllMemory: async () => ({ items: [], total: 0 }),
}) as unknown as Storage;

describe('a schema pattern that takes exponential time does not hold the thread (F-266b9b6454)', () => {
  it('an app tool call with an input that makes ^(a+)+$ backtrack is answered in bounded time, and refused', () => {
    const tool = { name: 'lookup', inputSchema: { type: 'object', properties: { q: { type: 'string', pattern: '^(a+)+$' } }, required: ['q'] } };
    let ok: boolean | undefined;
    const ms = cpuMs(() => { ok = checkAppToolInput(tool, { q: evil(29) }).ok; });
    expect(ok).toBe(false);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('the same through validateValueAgainstSchema, in a property name (patternProperties) and in a lock on a key', async () => {
    const byValue = cpuMs(() => validateValueAgainstSchema({ v: evil(29) }, { properties: { v: { pattern: '^(a+)+$' } } }));
    expect(byValue).toBeLessThan(CEILING_MS);
    const byName = cpuMs(() => validateValueAgainstSchema({ [evil(29)]: 1 },
      { type: 'object', patternProperties: { '^(a+)+$': {} }, additionalProperties: false }));
    expect(byName).toBeLessThan(CEILING_MS);
    let valid: boolean | undefined;
    const byLock = await cpuMsAsync(async () => {
      valid = (await validateMemoryWrite('notes.x.1', { v: evil(29) }, lockStorage({ type: 'object', properties: { v: { type: 'string', pattern: '^(a+)+$' } } }))).valid;
    });
    expect(valid).toBe(false);
    expect(byLock).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('a value with many hostile strings does not multiply the time limit', () => {
    const ms = cpuMs(() => validateValueAgainstSchema(Array.from({ length: 8 }, () => evil(27)), { type: 'array', items: { type: 'string', pattern: '^(a+)+$' } }));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('a pattern the shape check passes but that grows polynomially is bounded on a long input', () => {
    const ms = cpuMs(() => validateValueAgainstSchema({ v: 'a'.repeat(512) }, { properties: { v: { type: 'string', pattern: '.*a.*a.*b' } } }));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);
});

describe('a pattern with such a shape is refused where a schema is written', () => {
  for (const pattern of ['^(a+)+$', '^(\\w+\\s?)*$', '^(a|a)+$', '^(a)\\1$']) {
    it(`validateSchemaItself refuses ${pattern} with SCHEMA_PATTERN_UNSAFE, naming it`, () => {
      const why = validateSchemaItself({ type: 'object', properties: { v: { type: 'string', pattern } } });
      expect(why).toContain('SCHEMA_PATTERN_UNSAFE');
      expect(why).toContain(JSON.stringify(pattern));
      expect(why).toContain('/properties/v/pattern');
    });
  }

  it('a patternProperties key is checked too', () => {
    expect(validateSchemaItself({ type: 'object', patternProperties: { '^(a+)+$': { type: 'string' } } })).toContain('SCHEMA_PATTERN_UNSAFE');
  });
});

describe('ordinary patterns keep their meaning', () => {
  const cases: Array<[string, string[], string[]]> = [
    ['^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', ['alice@example.com', `${'b'.repeat(600)}@example.org`], ['alice@', 'no at sign', `${'b'.repeat(600)}@example`]],
    ['^[a-z0-9]+(?:-[a-z0-9]+)*$', ['carol', 'a-b-c', `${'x'.repeat(80)}-y`], ['-a', 'a--b', 'A']],
    ['^\\d{4}-\\d{2}-\\d{2}$', ['2026-12-17'], ['2026-1-17', '20261217']],
    ['^[A-Z]{2}\\d{2}[A-Z0-9]{1,30}$', ['FI2112345600000785'], ['fi21']],
    ['^#[0-9a-fA-F]{6}$', ['#00ffAA'], ['#00ffAG']],
    ['', ['anything at all'], []],
  ];
  for (const [pattern, good, bad] of cases) {
    it(`${JSON.stringify(pattern)}: stored, and enforced`, () => {
      const schema = { type: 'object', properties: { v: { type: 'string', pattern } } };
      expect(validateSchemaItself(schema)).toBeNull();
      for (const v of good) expect([v.slice(0, 30), validateValueAgainstSchema({ v }, schema).ok]).toEqual([v.slice(0, 30), true]);
      for (const v of bad) expect([v.slice(0, 30), validateValueAgainstSchema({ v }, schema).ok]).toEqual([v.slice(0, 30), false]);
    });
  }

  it('an ordinary tool call passes, and a wrong value is refused naming the pattern', () => {
    const tool = { name: 'invite', inputSchema: { type: 'object', properties: { email: { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' } }, required: ['email'] } };
    expect(checkAppToolInput(tool, { email: 'dave@example.com' })).toEqual({ ok: true });
    const refused = checkAppToolInput(tool, { email: 'dave' });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.message).toContain('must match pattern');
  });

  it('a stored pattern with an unsafe shape still checks an ordinary value', () => {
    const schema = { type: 'object', properties: { v: { type: 'string', pattern: '^(a+)+$' } } };
    expect(validateValueAgainstSchema({ v: 'aaaa' }, schema).ok).toBe(true);
    expect(validateValueAgainstSchema({ v: 'aab' }, schema).ok).toBe(false);
  });

  it('x-messages keyed by "pattern" is an annotation, not a pattern', () => {
    expect(validateSchemaItself({ type: 'string', pattern: '^[0-9]+$', 'x-messages': { pattern: '^(a+)+$' } })).toBeNull();
  });
});
