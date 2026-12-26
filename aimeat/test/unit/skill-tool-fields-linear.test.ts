/**
 * @file test/unit/skill-tool-fields-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The tool-field check a skill bound to an app meets at publish (and again on the app's
 *   freshness answer) reads a Markdown file in time that grows with the file's size, not with its
 *   square: a file of nested or unclosed `<tool>{` openings is read in a number of steps bounded by a
 *   small multiple of its length, and the calls a guide writes are still read as before.
 * @version-history
 *   v1.0.1 — 2026-12-26 — The bound counts the steps callFieldsIn reports (`stats`) and reads the field
 *     pattern's form, not the milliseconds the read took (check:unit-clock-bounds).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 70, F-8d8f6180fd).
 */
import { describe, expect, it } from 'vitest';
import { callFieldsIn, FIELD_KEY_RE } from '../../src/services/skill/tool-fields.js';

/**
 * Steps per character of the text. callFieldsIn counts one step per call the pattern finds (at most
 * one per character) and one per character of a call's input it splits; the inputs it splits never
 * overlap, because a call inside another call's braces is skipped. So steps <= 2 * text.length.
 *
 * The old read (origin/main before v1.0.2, `braced(text, open)` per call) scanned from each opening
 * brace to its close or to the end of the text. Counted the same way, `a{` x 50 000 costs about
 * 50 000 * 50 000 = 2.5e9 character steps (every opening scans to the end), and `a{x,` x 30 000 then
 * `}` x 30 000 costs about 30 000 * 75 000 = 2.25e9 (every opening scans to its own close past the
 * rest), both far above 2 * text.length (2e5 and 2.4e5).
 */
const STEPS_PER_CHAR = 2;

function counted(text: string, tool: string): { fields: string[]; steps: number } {
  const stats = { steps: 0 };
  const fields = callFieldsIn(text, tool, undefined, stats);
  return { fields, steps: stats.steps };
}

describe('the tool-field check reads a file in linear time', () => {
  it('a file of unclosed openings is read in linear steps', () => {
    const text = 'a{'.repeat(50_000);
    const { fields, steps } = counted(text, 'a');
    expect(fields).toEqual([]);
    expect(steps).toBeLessThanOrEqual(STEPS_PER_CHAR * text.length);
  }, 60_000);

  it('a file of nested closed calls is read in linear steps', () => {
    const text = 'a{x,'.repeat(30_000) + '}'.repeat(30_000);
    const { fields, steps } = counted(text, 'a');
    expect(fields).toEqual(['x']);
    expect(steps).toBeLessThanOrEqual(STEPS_PER_CHAR * text.length);
  }, 60_000);

  it('a call with a long run of spaces after a name is read in linear steps', () => {
    const text = `a{x${' '.repeat(200_000)}y, z }`;
    const { fields, steps } = counted(text, 'a');
    expect(fields).toEqual(['z']);
    expect(steps).toBeLessThanOrEqual(STEPS_PER_CHAR * text.length);
    // The old cost of this input was in the field pattern, not in the scan: `\s*\??\s*` let the
    // engine split a run of n spaces between two `\s*` in n ways at each start, the square of n.
    // A step count cannot see backtracking, so the pattern's form is read: no two runs of spaces
    // with only an optional `?` between them.
    expect(FIELD_KEY_RE.source).not.toContain('\\s*\\??\\s*');
    expect(FIELD_KEY_RE.exec('x' + ' '.repeat(10) + 'y')).toBeNull();
    expect(FIELD_KEY_RE.exec(' sessionId ? ')?.[1]).toBe('sessionId');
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
