/**
 * @file test/unit/hand-rolled-strings-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The hand-rolled hint of every HTML publish blanks the page script's string literals in
 *   linear time (secaudit 2026-12, portion 24, F-943ecf5717).
 *
 *   hand-rolled.ts withoutStrings ran `"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*``
 *   over the inline scripts. A quote whose literal never closes read to the end of its line (a
 *   template literal: to the end of the code) before the next quote was tried, so a script of
 *   quote-backslash pairs cost the square of its size. Measured before the fix: 128 kB took 4.4 s
 *   (backticks), 5.7 s (double quotes) and 6.2 s (single quotes). The bound is the thread CPU time
 *   (test/helpers/thread-cpu.ts). What the hint still says on ordinary pages is
 *   test/unit/hand-rolled-strings-kept.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hand-rolled-strings-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24, F-943ecf5717).
 */
import { describe, expect, it } from 'vitest';
import { handRolledFindings, withoutStrings } from '../../src/services/app/hand-rolled.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const KB = 1024;
const CEILING_MS = 200;
const rep = (unit: string, bytes: number): string => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
const page = (script: string): string => `<!DOCTYPE html><html><body><script>${script}</script></body></html>`;

describe('the hand-rolled hint reads a script of unclosed escaped literals in linear time (F-943ecf5717)', () => {
  for (const [what, unit] of [['backtick', '`\\'], ['double quote', '"\\'], ['single quote', "'\\"]] as const) {
    it(`128 kB of ${what}-backslash pairs`, () => {
      const html = page(rep(unit, 128 * KB));
      const ms = cpuMs(() => handRolledFindings(html));
      expect(ms, what).toBeLessThan(CEILING_MS);
    }, 120_000);
  }

  it('128 kB of the three kinds mixed, each unclosed', () => {
    const html = page(rep('`\\"\\\'\\', 128 * KB));
    const ms = cpuMs(() => handRolledFindings(html));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);
});

/** The pattern the one-pass reader replaces, kept here as the reference it must agree with. */
const OLD = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

describe('withoutStrings gives what the old pattern gave', () => {
  it('on code with closed, unclosed, escaped and multi-line literals', () => {
    const samples = [
      'const a = "x"; const b = \'y\'; const c = `z ${a}`;',
      'el.textContent = "Uses AudioContext"; new AudioContext();',
      'x.replace(/\'/g, \'\'); new AudioContext()',
      'const s = "a\\"b"; const t = \'it\\\'s\'; const u = `line\none`;',
      '"unclosed\nnext "closed" line',
      '`never closed \\` "inner" \'inner\'',
      '"\\\n" \'\\\r\' `\\ ` "\\',
      'fetch("/v1/memory/x").then(r => r.json()); // "comment"',
      '',
    ];
    for (const s of samples) expect(withoutStrings(s), JSON.stringify(s)).toBe(s.replace(OLD, '""'));
  });

  it('on 20 000 random strings over the characters that matter', () => {
    const alphabet = ['"', "'", '`', '\\', '\n', '\r', ' ', 'a', ' '];
    let seed = 12345;
    const next = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let k = 0; k < 20_000; k++) {
      const len = next() % 24;
      let s = '';
      for (let j = 0; j < len; j++) s += alphabet[next() % alphabet.length];
      expect(withoutStrings(s), JSON.stringify(s)).toBe(s.replace(OLD, '""'));
    }
  });
});
