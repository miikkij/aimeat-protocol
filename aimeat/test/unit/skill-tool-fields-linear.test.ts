/**
 * @file test/unit/skill-tool-fields-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool-field check a skill bound to an app meets at publish (and again on the app's
 *   freshness answer) reads a Markdown file in time that grows with the file's size, not with its
 *   square: a file of nested or unclosed `<tool>{` openings finishes within a fixed budget, and the
 *   calls a guide writes are still read as before.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-8d8f6180fd).
 */
import { describe, expect, it } from 'vitest';
import { callFieldsIn } from '../../src/services/skill/tool-fields.js';

/** A budget far above the linear read of these inputs and far below the old quadratic read. */
const BUDGET_MS = 500;

function timed(fn: () => unknown): number {
  const t0 = performance.now();
  fn();
  return performance.now() - t0;
}

describe('the tool-field check reads a file in linear time', () => {
  it('a file of unclosed openings finishes within the budget', () => {
    const text = 'a{'.repeat(50_000);
    let fields: string[] = [];
    const ms = timed(() => { fields = callFieldsIn(text, 'a'); });
    expect(fields).toEqual([]);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a file of nested closed calls finishes within the budget', () => {
    const text = 'a{x,'.repeat(30_000) + '}'.repeat(30_000);
    let fields: string[] = [];
    const ms = timed(() => { fields = callFieldsIn(text, 'a'); });
    expect(fields).toEqual(['x']);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a call with a long run of spaces after a name finishes within the budget', () => {
    const text = `a{x${' '.repeat(200_000)}y, z }`;
    let fields: string[] = [];
    const ms = timed(() => { fields = callFieldsIn(text, 'a'); });
    expect(fields).toEqual(['z']);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 60_000);
});

describe('the calls a guide writes are read as before', () => {
  it('reads each call, skips an unclosed one, and reads a call that follows it', () => {
    const text = 'Start with `claim_heartbeat { id: "c", session: "s" }`.\n'
      + 'A sketch that never closes: claim_heartbeat { area, \n'
      + 'and later claim_heartbeat { note: { why: "x" }, sessionId? }';
    expect(callFieldsIn(text, 'claim_heartbeat').sort()).toEqual(['id', 'note', 'session', 'sessionId']);
  });

  it('reads two calls of one tool in the same file, and a call written with a backtick before the brace', () => {
    const text = 'open { a }, then later `open` { b: [1, 2] } and open{c}';
    expect(callFieldsIn(text, 'open').sort()).toEqual(['a', 'b', 'c']);
  });
});
