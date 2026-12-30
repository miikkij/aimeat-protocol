/**
 * @file test/unit/schema-check-bounded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One check of a value against a stored JSON schema has bounded time (security review portion
 *   98, V8-3): a schema whose definitions double is refused where it is written and answered in time where
 *   it is stored already, `uniqueItems` takes one pass and answers as Ajv does, and the schemas people use
 *   (a tree, a rich text document, a list of rows) answer as before.
 * @usage pnpm exec vitest run test/unit/schema-check-bounded.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import AjvModule from 'ajv';
import Ajv2020Module from 'ajv/dist/2020.js';
import { beforeEach, describe, expect, it } from 'vitest';
import { validateSchemaItself, validateValueAgainstSchema } from '../../src/services/schema-validator.js';
import { legacyPacingWriteRefusal } from '../../src/services/morsel/legacy-pacing-write.js';
import { runWithin } from '../../src/utils/run-within.js';
import { isCheapCheck, schemaBranchesRefusal, schemaCost, SCHEMA_NODES_MAX, SCHEMA_TOO_BRANCHED } from '../../src/utils/schema-cost.js';
import { registerUniqueItems } from '../../src/utils/unique-items.js';
import { cpuNow } from '../helpers/cpu-time.js';

type Schema = Record<string, unknown>;
type AjvClass = new (o: Record<string, unknown>) => {
  compile: (s: Schema) => ((v: unknown) => boolean) & { errors?: unknown };
  removeKeyword: (k: string) => unknown; addKeyword: (d: Record<string, unknown>) => unknown; getKeyword: (k: string) => unknown;
};
const Ajv = ((AjvModule as unknown as { default?: AjvClass }).default ?? AjvModule) as unknown as AjvClass;
const Ajv2020 = ((Ajv2020Module as unknown as { default?: AjvClass }).default ?? Ajv2020Module) as unknown as AjvClass;

const CHINESE = '我能吞下玻璃而不傷身體';
const LIMIT_MS = 4000;

const timed = <T>(fn: () => T): { out: T; ms: number } => {
  const t = cpuNow();
  const out = fn();
  return { out, ms: cpuNow() - t };
};

/** Definitions that each apply the next one twice: 2^levels checks of the same value. */
function doubled(levels: number): Schema {
  const $defs: Schema = { [`d${levels}`]: { type: 'string' } };
  for (let i = 0; i < levels; i++) {
    const next = { $ref: `#/$defs/d${i + 1}` };
    $defs[`d${i}`] = { allOf: [next, { ...next }] };
  }
  return { $ref: '#/$defs/d0', $defs };
}

/** The same doubling along the value: each level of nesting is checked twice by each of its parents. */
const doublingTree: Schema = {
  type: 'object',
  properties: { c: { allOf: [{ $ref: '#' }, { $ref: '#' }] } },
};
const nested = (levels: number): unknown => {
  let v: unknown = {};
  for (let i = 0; i < levels; i++) v = { c: v };
  return v;
};

// The time a turn of the event loop may take is shared by its checks; each test starts on a turn of its own.
beforeEach(() => new Promise<void>(resolve => { setImmediate(resolve); }));

describe('a schema whose definitions double', () => {
  it('is refused where a schema is written, saying why', () => {
    expect(validateSchemaItself(doubled(30))).toMatch(/^SCHEMA_TOO_BRANCHED: .*each \$ref/s);
    const manifest = { tools: [{ name: 'greet', inputSchema: doubled(30) }] };
    expect(legacyPacingWriteRefusal('apps.shop.tools', manifest)).toMatchObject({
      ok: false, status: 400, code: SCHEMA_TOO_BRANCHED, message: expect.stringContaining('"greet"') as string,
    });
  });

  it('is measured in one pass, whatever it would be written out', () => {
    const { out, ms } = timed(() => schemaBranchesRefusal(doubled(5000)));
    expect(out?.code).toBe(SCHEMA_TOO_BRANCHED);
    expect(ms).toBeLessThan(1000);
  });

  it('that was stored before keeps being read: a value is answered in time', () => {
    const { out, ms } = timed(() => validateValueAgainstSchema('hello', doubled(30)));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(out.ok).toBe(false);
    expect(out.violations?.[0]).toMatchObject({ path: '/', schema_rule: 'check_undecided' });
  });

  it('is answered in time too when it hides behind a $id of its own', () => {
    const { $defs, $ref } = doubled(30);
    const inner = { $id: 'https://example.test/inner', $defs, allOf: [{ $ref }] };
    const schema = { $defs: { inner }, allOf: [{ $ref: 'https://example.test/inner' }] };
    const { out, ms } = timed(() => validateValueAgainstSchema('hello', schema));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(out.violations?.[0]?.schema_rule).toBe('check_undecided');
  });

  it('is answered in time when it doubles with the depth of the value', () => {
    expect(validateSchemaItself(doublingTree)).toBeNull();
    expect(validateValueAgainstSchema(nested(8), doublingTree).ok).toBe(true);
    const { out, ms } = timed(() => validateValueAgainstSchema(nested(40), doublingTree));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(out.violations?.[0]?.schema_rule).toBe('check_undecided');
  });

  it('is stopped also while it matches slow patterns', () => {
    const schema = { ...doubled(26), $defs: { ...(doubled(26).$defs as Schema), d26: { type: 'string', pattern: '^(a+)+$' } } };
    const { out, ms } = timed(() => validateValueAgainstSchema(`${'a'.repeat(40)}!`, schema));
    expect(ms).toBeLessThan(LIMIT_MS);
    expect(out.ok).toBe(false);
  });

  it('does not hold the node for a whole batch of values', async () => {
    const schema = doubled(31);
    const { ms } = timed(() => {
      for (let i = 0; i < 200; i++) expect(validateValueAgainstSchema(`row ${i}`, schema).ok).toBe(false);
    });
    expect(ms).toBeLessThan(10_000);
    // A schema of another person is checked in the same turn, and this one again in the next.
    expect(validateValueAgainstSchema({ n: 1 }, { type: 'object', properties: { n: { type: 'number' } } }).ok).toBe(true);
    await new Promise<void>(resolve => { setImmediate(resolve); });
    expect(validateValueAgainstSchema('row', schema).violations?.[0]?.schema_rule).toBe('check_undecided');
  }, 30_000);
});

describe('schemas of ordinary use', () => {
  const tree: Schema = {
    type: 'object', required: ['name'], additionalProperties: false,
    properties: { name: { type: 'string', maxLength: 200 }, children: { type: 'array', items: { $ref: '#' } } },
  };
  const richText: Schema = {
    $defs: {
      block: { anyOf: [{ $ref: '#/$defs/paragraph' }, { $ref: '#/$defs/list' }, { $ref: '#/$defs/quote' }] },
      paragraph: { type: 'object', required: ['type', 'text'], properties: { type: { const: 'p' }, text: { type: 'string' } } },
      list: { type: 'object', required: ['type', 'items'], properties: { type: { const: 'ul' }, items: { type: 'array', items: { $ref: '#/$defs/block' } } } },
      quote: { type: 'object', required: ['type', 'blocks'], properties: { type: { const: 'q' }, blocks: { type: 'array', items: { $ref: '#/$defs/block' } } } },
    },
    type: 'array', items: { $ref: '#/$defs/block' },
  };

  it('a tree is taken and checks its values, Chinese text included', () => {
    expect(validateSchemaItself(tree)).toBeNull();
    const branch = (depth: number): unknown => ({ name: CHINESE, ...(depth ? { children: [branch(depth - 1), branch(depth - 1)] } : {}) });
    expect(validateValueAgainstSchema(branch(10), tree).ok).toBe(true);
    const wrong = validateValueAgainstSchema({ name: CHINESE, children: [{ name: 5 }] }, tree);
    expect(wrong.violations).toEqual([expect.objectContaining({ path: '/children/0/name', schema_rule: 'type' })]);
  });

  it('a rich text document of two thousand blocks is taken', () => {
    expect(validateSchemaItself(richText)).toBeNull();
    const doc = Array.from({ length: 2000 }, (_, i) => (i % 5
      ? { type: 'p', text: `${CHINESE} ${i}` }
      : { type: 'ul', items: [{ type: 'q', blocks: [{ type: 'p', text: 'مرحبا' }] }] }));
    expect(validateValueAgainstSchema(doc, richText)).toEqual({ ok: true });
  });

  it('a definition used by eight hundred fields is taken', () => {
    const address = { type: 'object', properties: { street: { type: 'string' }, city: { type: 'string' }, zip: { type: 'string', pattern: '^[0-9]{5}$' } } };
    const schema = { type: 'object', $defs: { address }, properties: Object.fromEntries(Array.from({ length: 800 }, (_, i) => [`a${i}`, { $ref: '#/$defs/address' }])) };
    expect(schemaCost(schema).nodes).toBeLessThan(SCHEMA_NODES_MAX / 10);
    expect(validateSchemaItself(schema)).toBeNull();
    expect(validateValueAgainstSchema({ a1: { street: 'Main', zip: '00100' } }, schema).ok).toBe(true);
    expect(validateValueAgainstSchema({ a1: { zip: 'x' } }, schema).violations?.[0]).toMatchObject({ path: '/a1/zip', schema_rule: 'pattern' });
  });

  it('a value of a megabyte is checked to the end', () => {
    const row = { type: 'object', required: ['id'], properties: { id: { type: 'integer' }, title: { type: 'string', maxLength: 500 }, at: { type: 'string', format: 'date-time' } } };
    const rows = Array.from({ length: 10_000 }, (_, id) => ({ id, title: `${CHINESE} ${id}`, at: '2026-12-30T10:00:00Z' }));
    expect(validateValueAgainstSchema(rows, { type: 'array', items: row }).ok).toBe(true);
    rows[9_999].title = 5 as unknown as string;
    expect(validateValueAgainstSchema(rows, { type: 'array', items: row }).violations?.[0]).toMatchObject({ path: '/9999/title' });
  });

  it('a small record needs no time limit', () => {
    const schema: Schema = {
      type: 'object', required: ['title', 'status'],
      properties: {
        title: { type: 'string', maxLength: 200 }, status: { enum: ['open', 'done'] }, at: { type: 'string', format: 'date-time' },
        mail: { type: 'string', pattern: '^[^@ ]+@[^@ ]+$' }, tags: { type: 'array', uniqueItems: true, items: { type: 'string' } },
      },
    };
    const record = { title: CHINESE, status: 'open', at: '2026-12-30T10:00:00Z', mail: 'alice@example.test', tags: ['a', 'b'] };
    expect(isCheapCheck(schemaCost(schema), record)).toBe(true);
    expect(validateValueAgainstSchema(record, schema)).toEqual({ ok: true });
    validateValueAgainstSchema(record, schema);
    const { ms } = timed(() => { for (let i = 0; i < 2000; i++) validateValueAgainstSchema(record, schema); });
    if (process.env.SHOW_MS) console.log(`small record: ${(ms / 2000).toFixed(4)} ms a check`);
    // A time limit on each would be 400 ms of the timer alone.
    expect(ms).toBeLessThan(400);
  });
});

describe('uniqueItems', () => {
  it('takes one pass over a long list of lists', () => {
    const list: unknown[] = Array.from({ length: 40_000 }, (_, i) => [i]);
    const schema = { type: 'array', uniqueItems: true };
    const { out, ms } = timed(() => validateValueAgainstSchema(list, schema));
    expect(out.ok).toBe(true);
    expect(ms).toBeLessThan(1500);
    list.push([7]);
    expect(validateValueAgainstSchema(list, schema).violations?.[0]).toMatchObject({ schema_rule: 'uniqueItems', params: { i: 40_000, j: 7 } });
  });

  const lists: unknown[][] = [
    [], [1], [1, 1], [1, '1'], [1, 2, 1, 2], ['a', 'b', 'a'], [CHINESE, 'b', CHINESE], [null, null], [null, 0, false, ''],
    [{ a: 1, b: 2 }, { b: 2, a: 1 }], [{ a: 1 }, { a: 1, b: undefined }], [{ a: 1 }, { a: 2 }], [[1, 2], [2, 1]], [[1, [2]], [1, [2]]],
    [[1], 1, [1]], [NaN, NaN], [0, -0], [[], {}], [{}, {}], ['[1]', [1]], ['{"a":1}', { a: 1 }], [{ a: '1' }, { a: 1 }],
    [true, true], [1, 1.0, 2, 2], [['a,b'], ['a', 'b']], [{ 'a:1': 1 }, { a: '1:1' }], [3, 'x', 3, 'x', { a: 1 }],
  ];
  const schemas: Schema[] = [
    { type: 'array', uniqueItems: true },
    { type: 'array', uniqueItems: false },
    { type: 'array', uniqueItems: true, items: { type: 'string' } },
    { type: 'array', uniqueItems: true, items: { type: 'number' } },
    { type: 'array', uniqueItems: true, items: { type: 'integer' }, maxItems: 1 },
    { type: 'array', uniqueItems: true, items: { type: ['string', 'null'] }, minItems: 4 },
    { type: 'array', uniqueItems: true, items: { type: 'object' } },
    { type: 'array', uniqueItems: true, items: { type: ['object', 'string'] }, contains: { type: 'number' } },
    { type: 'array', uniqueItems: true, items: { type: 'boolean' } },
    { type: 'array', uniqueItems: true, items: {} },
  ];
  it.each([['draft 7', Ajv], ['2020-12', Ajv2020]] as const)('gives the answer, the words and the order of the library (%s)', (_name, Kind) => {
    for (const allErrors of [true, false]) {
      // Strict, as the node's validators are; nothing is logged.
      const theirs = new Kind({ allErrors, logger: false });
      const ours = new Kind({ allErrors, logger: false });
      registerUniqueItems(ours);
      const draft7 = Kind === Ajv ? [{ type: 'array', uniqueItems: true, items: [{ type: 'number' }], additionalItems: false }] : [];
      for (const schema of [...schemas, ...draft7]) {
        const a = theirs.compile(schema);
        const b = ours.compile(schema);
        for (const list of lists) {
          const wanted = a(list);
          const got = b(list);
          const where = JSON.stringify({ allErrors, schema, list });
          expect(got, where).toBe(wanted);
          expect(b.errors ?? null, where).toEqual(a.errors ?? null);
        }
      }
    }
  });
});

describe('runWithin', () => {
  it('gives the value, throws what the function throws, and stops one that does not end', () => {
    expect(runWithin(() => ({ text: CHINESE }), 200)).toEqual({ value: { text: CHINESE } });
    expect(() => runWithin(() => { throw new RangeError('own'); }, 200)).toThrow(RangeError);
    const { out, ms } = timed(() => runWithin(() => { for (;;) { /* never ends */ } }, 50));
    expect(out).toBeNull();
    expect(ms).toBeLessThan(2000);
    expect(runWithin(() => 1, 200)).toEqual({ value: 1 });
  });
});
