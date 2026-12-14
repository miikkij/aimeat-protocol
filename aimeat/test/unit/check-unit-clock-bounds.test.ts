/**
 * @file test/unit/check-unit-clock-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Proof that `pnpm check:unit-clock-bounds` finds a unit test that asserts an upper bound on
 *   real elapsed time, on the texts that went red in the parallel unit run (workflow-integrity.test.ts
 *   and html-script-blocks-linear.test.ts before 2026-12-14), and stays quiet for a clock difference
 *   passed as data, a lower bound, a bound on thread CPU time or on a work counter, a comment and a
 *   string fixture.
 * @usage cd aimeat && pnpm exec vitest run test/unit/check-unit-clock-bounds.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-14 -- Initial, with the gate (wish-ep-vakaiden-testien-juurisyy-kelloon-sidotut-aikarajat-pois-).
 */
import { describe, it, expect } from 'vitest';
import { clockBoundFindings, compareWithAllowed, allowedKey } from '../../scripts/check-unit-clock-bounds.js';

const lines = (source: string): number[] => clockBoundFindings('test/unit/x.test.ts', source).map(f => f.line);

describe('check:unit-clock-bounds findings', () => {
  it('finds the three bounds workflow-integrity.test.ts had before 2026-12-14', () => {
    const old = [
      '    const t = Date.now();',
      '    const m = metricsFromEvents(oneStep as never, [run(1), run(2)]);',
      '    expect(Date.now() - t).toBeLessThan(1000);',
      '  const BOUND_MS = 5000;',
      "  it('saves and checks within the bound', async () => {",
      '    let t = Date.now();',
      "    const saved = await save('heavy', heavy());",
      '    const saveMs = Date.now() - t;',
      '    expect(saveMs).toBeLessThan(BOUND_MS);',
      '    t = Date.now();',
      "    const report = await checkWorkflow({ storage, config }, OWNER, 'alice', 'heavy', { mayRead: readsNone });",
      '    expect(Date.now() - t).toBeLessThan(BOUND_MS);',
      '  });',
    ].join('\n');
    expect(clockBoundFindings('test/unit/workflow-integrity.test.ts', old).map(f => f.line)).toEqual([3, 9, 12]);
  });

  it('finds the per-reader ceiling html-script-blocks-linear.test.ts had before 2026-12-14', () => {
    const old = [
      'for (const [shape, html] of Object.entries(HOSTILE)) {',
      '  const start = performance.now();',
      '  try { read(html); } catch { /* the time is what this measures */ }',
      '  const ms = performance.now() - start;',
      '  expect(ms, `${name} on ${shape}`).toBeLessThan(ceiling);',
      '}',
    ].join('\n');
    expect(lines(old)).toEqual([5]);
  });

  it('follows a timing helper: an expression body, a block, an async one and a returned object', () => {
    expect(lines('const timed = (fn: () => void) => { const t0 = performance.now(); fn(); return performance.now() - t0; };\nexpect(timed(() => run())).toBeLessThan(100);')).toEqual([2]);
    expect(lines('async function timed(html: string): Promise<number> {\n  const s = Date.now();\n  await lint(html);\n  return Date.now() - s;\n}\nconst ms = await timed(page);\nexpect(ms).toBeLessThan(1_500);')).toEqual([7]);
    expect(lines('function timed<T>(fn: () => T) { const t0 = performance.now(); const value = fn(); const ms = performance.now() - t0; return { ms, value }; }\nconst { ms } = timed(() => scan(x));\nexpect(ms).toBeLessThan(500);\nexpect(timed(() => scan(y)).ms).toBeLessThan(500);')).toEqual([3, 4]);
  });

  it('finds every other upper-bound form', () => {
    expect(lines('const t = performance.now(); work(); expect(performance.now() - t).toBeLessThanOrEqual(50);')).toEqual([1]);
    expect(lines('const t = Date.now(); work(); expect(Date.now() - t < 200).toBe(true);')).toEqual([1]);
    expect(lines('const t = Date.now(); work(); assert.ok(Date.now() - t < 200);')).toEqual([1]);
    expect(lines('const t = Date.now(); work(); assert((Date.now() - t) / 1000 < 2);')).toEqual([1]);
    expect(lines('const t = process.hrtime.bigint(); work(); expect(Number(process.hrtime.bigint() - t) / 1e6).toBeLessThan(10);')).toEqual([1]);
    expect(lines('const t = process.hrtime(); work(); const [s] = process.hrtime(t); expect(s).toBeLessThan(1);')).toEqual([1]);
    expect(lines('const t0 = performance.now(); work(); const cold = performance.now() - t0;\nexpect(cold.toFixed(0) as unknown as number).toBeLessThan(9);')).toEqual([2]);
  });

  it('stays quiet for a clock difference as data, a lower bound, CPU time, a counter, a comment and a fixture', () => {
    const fine = [
      "const r = scoreTrust({ lastSeen: Date.now() - 86_400_000 });",
      'expect(r.score).toBeLessThanOrEqual(100);',
      'const t0 = Date.now();',
      'await takeLock(pool(), 300);',
      'expect(Date.now() - t0).toBeGreaterThanOrEqual(250);',
      "const ms = cpuMs(() => stripTrailingSlashes(hostile));",
      'expect(ms).toBeLessThan(1000);',
      'const s = threadCpuMs(); work(); expect(threadCpuMs() - s).toBeLessThan(50);',
      'expect(matcher.states).toBeLessThanOrEqual(MATCH_MAX_STATES);',
      '// expect(Date.now() - t).toBeLessThan(1000) was the old code',
      "const fixture = 'expect(Date.now() - t).toBeLessThan(1000)';",
      "const token = { iat_ms: Date.now(), exp: Date.now() + 60_000 };",
      'expect(token.exp - token.iat_ms).toBeLessThan(120_000);',
    ].join('\n');
    expect(clockBoundFindings('test/unit/x.test.ts', fine)).toEqual([]);
  });

  it('ALLOWED covers a finding by file and text, and an entry no finding uses is stale', () => {
    const found = clockBoundFindings('test/unit/x.test.ts', 'const t = Date.now(); work(); expect(Date.now() - t).toBeLessThan(5);');
    expect(allowedKey(found[0]!)).toBe('test/unit/x.test.ts:expect(Date.now() - t).toBeLessThan(5)');
    expect(compareWithAllowed(found, { [allowedKey(found[0]!)]: 'a reason' }).fresh).toEqual([]);
    expect(compareWithAllowed([], { 'test/unit/x.test.ts:expect(Date.now() - t).toBeLessThan(5)': 'a reason' }).stale)
      .toEqual(['test/unit/x.test.ts:expect(Date.now() - t).toBeLessThan(5)']);
  });
});
