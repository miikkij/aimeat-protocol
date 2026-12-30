/**
 * @file test/unit/cortex-manifest-own-schema.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The JSON Schemas of a cortex manifest are compiled each on its own
 *   (services/cortex-record/manifest.ts, through services/schema-validator.ts schemaCompileError): a `$id` is a
 *   name in its own schema only, and a schema is released from memory after the check. The warnings an
 *   author reads about a schema that does not compile are the same.
 * @usage cd aimeat && pnpm exec vitest run test/unit/cortex-manifest-own-schema.test.ts
 * @version-history
 *   2026-12-30 — The parser it watches is utils/read-yaml.ts, which the manifest is read with now; every
 *     assertion is as it was (security review portion 98).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as yaml from '../../src/utils/read-yaml.js';

vi.mock('../../src/utils/read-yaml.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/read-yaml.js')>();
  return { ...real, readYaml: vi.fn(real.readYaml) };
});
import { parseCortexManifest } from '../../src/services/cortex-record/manifest.js';

/** A manifest with one schema component and one action, holding these two schemas. */
const manifest = (schema: unknown, input: unknown = { type: 'object' }): string => JSON.stringify({
  apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name: 'invoices', namespace: 'alice' },
  spec: { version: '1.0.0', components: [
    { type: 'schema', name: 'invoice', key_pattern: 'invoice', apply_to: 'prefix', schema },
    { type: 'action', name: 'send', description: 'Send one', input_schema: input },
  ] },
});
const warningsOf = (schema: unknown, input?: unknown): string[] => {
  const out = parseCortexManifest(manifest(schema, input), 'alice');
  expect(out.ok, out.errors?.join('\n')).toBe(true);
  return (out.warnings ?? []).filter(w => w.includes('has issues'));
};

describe('a $id in a cortex manifest', () => {
  it('is a name in its own schema only: installed again, edited, and used by another account', () => {
    const $id = 'https://alice.example/invoice';
    for (const schema of [{ $id, type: 'object' }, { $id, type: 'object' }, { $id, type: 'object', title: 'Invoice' }, { $id, type: 'string' }]) {
      expect(warningsOf(schema)).toEqual([]);
      expect(warningsOf({ type: 'object' }, { ...schema, $id: `${$id}/input` })).toEqual([]);
    }
  });

  it('is no address for another manifest\'s $ref', () => {
    expect(warningsOf({ $id: 'https://alice.example/price', type: 'number' })).toEqual([]);
    expect(warningsOf({ properties: { p: { $ref: 'https://alice.example/price' } } })).toEqual([
      expect.stringContaining('components[0]: embedded JSON Schema has issues: can\'t resolve reference https://alice.example/price'),
    ]);
  });
});

describe('what an author reads', () => {
  const badType = 'schema is invalid: data/type must be equal to one of the allowed values, data/type must be array, data/type must match a schema in anyOf';
  it('names each schema that does not compile, in the words of before', () => {
    expect(warningsOf({ type: 'text' }, { type: 'text' })).toEqual([
      `components[0]: embedded JSON Schema has issues: ${badType}`,
      `components[1]: input_schema has issues: ${badType}`,
    ]);
    expect(warningsOf({ type: 'object', colour: 'red' })).toEqual([
      'components[0]: embedded JSON Schema has issues: strict mode: unknown keyword: "colour"',
    ]);
    expect(warningsOf({ type: 'string', format: 'colour' })).toEqual([
      'components[0]: embedded JSON Schema has issues: unknown format "colour" ignored in schema at path "#"',
    ]);
  });

  it('a pattern that can take exponential time is one error, once', () => {
    const out = parseCortexManifest(manifest({ type: 'string', pattern: '^(a+)+$' }), 'alice');
    expect(out.ok).toBe(false);
    expect(out.errors?.filter(e => e.startsWith('SCHEMA_PATTERN_UNSAFE'))).toHaveLength(1);
    expect((out.warnings ?? []).filter(w => w.includes('PATTERN_UNSAFE'))).toEqual([]);
  });
});

describe('memory', () => {
  afterEach(() => { vi.mocked(yaml.readYaml).mockClear(); });
  it('a manifest\'s schemas are released when nothing uses them', async () => {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const held: Array<WeakRef<object>> = [];
    const real = vi.mocked(yaml.readYaml).getMockImplementation() as (text: string) => { spec: { components: Array<{ schema: object }> } };
    vi.mocked(yaml.readYaml).mockImplementation(((text: string) => {
      const doc = real(text);
      held.push(new WeakRef(doc.spec.components[0].schema));
      return doc;
    }) as never);
    for (let i = 0; i < 40; i++) {
      expect(warningsOf({ $id: `https://bob.example/${i}`, type: 'object', description: `n${i}` })).toEqual([]);
      vi.mocked(yaml.readYaml).mockClear();
    }
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 5)); gc(); }
    expect(held).toHaveLength(40);
    // The last few may still stand on the stack.
    expect(held.filter(w => w.deref()).length).toBeLessThan(5);
  });
});
