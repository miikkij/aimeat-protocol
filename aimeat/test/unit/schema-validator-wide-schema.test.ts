/**
 * @file test/unit/schema-validator-wide-schema.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A schema with very many fields at one level. The validator that stops at the first
 *   violation does not compile it, and the one that lists every violation does. Such a schema is refused
 *   where it is set, in words that say what to do, and one that is stored already still governs its
 *   writes: a right value is stored and a wrong one is refused with what is wrong.
 * @structure where a schema is set · a schema that is stored already
 * @usage pnpm exec vitest run test/unit/schema-validator-wide-schema.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 72).
 */
import { describe, expect, it, vi } from 'vitest';
import { validateSchemaItself, validateValueAgainstSchema } from '../../src/services/schema-validator.js';

/** A flat object schema with `fields` text fields and nothing else allowed. */
function flat(fields: number): Record<string, unknown> {
  const properties = Object.fromEntries(Array.from({ length: fields }, (_, i) => [`f${i}`, { type: 'string' }]));
  return { type: 'object', properties, additionalProperties: false };
}

/** The same number of fields in groups of 100, one object per group. */
function grouped(fields: number): Record<string, unknown> {
  const groups = Array.from({ length: fields / 100 }, (_, i) => [`g${i}`, flat(100)]);
  return { type: 'object', properties: Object.fromEntries(groups), additionalProperties: false };
}

describe('a schema with very many fields at one level', () => {
  it('is refused where it is set, and the refusal says what to do', () => {
    const why = validateSchemaItself(flat(2000));
    expect(why).toMatch(/too many fields/);
    expect(why).toMatch(/group/);
    expect(why).not.toMatch(/call stack/);
  });

  it('is accepted when the same fields are in groups, and with 500 fields at one level', () => {
    expect(validateSchemaItself(grouped(2000))).toBeNull();
    expect(validateSchemaItself(flat(500))).toBeNull();
  });

  it('prints nothing of the schema to the log', () => {
    const printed = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')];
    printed.forEach(p => p.mockImplementation(() => undefined));
    try {
      validateSchemaItself(flat(1500));
      expect(printed.flatMap(p => p.mock.calls)).toEqual([]);
    } finally {
      printed.forEach(p => p.mockRestore());
    }
  });

  it('still governs its writes when it is stored already', () => {
    const schema = flat(2000);
    expect(validateValueAgainstSchema({ f0: 'a', f1999: 'b' }, schema)).toEqual({ ok: true });
    const wrong = validateValueAgainstSchema({ f0: 1, other: 'x' }, schema);
    expect(wrong.ok).toBe(false);
    expect(wrong.violations?.map(v => v.schema_rule).sort()).toEqual(['additionalProperties', 'type']);
  });

  it('answers a large wrong value with one violation only', () => {
    const value = Object.fromEntries(Array.from({ length: 40_000 }, (_, i) => [`x${i}`, 'y']));
    const wrong = validateValueAgainstSchema(value, flat(2000));
    expect(wrong.ok).toBe(false);
    expect(wrong.violations).toHaveLength(1);
  });

  it('answers a schema that is not a schema as before', () => {
    const bad = validateValueAgainstSchema({}, { type: 'no-such-type' });
    expect(bad.ok).toBe(false);
    expect(bad.errors?.[0]).toMatch(/^invalid schema: /);
  });
});
