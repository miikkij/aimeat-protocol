/**
 * @file test/unit/css-lint-lines.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The CSS reader of the themes (services/themes/internal/css-lint.ts) names the line of
 *   every finding, and the work it does follows the length of the sheet. The public theme reads run it.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/css-lint-lines.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84, unit E). The two work cases were red on the
 *     code before, which read the sheet from its start again for each token.
 */
import { describe, it, expect, vi } from 'vitest';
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

/**
 * The work of one run that can grow faster than the sheet: the characters of the texts it splits, and the
 * entries of the lists it goes through to find a line's property. Counted, so the machine's load changes nothing.
 */
function work(run: () => unknown): number {
  let done = 0;
  const { split } = String.prototype;
  const { flatMap } = Array.prototype;
  const texts = vi.spyOn(String.prototype, 'split').mockImplementation(function (this: string, ...args: unknown[]) {
    done += this.length;
    return Reflect.apply(split, this, args) as string[];
  });
  const lists = vi.spyOn(Array.prototype, 'flatMap').mockImplementation(function (this: unknown[], ...args: unknown[]) {
    done += this.length;
    return Reflect.apply(flatMap, this, args) as unknown[];
  });
  try { run(); return done; } finally { texts.mockRestore(); lists.mockRestore(); }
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

describe('lintCss: the work one sheet takes', () => {
  // 64 kB is the longest sheet a theme may have. Its blocks and its selectors are split a few times each.
  const TIMES = 5;

  it('follows the length of a sheet of many declarations', () => {
    const css = sheet((n) => `.a${n} { color: red; margin: 0 ${n}px; opacity: .${n % 9}; }`);
    expect(work(() => lintCss(css))).toBeLessThan(TIMES * css.length);
  });

  it('follows the length of a sheet where every declaration loads a file, and names the property of each', () => {
    const css = sheet(() => '.a{src:url(b)}');
    const loads = lintCss(css).warnings.filter((w) => w.code === 'loads');
    expect(loads.length).toBe(css.split('\n').length - 1);
    expect(loads.every((w) => w.property === 'src')).toBe(true);
    expect(work(() => lintCss(css))).toBeLessThan(TIMES * css.length);
  });
});
