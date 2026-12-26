/**
 * @file test/unit/welcome-mat-private-block.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The private interview answers never stay in a stored welcome page, however the person's AI
 *   closed the block that holds them (services/welcome/mat-parse.ts takeProfileBlock): the block ends
 *   where a browser ends it, and a block that nothing ends reaches to the end of the page.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, unit 9).
 */
import { describe, expect, it } from 'vitest';
import { takeProfileBlock } from '../../src/services/welcome/mat-parse.js';

const ANSWERS = '{"age":"42"}';
const page = (close: string) => `<html><body><h1>Hi</h1><script type="application/json" id="aimeat-profile">${ANSWERS}${close}<p>after</p></body></html>`;

describe('the private block of a welcome page', () => {
  it('is taken out whichever end tag a browser accepts', () => {
    for (const close of ['</script>', '</script >', '</script\n>', '</SCRIPT/>', '</script type="application/json">']) {
      const { html, profile } = takeProfileBlock(page(close));
      expect(html, close).toBe('<html><body><h1>Hi</h1><p>after</p></body></html>');
      expect(profile, close).toEqual({ age: '42' });
    }
  });

  it('is taken out when nothing ends it, with the rest that a browser reads as a part of it', () => {
    for (const close of ['', '</scripts>', '</script']) {
      expect(takeProfileBlock(page(close)).html, close).not.toContain('42');
      expect(takeProfileBlock(page(close)).html, close).toContain('<h1>Hi</h1>');
    }
  });

  it('leaves every other script as it stands', () => {
    const other = '<script>let a = 1;</script foo><p>x</p><script>never closed';
    expect(takeProfileBlock(other)).toEqual({ html: other, profile: null });
  });
});
