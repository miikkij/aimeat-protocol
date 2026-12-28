/**
 * @file test/unit/js-comments.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description withoutJsComments (src/utils/js-comments.ts): comments go, and code beside a string, a
 *   template or a regular expression literal that looks like a comment stays.
 * @usage cd aimeat && pnpm exec vitest run test/unit/js-comments.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { withoutJsComments } from '../../src/utils/js-comments.js';

describe('JavaScript without its comments', () => {
  it('takes out line and block comments', () => {
    expect(withoutJsComments('a(); // gone()\nb();')).toBe('a(); \nb();');
    expect(withoutJsComments('a(/* gone() */);/** gone()\n * gone() */b();')).toBe('a( ); b();');
    expect(withoutJsComments("const s = `x ${ y /* gone() */ + '}' } z`; // gone()")).toBe("const s = `x ${ y   + '}' } z`; ");
    expect(withoutJsComments('const half = n / 2; // gone()')).toBe('const half = n / 2; ');
  });

  it.each([
    "f('https://node.test/a'); used();",
    'f("a /* b"); used(); g("*/");',
    'const u = `https://${host}/a`; used();',
    'const u = `${on ? `https://${host}` : "//"}/x`; used();',
    "const u = `${{ a: 1 }.a}//b`; used();",
    "const q = s.replace(/[/*]/g, ''); used(); /'/.test(s);",
    'const q = s.split(/\\/\\//); used();',
    'return /https?:\\/\\//.test(s) && used();',
    'if (s) /\\//.test(s); used();',
    'const r = a / b; used(c / d);',
    "const s = 'it\\'s //'; used();",
    'used(); /* never closed',
    "used('no end\nused();",
  ])('leaves the code as it is: %s', code => {
    expect(withoutJsComments(code)).toBe(code);
  });

  // A reader that starts over at each mark needs minutes for these, and the runner's own timeout ends it.
  it.each(['=/[', '/* ','`${', "'"])('reads a long script of open marks to its end: %s', mark => {
    const code = mark.repeat(200_000);
    expect(withoutJsComments(code) === code).toBe(true);
  });
});
