/**
 * @file test/unit/json-diff-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The change list of a context's versions costs one pass over the value, whatever its shape
 *   (security review portion 72, F-d683a8286a). The comparison ran again over the whole remaining value at
 *   every level, so one pair cost its depth times its size, and the node did nothing else meanwhile. The
 *   work is counted by the reads of the value, so the test does not depend on the machine's speed. A change
 *   below the depth limit is still named, and a long key does not make the answer long.
 * @usage cd aimeat && pnpm exec vitest run test/unit/json-diff-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 72).
 */
import { describe, it, expect } from 'vitest';
import { diffJson } from '../../src/services/memory-versions/internal/diff.js';

/** `depth` nested objects around `leaf`. */
function nested(depth: number, leaf: unknown): unknown {
  let v = leaf;
  for (let i = 0; i < depth; i++) v = { a: v };
  return v;
}

/** An array of `n` equal numbers and then `last`, which counts how often an element is read. */
function counted(n: number, last: number, reads: { n: number }): number[] {
  return new Proxy([...Array.from({ length: n }, () => 1), last], {
    get(t, k, r) { if (typeof k === 'string' && /^\d+$/.test(k)) reads.n++; return Reflect.get(t, k, r) as unknown; },
  });
}

describe('the work of a change list', () => {
  it('reads each element a few times, not once for every level above it', () => {
    const reads = { n: 0 };
    const size = 1000;
    const d = diffJson(nested(60, counted(size, 1, reads)), nested(60, counted(size, 2, reads)));
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]).toMatchObject({ path: `${Array.from({ length: 60 }, () => 'a').join('.')}[${size}]`, op: 'changed', before: 1, after: 2 });
    expect(reads.n).toBeLessThan(size * 20);
  });

  it('a deep value answers in one pass, and the change is named at the depth limit', () => {
    const d = diffJson(nested(1000, [1, 2]), nested(1000, [1, 3]));
    expect(d.changes).toHaveLength(1);
    expect(d.changes[0]!.op).toBe('changed');
    expect(d.changes[0]!.path).toBe(Array.from({ length: 100 }, () => 'a').join('.'));
    // Equal below the limit: nothing to say.
    expect(diffJson(nested(1000, [1, 2]), nested(1000, [1, 2])).changes).toEqual([]);
  });

  it('a long key does not repeat whole in every line', () => {
    const key = 'k'.repeat(200_000);
    const side = (v: number) => ({ [key]: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`f${i}`, v])) });
    const d = diffJson(side(1), side(2));
    expect(d.changes).toHaveLength(100);
    expect(JSON.stringify(d).length).toBeLessThan(200_000);
  });
});

describe('use kept', () => {
  it('a field named like an object\'s own method is a field like any other', () => {
    expect(diffJson({}, { constructor: 'x' }).changes).toEqual([{ path: 'constructor', op: 'added', after: 'x' }]);
  });

  it('a list whose records only changed places says nothing', () => {
    expect(diffJson([{ id: 'a', x: 1 }, { id: 'b' }], [{ id: 'b' }, { id: 'a', x: 1 }]).changes).toEqual([]);
  });
});
