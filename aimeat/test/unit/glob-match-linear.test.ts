/**
 * @file test/unit/glob-match-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A data map family and a consent's `domain:` glob are matched in time linear in the key
 *   times the glob, and answer what they answered before (secaudit 2026-12, portion 25, the
 *   coherence review's C2).
 *
 *   familyMatches (services/dataproduct/sources-memory.ts) and globMatchSimple
 *   (storage/pattern-utils.ts) turned each `*` into `.*` and ran the result as a backtracking
 *   RegExp: a data map row `a*a*a*a*a*a*b` against a key of 100 `a` took 5.3 s, and an app owner
 *   writes both. The workflow engine already walked a glob over a string once (globToRegExp in
 *   services/workflow/signal-eval.ts); the walk moved to utils/glob-match.ts and all three use it.
 *   The reference half compares each with the RegExp it replaced, on 20 000 random cases.
 * @usage cd aimeat && pnpm exec vitest run test/unit/glob-match-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, coherence review C2).
 */
import { describe, expect, it } from 'vitest';
import { familyMatches } from '../../src/services/dataproduct/sources-memory.js';
import { globMatchSimple } from '../../src/storage/pattern-utils.js';
import { globToRegExp } from '../../src/services/workflow/signal-eval.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const CEILING_MS = 200;

describe('a glob of many stars against a key that almost matches (C2)', () => {
  it('a data map family', () => {
    let hit: boolean | undefined;
    const ms = cpuMs(() => { hit = familyMatches('a*a*a*a*a*a*b', 'a'.repeat(100)); });
    expect(hit).toBe(false);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);

  it('a consent domain glob against a node id', () => {
    let hit: boolean | undefined;
    const ms = cpuMs(() => { hit = globMatchSimple('*a*a*a*a*a*a*b', 'a'.repeat(60)); });
    expect(hit).toBe(false);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 300_000);
});

/** The RegExps the two matchers built before, kept as the reference they must agree with. */
function oldFamily(what: string, key: string): boolean {
  const family = (what ?? '').trim().split(/\s+/)[0] ?? '';
  if (!family) return false;
  if (!/[*<{]/.test(family)) return key === family || key.startsWith(`${family}.`);
  const re = family.split(/(\*+|<[^>]*>|\{[^}]*\})/).map(part => {
    if (/^\*+$/.test(part)) return '.*';
    if (/^<[^>]*>$|^\{[^}]*\}$/.test(part)) return '[^.]+';
    return part.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${re}(\\..*)?$`).test(key);
}
function oldSimple(pattern: string, value: string): boolean {
  return new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(value);
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s >>> 8; };
}

describe('the answers are the ones the RegExps gave', () => {
  it('on the forms a data map writes and the globs a consent names', () => {
    const fam: Array<[string, string]> = [
      ['news.<date>.*', 'news.2026-12-17.a'], ['news.<date>.*', 'news.2026-12-17'], ['news.<date>.*', 'news..a'],
      ['items.{id}', 'items.x'], ['items.{id}', 'items.x.y'], ['items.{id}', 'items.'], ['crm.*', 'crm.a.b'], ['crm.*', 'crm'],
      ['items', 'items'], ['items', 'items.x'], ['items', 'itemsx'], ['a*b', 'a\nb'], ['a*', 'a.b\nc'], ['x.<id>', 'x.a\nb'],
      ['  crm.* rest of the line', 'crm.a'], ['', 'x'], ['a.(b)+[c]', 'a.(b)+[c]'], ['*', ''],
    ];
    for (const [w, k] of fam) expect([w, k, familyMatches(w, k)]).toEqual([w, k, oldFamily(w, k)]);
    const sim: Array<[string, string]> = [
      ['*.health-network.fi', 'clinic.health-network.fi'], ['*.health-network.fi', 'health-network.fi'],
      ['aimeat-*-001-*', 'aimeat-fi-001-genesis'], ['*', ''], ['*', 'a\nb'], ['a.b', 'axb'], ['**', 'x'], ['(x)', '(x)'],
    ];
    for (const [p, v] of sim) expect([p, v, globMatchSimple(p, v)]).toEqual([p, v, oldSimple(p, v)]);
  });

  it('on 20 000 random globs and keys', () => {
    const next = seeded(42);
    const gch = ['a', 'b', '.', '*', '*', '<x>', '{y}', '\n', '-', '<', '>', '{', '}'];
    const kch = ['a', 'b', '.', '\n', '-', ' '];
    for (let n = 0; n < 20_000; n++) {
      let glob = ''; let key = '';
      for (let i = next() % 7; i > 0; i--) glob += gch[next() % gch.length];
      for (let i = next() % 9; i > 0; i--) key += kch[next() % kch.length];
      expect([glob, key, familyMatches(glob, key)]).toEqual([glob, key, oldFamily(glob, key)]);
      const plain = glob.replace(/<x>|\{y\}/g, 'a');
      expect([plain, key, globMatchSimple(plain, key)]).toEqual([plain, key, oldSimple(plain, key)]);
    }
  });

  it('the workflow glob keeps its answers', () => {
    expect(globToRegExp('article.*').test('article.1')).toBe(true);
    expect(globToRegExp('article.*').test('article.1\n')).toBe(false);
    expect(globToRegExp('a**b').test('axxb')).toBe(true);
    expect(globToRegExp('a*b').test('ac')).toBe(false);
  });
});
