/**
 * @file test/unit/welcome-mat-private-block.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The private interview answers never stay in a stored welcome page, however the person's AI
 *   closed the block that holds them (services/welcome/mat-parse.ts takeProfileBlock): the block ends
 *   where a browser ends it, and a block that nothing ends reaches to the end of the page.
 * @version-history
 *   v1.1.0 — 2026-12-26 — A comment is read as a browser reads it.
 *   v1.0.0 — 2026-12-26 — Initial (security review, unit 9).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseWelcomeMat, takeProfileBlock } from '../../src/services/welcome/mat-parse.js';

const ANSWERS = '{"age":"42"}';
const page = (close: string) => `<html><body><h1>Hi</h1><script type="application/json" id="aimeat-profile">${ANSWERS}${close}<p>after</p></body></html>`;

/** How many characters the searches of `work` go over: from where each one starts to where it ends. */
function charactersRead(work: () => void): number {
  let read = 0;
  const exec = RegExp.prototype.exec, indexOf = String.prototype.indexOf;
  vi.spyOn(RegExp.prototype, 'exec').mockImplementation(function (this: RegExp, s: string) {
    const from = this.global ? this.lastIndex : 0;
    const m = exec.call(this, s);
    read += (m ? m.index + m[0].length : s.length) - from;
    return m;
  });
  vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, what: string, from = 0) {
    const i = indexOf.call(this, what, from);
    read += (i < 0 ? this.length : i) - from;
    return i;
  });
  work();
  vi.restoreAllMocks();
  return read;
}

afterEach(() => { vi.restoreAllMocks(); });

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

  it('a comment that names the block does not cut the page', () => {
    const visible = '<h1>Alice</h1><p>This is my page, with words.</p></body></html>';
    for (const close of ['-->', '--!>']) {
      const paste = `<!doctype html><html><head><title>A</title></head><body><!-- no <script id="aimeat-profile"> here ${close}${visible}`;
      expect(parseWelcomeMat(paste), close).toMatchObject({ ok: true, html: expect.stringContaining(visible) });
    }
    // An empty comment ends at once, and a comment sign inside another script is no comment.
    for (const before of ['<!-->', '<!--->', '<script>let a = "<!--";</script>']) {
      const { html, profile } = takeProfileBlock(`${before}${page('</script>')}`);
      expect(html, before).toBe(`${before}<html><body><h1>Hi</h1><p>after</p></body></html>`);
      expect(profile, before).toEqual({ age: '42' });
    }
  });

  it('answers inside a comment are taken out, and the page after it stays', () => {
    for (const end of ['</script>', '']) {
      const { html } = takeProfileBlock(`<p>before</p><!-- <script id="aimeat-profile">${ANSWERS}${end} --><p>after</p>`);
      expect(html, end).not.toContain('42');
      expect(html, end).toMatch(/^<p>before<\/p><!--.*--><p>after<\/p>$/);
    }
    // A comment that nothing ends hides the rest of the page from every reader.
    expect(takeProfileBlock(`<p>before</p><!-- <script id="aimeat-profile">${ANSWERS}<p>x</p>`).html).toBe('<p>before</p><!-- ');
  });

  it('a comment that names the block does not hide the answers of the real one', () => {
    const { html, profile } = takeProfileBlock(`<!-- <script id="aimeat-profile"> -->${page('</script>')}`);
    expect(profile).toEqual({ age: '42' });
    expect(html).not.toContain('42');
    expect(html).toContain('<h1>Hi</h1><p>after</p>');
  });

  it('reads a page of openers that nothing closes in one pass', () => {
    for (const opener of ['<!--', '<script>', '<!-->', '<script id="aimeat-profile">x</scrip', '<!-- --!']) {
      const openers = opener.repeat(2_000);
      expect(charactersRead(() => { takeProfileBlock(openers); }), opener).toBeLessThan(10 * openers.length);
    }
  });

  it('leaves every other script as it stands', () => {
    const other = '<script>let a = 1;</script foo><p>x</p><script>never closed';
    expect(takeProfileBlock(other)).toEqual({ html: other, profile: null });
  });
});
