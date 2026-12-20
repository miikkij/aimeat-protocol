/**
 * @file test/unit/check-docs-a11y.test.ts
 * @description Proof that `pnpm check:docs-a11y` sees what it is for: an image with no text
 *   alternative, in Markdown and in HTML, and a heading that skips a level; and that it leaves alone
 *   what only looks like one (a fenced code block, inline code, an image with alt text, a heading one
 *   level down).
 * @usage pnpm exec vitest run test/unit/check-docs-a11y.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { findingsIn } from '../../scripts/check-docs-a11y.js';

describe('check:docs-a11y', () => {
  it('finds an image without alt text, in Markdown and in HTML', () => {
    const found = findingsIn('x.md', '# Title\n\n![](shot.png)\n\n<img src="a.png">\n');
    expect(found).toEqual([
      'x.md | image without alt text | shot.png',
      'x.md | image without alt text | a.png',
    ]);
  });

  it('finds a heading that skips a level', () => {
    expect(findingsIn('x.md', '# Title\n\n### Too deep\n')).toEqual(['x.md | heading skips from h1 to h3 | Too deep']);
  });

  it('leaves alone code, inline code, alt text and headings one level down', () => {
    const text = '# Title\n\n## Part\n\n### Detail\n\n![A screenshot of Home](home.png)\n\n'
      + '<img src="b.png" alt="Home">\n\nWrite `<img>` and `![](x)` like this.\n\n```md\n#### code\n![](in-code.png)\n```\n';
    expect(findingsIn('x.md', text)).toEqual([]);
  });
});
