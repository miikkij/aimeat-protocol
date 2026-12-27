/**
 * @file test/unit/markdown-negotiation-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description htmlToMarkdown (services/node-docs/markdown-negotiation.ts) converts a hostile page in linear
 *   time and still converts the node's own pages as it did.
 *
 *   It also converts an app's whole page for an agent that asks for markdown when the app has no
 *   description for AIs (services/app/agent-face.ts, served by routes/apps/read.ts and the app origin).
 *   Its lazy patterns (`<!--[\s\S]*?-->`, `<(script|…)\b[\s\S]*?<\/\1>`, `<(strong|b)\b[^>]*>…`,
 *   `<[^>]+>`) read from every unclosed opener to the end of the page: measured before the fix,
 *   128 kB of `<!--` took 1.0 s, of `<script ` 0.56 s, of `<b>x ` 0.28 s, and the time grows by the
 *   square, so a 5 MB page holds the event loop for minutes (security review portion 24, found by
 *   check:page-scan-patterns). The bound is thread CPU time (test/helpers/thread-cpu.ts).
 *
 *   KEPT: the converter before this change is kept below as `before`, and every HTML page the node
 *   ships (public/, src/static/) converts to the same markdown, with one difference by design: a
 *   comment now leaves a space where it was (utils/html-blocks.ts withoutComments, CodeQL alert
 *   1696), so the two are compared with each run of spaces read as one, and a comment between two
 *   words is its own case.
 * @usage cd aimeat && pnpm exec vitest run test/unit/markdown-negotiation-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeEntities, htmlToMarkdown } from '../../src/services/node-docs/markdown-negotiation.js';
import { replaceElements, stripTags } from '../../src/utils/html-blocks.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const KB = 1024;
const CEILING_MS = 300;
const rep = (unit: string, bytes: number): string => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** The converter as it was before 2026-12-17, the reference for what is kept. */
function before(html: string): string {
  const inline = (f: string) => decodeEntities(f.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  let s = html;
  s = s.replace(/<(script|style|head|svg|noscript|template)\b[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<a\b[^>]*href=(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi, (_m, d, sq, text) => {
    const label = inline(text as string);
    return label ? `[${label}](${(d ?? sq ?? '') as string})` : '';
  });
  s = s.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, text) => `**${inline(text as string)}**`);
  s = s.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, text) => `*${inline(text as string)}*`);
  s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, text) => `\`${inline(text as string)}\``);
  s = s.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, n, text) => `\n\n${'#'.repeat(Number(n))} ${inline(text as string)}\n\n`);
  s = s.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, text) => `\n- ${inline(text as string)}`);
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|main|header|footer|ul|ol|table|tr|blockquote|figure)>/gi, '\n\n');
  s = decodeEntities(s.replace(/<[^>]+>/g, ' '));
  return s.split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Every HTML page the node ships, as [path from aimeat/, text]. */
function shippedPages(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith('.html')) out.push([path.relative(ROOT, full).split(path.sep).join('/'), readFileSync(full, 'utf8')]);
    }
  };
  walk(path.join(ROOT, 'public'));
  walk(path.join(ROOT, 'src', 'static'));
  return out;
}

/** The markdown with each run of spaces read as one and the space at a line's ends left out. */
const spaces = (md: string): string => md.split('\n').map((l) => l.replace(/ +/g, ' ').trim()).join('\n');

describe('htmlToMarkdown on a hostile page', () => {
  const CASES: Array<[string, string]> = [
    ['256 kB of `<!--`', rep('<!-- ', 256 * KB)],
    ['256 kB of `<script `', rep('<script ', 256 * KB)],
    ['256 kB of `<b>x `', rep('<b>x ', 256 * KB)],
    ['256 kB of `<li>x `', rep('<li>x ', 256 * KB)],
    ['256 kB of `<h1>x `', rep('<h1>x ', 256 * KB)],
    ['256 kB of `<a href="x">`', rep('<a href="x">', 256 * KB)],
    ['256 kB of `<<<` with one `>` at the end', `${rep('<', 256 * KB)}>`],
    ['256 kB of `<b ` with one `</b>` at the end', `${rep('<b ', 256 * KB)}</b>`],
  ];
  for (const [what, page] of CASES) {
    it(`converts ${what} in linear time`, () => {
      expect(cpuMs(() => htmlToMarkdown(page))).toBeLessThan(CEILING_MS);
    });
  }
});

describe('htmlToMarkdown keeps what it made of the node\'s own pages', () => {
  const pages = shippedPages();
  it('reads more than twenty shipped pages', () => {
    expect(pages.length).toBeGreaterThan(20);
  });
  for (const [file, html] of pages) {
    it(`converts ${file} as before`, () => {
      expect(spaces(htmlToMarkdown(html))).toBe(spaces(before(html)));
    });
  }
  it('converts the elements it knows as before', () => {
    const html = '<h2 id="x">Title &amp; <i>more</i></h2><p>A <a class="l" href="/v1/x">link</a>, <b>bold</B>, <em>em</em>, <code>c&lt;d</code>.</p>'
      + '<ul><li>one</li><li>two <strong>2</strong></li></ul><script>var a = "<b>";</script><style>p{}</style>br<br/>end';
    expect(htmlToMarkdown(html)).toBe(before(html));
  });
  it('leaves a space where a comment between two words was (withoutComments)', () => {
    expect(htmlToMarkdown('<p>one<!-- note -->two</p>')).toBe('one two\n');
  });
});

describe('replaceElements and stripTags read as the patterns they replace', () => {
  it('replaceElements leaves an element with no closing tag, and reads the next one', () => {
    const html = '<b>open <i>x</i> <B>closed</b>';
    expect(replaceElements(html, ['b'], (_n, _a, body) => `[${body}]`)).toBe(html.replace(/<(b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, body) => `[${body}]`));
  });
  it('replaceElements does not read <bold> as <b>, and keeps an element fn declines', () => {
    expect(replaceElements('<bold>x</bold><b>y</b>', ['b'], () => null)).toBe('<bold>x</bold><b>y</b>');
    expect(replaceElements('<bold>x</b><b>y</b>', ['b'], () => '!')).toBe('<bold>x</b>!');
  });
  it('stripTags answers as /<[^>]+>/g', () => {
    for (const t of ['a<b>c', '<<a>', 'x<>y<z', '<a><b', 'plain']) expect(stripTags(t, ' ')).toBe(t.replace(/<[^>]+>/g, ' '));
  });
});
