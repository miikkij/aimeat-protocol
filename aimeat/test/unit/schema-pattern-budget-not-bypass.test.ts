/**
 * @file test/unit/schema-pattern-budget-not-bypass.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schema's `not: { pattern }` keeps refusing a value that matches the pattern when an
 *   earlier part of the same value spent the timed-matching budget (utils/schema-pattern.ts). A match
 *   past the budget answered "does not match", and under `not` that turned a refusal into a pass; the
 *   same held under `anyOf`, `oneOf` and `if`. A match that cannot be decided in time now refuses the
 *   whole value, naming the path and the pattern, and a match decided in time keeps its true answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-pattern-budget-not-bypass.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-17 — The `anyOf`, `oneOf` and `if` variants, the refusal's words, and the uses kept:
 *     ordinary patterns, and timed matches decided in time (security review portion 25, fix FY4).
 *   v1.0.0 — 2026-12-17 — Initial (change-prover run on security review portion 25).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { validateMemoryWrite, validateValueAgainstSchema } from '../../src/services/schema-validator.js';
import { checkAppToolInput } from '../../src/services/app/internal/tool-input.js';
import { SchemaPatternUndecided, schemaRegExp } from '../../src/utils/schema-pattern.js';
import type { Storage } from '../../src/storage/interface.js';

beforeEach(() => new Promise<void>(resolve => setImmediate(resolve)));

const SLOW = '.*a.*a.*b';
// A deny rule: the text must not contain "secret". The pattern is linear and passes the write check.
const schema = {
  type: 'object',
  properties: {
    // Burners: a pattern the check passes (the header's own example of a polynomial one), under `not`.
    pad: { type: 'array', items: { type: 'string', not: { pattern: SLOW } } },
    text: { type: 'string', not: { pattern: 'secret' } },
  },
};
const text = `${'x'.repeat(5000)} secret`;
const burners = Array.from({ length: 6 }, () => 'a'.repeat(1500));

const lockStorage = (schemaJson: Record<string, unknown>) => ({
  findApplicableSchema: async () => ({ keyPattern: 'notes.x', schemaMode: 'open', schemaJson }),
  listAllMemory: async () => ({ items: [], total: 0 }),
}) as unknown as Storage;

describe('not: { pattern } after the budget is spent', () => {
  it('control: the text with "secret" alone is refused', () => {
    expect(validateValueAgainstSchema({ text }, schema).ok).toBe(false);
  });

  it('validateValueAgainstSchema: the same text after burners is still refused', () => {
    expect(validateValueAgainstSchema({ pad: burners, text }, schema).ok).toBe(false);
  }, 60_000);

  it('a lock on a key: the same write is still refused', async () => {
    expect((await validateMemoryWrite('notes.x.1', { text }, lockStorage(schema))).valid).toBe(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    expect((await validateMemoryWrite('notes.x.1', { pad: burners, text }, lockStorage(schema))).valid).toBe(false);
  }, 60_000);

  it('an app tool input: the same call is still refused', () => {
    const tool = { name: 'post', inputSchema: schema };
    expect(checkAppToolInput(tool, { pad: burners, text }).ok).toBe(false);
  }, 60_000);
});

describe('anyOf, oneOf and if after the budget is spent', () => {
  const pad = { type: 'array', items: { type: 'string', not: { pattern: SLOW } } };

  it('not: { anyOf: [patterns] } (a list of forbidden words) still refuses a forbidden word', () => {
    const deny = { type: 'object', properties: { pad, text: { type: 'string', not: { anyOf: [{ pattern: 'password' }, { pattern: 'secret' }] } } } };
    expect(validateValueAgainstSchema({ text }, deny).ok).toBe(false);
    expect(validateValueAgainstSchema({ pad: burners, text }, deny).ok).toBe(false);
  }, 60_000);

  it('oneOf: a text that matches both alternatives is still refused', () => {
    const one = { type: 'object', properties: { pad, text: { oneOf: [{ type: 'string', pattern: 'secret' }, { type: 'string', minLength: 1 }] } } };
    expect(validateValueAgainstSchema({ text }, one).ok).toBe(false);
    expect(validateValueAgainstSchema({ pad: burners, text }, one).ok).toBe(false);
  }, 60_000);

  it('if/then: a text that matches the condition still needs what `then` requires', () => {
    // allOf runs in order, so the burners spend the budget before the condition is matched.
    const cond = {
      type: 'object',
      allOf: [
        { properties: { pad } },
        { if: { properties: { text: { type: 'string', pattern: 'secret' } }, required: ['text'] }, then: { required: ['approved_by'] } },
      ],
    };
    expect(validateValueAgainstSchema({ text }, cond).ok).toBe(false);
    expect(validateValueAgainstSchema({ pad: burners, text }, cond).ok).toBe(false);
    expect(checkAppToolInput({ name: 'post', inputSchema: cond }, { pad: burners, text }).ok).toBe(false);
  }, 60_000);
});

describe('the refusal says what happened', () => {
  it('names the path and the pattern, on all three paths, and never "must match pattern"', async () => {
    const byValue = validateValueAgainstSchema({ pad: burners, text }, schema);
    expect(byValue.ok).toBe(false);
    expect(byValue.violations?.[0]).toMatchObject({ path: '/pad/0', schema_rule: 'pattern_undecided', params: { pattern: SLOW } });
    expect(byValue.errors?.[0]).toContain(`could not be checked against the schema's pattern ${JSON.stringify(SLOW)} in time`);
    expect(byValue.errors?.join(' ')).not.toContain('must match pattern');

    await new Promise<void>(resolve => setImmediate(resolve));
    const byLock = await validateMemoryWrite('notes.x.1', { pad: burners, text }, lockStorage(schema));
    expect(byLock).toMatchObject({ valid: false, schemaKey: 'notes.x' });
    expect(byLock.errors?.[0]).toMatchObject({ path: '/pad/0', schema_rule: 'pattern_undecided' });

    await new Promise<void>(resolve => setImmediate(resolve));
    const byTool = checkAppToolInput({ name: 'post', inputSchema: schema }, { pad: burners, text });
    expect(byTool.ok).toBe(false);
    expect(!byTool.ok && byTool.message).toContain(`pad.0 could not be checked against the schema's pattern ${JSON.stringify(SLOW)} in time`);
    expect(!byTool.ok && byTool.message).not.toContain('must match pattern');
  }, 60_000);

  it('a property name that cannot be checked in time is named by its own path', () => {
    const name = 'a'.repeat(1500);
    const v = validateValueAgainstSchema({ x: { [name]: 1 } }, { type: 'object', properties: { x: { type: 'object', propertyNames: { not: { pattern: SLOW } } } } });
    expect(v.ok).toBe(false);
    expect(v.violations?.[0]).toMatchObject({ path: `/x/${name}`, schema_rule: 'pattern_undecided' });
  }, 60_000);

  it('the engine throws its own marker, never a boolean it does not know', () => {
    expect(() => schemaRegExp(SLOW, 'u').test('a'.repeat(1500))).toThrow(SchemaPatternUndecided);
  }, 60_000);
});

describe('uses kept', () => {
  const ordinary = {
    type: 'object',
    properties: { email: { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$' }, text: { type: 'string', not: { pattern: 'secret' } } },
    required: ['email'],
  };

  it('an ordinary value with ordinary patterns validates as before on all three paths', async () => {
    const good = { email: 'alice@example.com', text: 'an ordinary note' };
    const bad = { email: 'alice', text: 'an ordinary note' };
    expect(validateValueAgainstSchema(good, ordinary)).toEqual({ ok: true });
    expect(await validateMemoryWrite('notes.x.1', good, lockStorage(ordinary))).toEqual({ valid: true });
    expect(checkAppToolInput({ name: 'post', inputSchema: ordinary }, good)).toEqual({ ok: true });
    const badValue = validateValueAgainstSchema(bad, ordinary);
    expect(badValue.ok).toBe(false);
    expect(badValue.errors?.[0]).toContain('must match pattern');
    const badLock = await validateMemoryWrite('notes.x.1', bad, lockStorage(ordinary));
    expect(badLock.valid).toBe(false);
    expect(badLock.errors?.[0]).toMatchObject({ path: '/email', schema_rule: 'pattern' });
    const badTool = checkAppToolInput({ name: 'post', inputSchema: ordinary }, bad);
    expect(!badTool.ok && badTool.message).toContain('must match pattern');
    expect(validateValueAgainstSchema({ email: 'bob@example.com', text: 'my secret' }, ordinary).errors?.[0]).toContain('must NOT be valid');
  });

  it('long texts that run under the time limit and are decided in time keep their true answers', async () => {
    // 5 000 characters is past the length a pattern runs natively on, so each match is timed and
    // charged to the budget; "secret" is decided in microseconds, so each keeps its true answer.
    const pads = Array.from({ length: 3 }, (_, i) => `${'y'.repeat(5000)} ${i}`);
    const kept = { type: 'object', properties: { pad: { type: 'array', items: { type: 'string', not: { pattern: 'secret' } } }, text: { type: 'string', not: { pattern: 'secret' } } } };
    expect(validateValueAgainstSchema({ pad: pads, text: `${'x'.repeat(5000)} fine` }, kept)).toEqual({ ok: true });
    const refused = validateValueAgainstSchema({ pad: pads, text }, kept);
    expect(refused.ok).toBe(false);
    expect(refused.violations?.[0]).toMatchObject({ path: '/text', schema_rule: 'not' });
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(await validateMemoryWrite('notes.x.1', { pad: pads, text: `${'x'.repeat(5000)} fine` }, lockStorage(kept))).toEqual({ valid: true });
    expect(checkAppToolInput({ name: 'post', inputSchema: kept }, { pad: pads, text: `${'x'.repeat(5000)} fine` })).toEqual({ ok: true });
  });

  it('a schema that does not compile is still not enforced on an app tool', () => {
    expect(checkAppToolInput({ name: 'post', inputSchema: { type: 'object', properties: { q: { type: 'nonsense' } } } }, { q: 1 })).toEqual({ ok: true });
  });
});
