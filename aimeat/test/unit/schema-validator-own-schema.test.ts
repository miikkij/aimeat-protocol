/**
 * @file test/unit/schema-validator-own-schema.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Each schema is compiled on its own (services/schema-validator.ts): its $id is a name in
 *   that schema only, so two accounts may use one name, and a schema that is no longer cached is
 *   released from memory.
 * @usage cd aimeat && pnpm exec vitest run test/unit/schema-validator-own-schema.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The compiled schemas a cache keeps have a size together (portion 72).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65, F-d50b23e94c and F-a864c48d97).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { validateSchemaItself, validateMemoryWrite, validateValueAgainstSchema } from '../../src/services/schema-validator.js';
import type { Storage } from '../../src/storage/interface.js';

const invoice = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
  ({ type: 'object', properties: { total: { type: 'number' } }, required: ['total'], ...extra });

/** Storage where one lock governs every key. */
const lockedBy = (schemaJson: Record<string, unknown>): Storage =>
  ({ findApplicableSchema: async () => ({ keyPattern: 'invoice.', schemaJson, schemaMode: 'open' }) }) as unknown as Storage;

describe('a schema\'s $id is a name in that schema only', () => {
  it('another account\'s schema with the same $id leaves a lock working', async () => {
    const $id = 'https://alice.example/invoice';
    // Bob sets a lock of his own with alice's $id before alice's lock is compiled.
    expect(validateSchemaItself({ $id, type: 'string' })).toBeNull();
    const locked = lockedBy(invoice({ $id }));
    expect(await validateMemoryWrite('invoice.1', { total: 5 }, locked)).toEqual({ valid: true });
    expect((await validateMemoryWrite('invoice.1', { total: 'five' }, locked)).valid).toBe(false);
  });

  it('so does a $id inside the schema', () => {
    const line = (type: string) => ({ definitions: { line: { $id: 'https://alice.example/line', type } }, properties: { line: { $ref: 'https://alice.example/line' } } });
    expect(validateValueAgainstSchema({ line: 'a' }, line('string')).ok).toBe(true);
    expect(validateValueAgainstSchema({ line: 1 }, line('number')).ok).toBe(true);
    expect(validateValueAgainstSchema({ line: 'a' }, line('number')).ok).toBe(false);
  });

  it('an edited schema keeps its $id, and an edit back works', () => {
    const $id = 'https://alice.example/edited';
    for (const s of [invoice({ $id }), invoice({ $id, title: 'Invoice' }), invoice({ $id })]) {
      expect(validateSchemaItself(s)).toBeNull();
      expect(validateValueAgainstSchema({ total: 1 }, s)).toEqual({ ok: true });
    }
  });

  it('a $ref reaches no other account\'s schema', () => {
    expect(validateSchemaItself({ $id: 'https://alice.example/price', type: 'number' })).toBeNull();
    expect(validateSchemaItself({ properties: { p: { $ref: 'https://alice.example/price' } } })).toContain('can\'t resolve reference');
  });
});

describe('what stays as it was', () => {
  it('a $ref inside the schema, and one to the draft-07 schema itself', () => {
    expect(validateValueAgainstSchema({ a: 1 }, { $id: 'https://x.example/s', definitions: { n: { type: 'number' } }, properties: { a: { $ref: '#/definitions/n' } } }).ok).toBe(true);
    const holdsSchema = { properties: { s: { $ref: 'http://json-schema.org/draft-07/schema#' } } };
    expect(validateValueAgainstSchema({ s: { type: 'string' } }, holdsSchema).ok).toBe(true);
    expect(validateValueAgainstSchema({ s: { type: 'text' } }, holdsSchema).ok).toBe(false);
  });

  it('a schema that is no schema is refused in the same words, with or without $schema', () => {
    const words = 'schema is invalid: data/type must be equal to one of the allowed values, data/type must be array, data/type must match a schema in anyOf';
    expect(validateSchemaItself({ type: 'text' })).toBe(words);
    expect(validateSchemaItself({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'text' })).toBe(words);
    expect(validateSchemaItself({ $schema: 'http://json-schema.org/draft-07/schema', type: 'object' })).toBeNull();
    expect(validateSchemaItself({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'object' }))
      .toBe('no schema with key or ref "https://json-schema.org/draft/2020-12/schema"');
    expect(validateValueAgainstSchema(1, { type: 'text' }).errors).toEqual([`invalid schema: ${words}`]);
    // The check of a value names the first thing wrong, the check of a schema names them all.
    const two = { minLength: -1, maxLength: -1 };
    expect(validateValueAgainstSchema(1, two).errors).toEqual(['invalid schema: schema is invalid: data/maxLength must be >= 0']);
    expect(validateSchemaItself(two)).toBe('schema is invalid: data/maxLength must be >= 0, data/minLength must be >= 0');
    expect(validateSchemaItself('text' as never)).toBe('schema must be object or boolean');
  });
});

describe('memory', () => {
  it('a compiled schema is released when nothing uses it', async () => {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const held: Array<WeakRef<object>> = [];
    for (let i = 0; i < 40; i++) {
      const schema = invoice({ $id: `https://bob.example/${i}`, description: `n${i}` });
      expect(validateSchemaItself(schema)).toBeNull();
      held.push(new WeakRef(schema));
    }
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 5)); gc(); }
    // The last few may still stand on the stack.
    expect(held.filter(w => w.deref()).length).toBeLessThan(5);
  });

  it('large compiled schemas are kept by their size together, and not by their number alone', async () => {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const held: Array<WeakRef<object>> = [];
    // 24 schemas of one million characters: far under the 200 a cache keeps by number.
    for (let i = 0; i < 24; i++) {
      const schema = invoice({ description: `${i} `.padEnd(1_000_000, 'x') });
      expect(validateValueAgainstSchema({ total: 1 }, schema)).toEqual({ ok: true });
      held.push(new WeakRef(schema));
    }
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 5)); gc(); }
    expect(held.filter(w => w.deref()).length).toBeLessThanOrEqual(12);
    // One that left the cache is compiled again and answers the same.
    expect(validateValueAgainstSchema({ total: 'one' }, invoice({ description: '0 '.padEnd(1_000_000, 'x') })).ok).toBe(false);
  });
});
