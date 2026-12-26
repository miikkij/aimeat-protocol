/**
 * @file test/unit/css-lint-lines.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CSS reader of the themes (services/themes/internal/css-lint.ts) names the line of
 *   every finding, and the time it takes follows the length of the sheet. The public theme reads run it.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/css-lint-lines.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84, unit E). The two time cases were red on the
 *     code before: about 0.5 s and 3 s for one sheet of 64 kB.
 */
import { describe, it, expect } from 'vitest';
import { lintCss } from '../../src/services/themes/internal/css-lint.js';

/** A sheet as long as a theme may have (64 kB), of one line repeated with its number in it. */
function sheet(line: (n: number) => string): string {
  let css = '';
  for (let n = 0; ; n++) {
    const next = `${line(n)}\n`;
    if (css.length + next.length > 64 * 1024) return css;
    css += next;
  }
}

/** The shortest of three runs, so that another process on the machine does not decide the answer. */
function shortestMs(run: () => unknown): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const from = performance.now();
    run();
    best = Math.min(best, performance.now() - from);
  }
  return best;
}

describe('lintCss: the line of a finding', () => {
  it('is the line in the text as it was written, after comments, quoted texts and empty lines', () => {
    const css = [
      '/* a comment', '   on two lines */', '@import "a.css";', '',
      '.a {', '  content: "a { b";', '  opacity: 0.1;', '  background: url(x.png);', '}',
      '@media (min-width: 10px) {', '  .b { width: 0; color: red }', '}',
    ].join('\n');
    expect(lintCss(css).warnings.map((w) => [w.line, w.code, w.property])).toEqual([
      [3, 'loads', undefined], [7, 'hides', 'opacity'], [8, 'loads', 'background'], [11, 'hides', 'width'], [11, 'literal-colour', 'color'],
    ]);
    expect(lintCss(css).rules.map((r) => r.line)).toEqual([5, 11]);
    expect(lintCss('.a { color: red }\n\n.b { nonsense }').error?.line).toBe(3);
    expect(lintCss('.a { color: red }\n}').error?.line).toBe(2);
  });

  it('is the same as a count of the line breaks before it, on every line of a long sheet', () => {
    const css = sheet((n) => `.a${n} { opacity: 0.1 }`);
    const lines = css.split('\n').length - 1;
    expect(lintCss(css).warnings.map((w) => w.line)).toEqual(Array.from({ length: lines }, (_, i) => i + 1));
  });
});

describe('lintCss: the time one sheet takes', () => {
  // 64 kB is the longest sheet a theme may have. The reader takes about 10 ms for it, and 250 ms leaves
  // room for a slow machine and stays under the 400 ms that a count from the start for each token took.
  const MOST_MS = 250;

  it('stays short for a sheet of many declarations', () => {
    const css = sheet((n) => `.a${n} { color: red; margin: 0 ${n}px; opacity: .${n % 9}; }`);
    expect(shortestMs(() => lintCss(css))).toBeLessThan(MOST_MS);
  });

  it('stays short for a sheet where every declaration loads a file, and names the property of each', () => {
    const css = sheet(() => '.a{src:url(b)}');
    const loads = lintCss(css).warnings.filter((w) => w.code === 'loads');
    expect(loads.length).toBe(css.split('\n').length - 1);
    expect(loads.every((w) => w.property === 'src')).toBe(true);
    expect(shortestMs(() => lintCss(css))).toBeLessThan(MOST_MS);
  });
});
