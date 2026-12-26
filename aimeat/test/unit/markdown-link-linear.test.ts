/**
 * @file test/unit/markdown-link-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four places that read a Markdown text's links and marks: a search hit's description
 *   (services/discovery/internal/sources/memory-source.ts plain), an app's legal page (utils/markdown-lite.ts),
 *   the head of a public dataset page (services/datapackage/landing-page.ts plainLead) and the bell text
 *   of a delivered result (services/task/result-delivery.ts plainText). Each costs time in proportion to
 *   the text's size and answers what the patterns it replaced answered.
 * @usage cd aimeat && pnpm exec vitest run test/unit/markdown-link-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 65).
 */
import { describe, expect, it } from 'vitest';
import { plain } from '../../src/services/discovery/internal/sources/memory-source.js';
import { plainLead } from '../../src/services/datapackage/landing-page.js';
import { plainText } from '../../src/services/task/result-delivery.js';
import { renderMarkdownLite } from '../../src/utils/markdown-lite.js';
import { escapeHtml as esc } from '../../src/utils/html-escape.js';
import { cpuMs } from '../helpers/thread-cpu.js';

// ── The patterns as they were, the reference for the answers ─────────────────
const plainBefore = (s: string): string =>
  s.replace(/```[\s\S]*?```/g, ' ').replace(/^[#>\-*\s]+/gm, '').replace(/[*_`]+/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

function plainLeadBefore(md: string): string {
  const paragraphs = md.replace(/\r\n?/g, '\n').split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
  const first = paragraphs.find(p => !/^#{1,6}\s/.test(p) || p.split('\n').length > 1) ?? paragraphs[0] ?? '';
  return first.replace(/^#{1,6}\s+/gm, '').replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]+/g, '').replace(/\s+/g, ' ').trim();
}

const plainTextBefore = (text: string): string => text
  .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/(\*\*|__)(.+?)\1/g, '$2')
  .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,:;!?]|$)/gm, '$1$2').replace(/`([^`]+)`/g, '$1').replace(/[ \t]+\n/g, '\n');

function inlineBefore(escaped: string): string {
  let out = escaped;
  const codes: string[] = [];
  out = out.replace(/`([^`\n]+)`/g, (_m, c: string) => { codes.push(`<code>${c}</code>`); return `\uE000${codes.length - 1}\uE000`; });
  out = out.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (_m, text: string, href: string) => `<a href="${href}" rel="noopener">${text}</a>`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  return out.replace(/\uE000(\d+)\uE000/g, (_m, i: string) => codes[Number(i)]);
}
function renderBefore(md: string): string {
  const out: string[] = [];
  let para: string[] = [], quote: string[] = [];
  let list: 'ul' | 'ol' | null = null;
  let code: string[] | null = null;
  const flushPara = () => { if (para.length) { out.push(`<p>${inlineBefore(esc(para.join(' ')))}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote><p>${inlineBefore(esc(quote.join(' ')))}</p></blockquote>`); quote = []; } };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };
  const item = (kind: 'ul' | 'ol', text: string) => {
    flushPara(); flushQuote();
    if (list !== kind) { flushList(); out.push(`<${kind}>`); list = kind; }
    out.push(`<li>${inlineBefore(esc(text))}</li>`);
  };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (code) {
      if (/^```/.test(line)) { out.push(`<pre><code>${esc((code as string[]).join('\n'))}</code></pre>`); code = null; } else (code as string[]).push(line);
      continue;
    }
    if (/^```/.test(line)) { flushAll(); code = []; continue; }
    if (!line.trim()) { flushAll(); continue; }
    const h = /^(#{1,3})\s+(.+)$/.exec(line);
    if (h) { flushAll(); out.push(`<h${h[1].length}>${inlineBefore(esc(h[2]))}</h${h[1].length}>`); continue; }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) { flushAll(); out.push('<hr>'); continue; }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    if (bullet) { item('ul', bullet[1]); continue; }
    const num = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (num) { item('ol', num[1]); continue; }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) { flushPara(); flushList(); quote.push(q[1]); continue; }
    flushList(); flushQuote();
    para.push(line.trim());
  }
  if (code) out.push(`<pre><code>${esc((code as string[]).join('\n'))}</code></pre>`);
  flushAll();
  return out.join('\n');
}

const READERS: Array<{ name: string; now: (s: string) => string; before: (s: string) => string }> = [
  { name: 'a search hit\'s description', now: plain, before: plainBefore },
  { name: 'the head of a dataset page', now: plainLead, before: plainLeadBefore },
  { name: 'the bell text of a result', now: plainText, before: plainTextBefore },
  { name: 'an app\'s legal page', now: renderMarkdownLite, before: renderBefore },
];

describe('the time it takes grows with the text, not with its square', () => {
  const N = 40_000;
  const texts: Record<string, string> = {
    'link marks that never close': `x ${'['.repeat(N)}`,
    'addresses that never close': `x ${'[a](https://a'.repeat(N / 8)}`,
    'image marks that never close': `x ${'!['.repeat(N / 2)}`,
    'a long run of spaces inside a line': `x${' '.repeat(N)}y`,
    'a long run of spaces, then a line separator': `# ${' '.repeat(N)}x\u2028y`,
    'a list mark, spaces, then a line separator': `- ${' '.repeat(N)}x\u2028y`,
    'a long run of line separators': `x\n${'\u2028'.repeat(N)}y`,
  };
  for (const r of READERS) for (const [name, text] of Object.entries(texts)) {
    it(`${r.name}: ${name}`, () => { expect(cpuMs(() => r.now(text))).toBeLessThan(250); });
  }
});

describe('the answers are the ones the patterns gave', () => {
  const ordinary = [
    'See [the guide](https://example.org/guide) and [mail](mailto:carol@example.org).',
    '# Terms\n\nSome **bold**, *em* and `code [x](https://a.b)`.\n\n- one [a](https://a.b)\n- two\n\n1. first\n2) second\n\n> quoted [b](https://b.c)\n\n```\nraw [c](d)\n```\n\n---\n',
    '![alt](/v1/pub/alice/a.png) then [text](relative/path "title")', '[]() [](x) [a]() [a b](c d) [a [b](https://c.d)', '[a]\n(b) [a](b\nc) [a\nb](https://c.d)',
    'Hinta on 5 € [lue lisää](https://example.org/hinnat?a=1&b=2), "lainaus" ja <b>.', '[x](https://) [x](http://a) [x](javascript:alert(1)) [x](mailto:)',
    '#  Heading  \n\n  - indented item\n* star\n+ plus\n12. twelve\n12 not a list', 'line with trailing spaces   \nnext\t\t\nlast  ', '', '   ', '#', '- ', '-', '1.', '>', '[', '](', '![a](b)![c](d)',
  ];
  // Every kind of character that decides an answer, put together at random from a fixed start.
  const PARTS = ['[', ']', '(', ')', '](', '![', '!', 'a', 'b c', ' ', '  ', '\t', '\n', '\n\n', '\r', '\u2028', '#', '- ', '* ', '+ ', '1. ', '7)', '> ', '**', '*', '_', '`', '```', 'https://x', 'mailto:y', '---', '&', '"'];
  let seed = 65;
  const next = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  const random = Array.from({ length: 20_000 }, () => Array.from({ length: 1 + next(14) }, () => PARTS[next(PARTS.length)]).join(''));
  for (const r of READERS) {
    it(r.name, () => {
      for (const text of [...ordinary, ...random]) {
        const now = r.now(text);
        if (now !== r.before(text)) expect({ text, now }).toEqual({ text, now: r.before(text) });
      }
    });
  }
});
